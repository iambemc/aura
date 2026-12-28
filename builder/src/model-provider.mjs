// Model providers for Aura Builder (branch code, NOT deployed).
//
// Two implementations behind one interface:
//   provider.generate(request) -> { text, structured, model, usage, finishReason }
//   provider(request)          -> same (callable, back-compat with builder-chat)
// request: { systemPrompt, messages:[{role,content}], agent, mode,
//            responseSchema, temperature, maxOutputTokens }
//
// 1. createGeminiProvider — real Gemini generateContent API over injectable
//    fetch. The API key comes ONLY from the `apiKey`/`env` parameters (a
//    Worker secret / environment variable supplied by the caller). No key
//    is ever hard-coded, logged, put in a URL, or echoed in an error.
// 2. createFakeProvider — a TEST DOUBLE for offline tests. It makes no
//    network call and labels every output as fake. Never wire it into a
//    deployed worker as if it were a model.
import { redactSecrets, HttpError } from './security.mjs';

export class ProviderError extends HttpError {
  constructor(code, message, status = 502) { super(code, message, status); }
}

const DEFAULT_MODEL = 'gemini-2.5-flash';
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

// Scrub the exact key value (in case an upstream error echoes it) plus the
// generic secret patterns, then bound the length.
function scrub(text, apiKey) {
  let out = String(text ?? '');
  if (apiKey) out = out.split(apiKey).join('[REDACTED]');
  return redactSecrets(out).slice(0, 500);
}

function keyFromEnv(env) {
  const source = env
    || (typeof process !== 'undefined' ? process.env : undefined);
  if (!source) return null;
  return source.BUILDER_MODEL_API_KEY || source.GEMINI_API_KEY || null;
}

// Convert chat messages to Gemini `contents` + `systemInstruction`.
// System messages are merged into the system instruction; assistant turns
// become Gemini's `model` role. Unknown roles are dropped, never forwarded.
export function toGeminiRequest({ systemPrompt, messages = [], responseSchema,
  temperature, maxOutputTokens } = {}) {
  const systemParts = [];
  if (systemPrompt) systemParts.push(String(systemPrompt));
  const contents = [];
  for (const m of messages || []) {
    const text = String(m?.content ?? '');
    if (!text) continue;
    if (m.role === 'system') systemParts.push(text);
    else if (m.role === 'user') contents.push({ role: 'user', parts: [{ text }] });
    else if (m.role === 'assistant' || m.role === 'model')
      contents.push({ role: 'model', parts: [{ text }] });
  }
  if (!contents.length)
    throw new ProviderError('provider/empty-request', 'No user message to send', 400);
  const generationConfig = {};
  if (typeof temperature === 'number') generationConfig.temperature = temperature;
  if (Number.isInteger(maxOutputTokens) && maxOutputTokens > 0)
    generationConfig.maxOutputTokens = maxOutputTokens;
  if (responseSchema) {
    generationConfig.responseMimeType = 'application/json';
    generationConfig.responseSchema = responseSchema;
  }
  return {
    ...(systemParts.length
      ? { systemInstruction: { parts: [{ text: systemParts.join('\n\n') }] } } : {}),
    contents,
    ...(Object.keys(generationConfig).length ? { generationConfig } : {}),
  };
}

// Parse a Gemini generateContent response into the shared provider shape.
// Throws ProviderError (redacted) on blocked/empty/malformed output.
export function parseGeminiResponse(data, { model, expectStructured = false, apiKey } = {}) {
  const candidate = data?.candidates?.[0];
  const text = (candidate?.content?.parts || [])
    .map((p) => (typeof p?.text === 'string' ? p.text : '')).join('');
  if (!candidate || !text) {
    const reason = data?.promptFeedback?.blockReason || candidate?.finishReason || 'empty';
    throw new ProviderError('provider/empty-response',
      `Model returned no usable output (${scrub(reason, apiKey)})`);
  }
  let structured = null;
  if (expectStructured) {
    try { structured = JSON.parse(text); }
    catch {
      throw new ProviderError('provider/invalid-structured-output',
        'Model output was not valid JSON for the requested schema');
    }
  }
  return {
    text,
    structured,
    model: data.modelVersion || model || 'unknown',
    usage: data.usageMetadata ? {
      promptTokens: data.usageMetadata.promptTokenCount ?? null,
      outputTokens: data.usageMetadata.candidatesTokenCount ?? null,
      totalTokens: data.usageMetadata.totalTokenCount ?? null,
    } : null,
    finishReason: candidate.finishReason || null,
  };
}

export function createGeminiProvider({ apiKey, env, model = DEFAULT_MODEL,
  fetchImpl, baseUrl = 'https://generativelanguage.googleapis.com/v1beta',
  timeoutMs = 60000 } = {}) {
  if (!MODEL_RE.test(model || ''))
    throw new ProviderError('provider/bad-model', 'Invalid model name', 400);
  const key = apiKey || keyFromEnv(env);
  const doFetch = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);

  async function generate(request = {}) {
    // Fail closed: no key or no fetch => no request is ever attempted.
    if (!key) throw new ProviderError('provider/not-configured',
      'Builder model provider not configured (missing secret)', 501);
    if (!doFetch) throw new ProviderError('provider/not-configured',
      'No fetch implementation available', 501);
    const body = toGeminiRequest(request);
    const controller = typeof AbortController !== 'undefined' && timeoutMs > 0
      ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    let res;
    try {
      res = await doFetch(`${baseUrl}/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        ...(controller ? { signal: controller.signal } : {}),
      });
    } catch (e) {
      const timedOut = e?.name === 'AbortError';
      throw new ProviderError(timedOut ? 'provider/timeout' : 'provider/network',
        scrub(timedOut ? 'Model request timed out'
          : `Model request failed: ${e?.message || 'network error'}`, key),
        timedOut ? 504 : 502);
    } finally {
      if (timer) clearTimeout(timer);
    }
    let data = null;
    try { data = await res.json(); } catch { /* handled below */ }
    if (!res.ok) {
      const upstream = data?.error?.message || `HTTP ${res.status}`;
      throw new ProviderError(`provider/http-${res.status}`,
        scrub(`Model provider error: ${upstream}`, key),
        res.status === 429 ? 429 : 502);
    }
    if (!data) throw new ProviderError('provider/invalid-response',
      'Model provider returned a non-JSON response');
    return parseGeminiResponse(data,
      { model, expectStructured: !!request.responseSchema, apiKey: key });
  }

  const provider = (request) => generate(request);
  provider.kind = 'gemini';
  provider.isTestDouble = false;
  provider.model = model;
  provider.generate = generate;
  return provider;
}

// TEST DOUBLE — deterministic fake for offline tests only. Returns schema-
// shaped structured output so agent validation/routing can be exercised
// without a network or a key. `handler(request)` may override the reply
// (return a structured object, {text}, or throw to simulate failure).
export function createFakeProvider({ handler } = {}) {
  const calls = [];
  async function generate(request = {}) {
    calls.push(request);
    if (handler) {
      const out = await handler(request, calls.length);
      if (out && typeof out === 'object' && ('text' in out || 'structured' in out))
        return { text: '', structured: null, model: 'fake-test-double',
          usage: null, finishReason: 'STOP', ...out };
      if (out && typeof out === 'object')
        return { text: JSON.stringify(out), structured: out,
          model: 'fake-test-double', usage: null, finishReason: 'STOP' };
      return { text: String(out ?? ''), structured: null,
        model: 'fake-test-double', usage: null, finishReason: 'STOP' };
    }
    const agent = request.agent || 'orchestrator';
    const structured = {
      agent,
      summary: `[FAKE TEST DOUBLE:${agent}/${request.mode || 'learn'}] ` +
        'Deterministic offline reply. No live model was called.',
      artifacts: [],
      state: 'generated',
      approvalsNeeded: [],
      risks: ['Fake provider output: not a real model response.'],
    };
    return { text: JSON.stringify(structured), structured,
      model: 'fake-test-double', usage: null, finishReason: 'STOP' };
  }
  const provider = (request) => generate(request);
  provider.kind = 'fake-test-double';
  provider.isTestDouble = true;
  provider.model = 'fake-test-double';
  provider.generate = generate;
  provider.calls = calls;
  return provider;
}
