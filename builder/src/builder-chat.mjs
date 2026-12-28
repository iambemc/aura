// Builder chat entry point (branch code, NOT deployed). Thin wrapper over
// the agent orchestrator (src/agents.mjs): routing, per-agent prompts,
// Learn/Pro permissions, approval gates, structured-output validation and
// audit events all live there. Model provider is injectable
// (src/model-provider.mjs: Gemini in production via Worker secret, fake
// test double / stub offline). No provider => fails closed 501.
import { AGENT_IDS, classifyIntent, buildAgentMessages, runAgent } from './agents.mjs';
import { HttpError } from './security.mjs';

export const AGENTS = ['orchestrator', ...AGENT_IDS];

// Back-compat routing helper: unknown/orchestrator requests fall through
// to intent classification instead of throwing.
export function routeAgent(message, requested) {
  if (requested && AGENT_IDS.includes(requested)) return requested;
  return classifyIntent(message, {}).agent;
}

export function buildBuilderMessages({ message, context = {}, history = [], mode = 'learn', agent }) {
  return buildAgentMessages({ message, context, history, mode,
    agent: AGENT_IDS.includes(agent) ? agent : routeAgent(message, agent) });
}

// Offline stub (not a model): proves routing/isolation/redaction only.
export function stubProvider() {
  return async ({ messages, agent, mode }) => ({
    text: `[offline stub:${agent}/${mode}] I received your request. ` +
      'No live model is connected in offline preparation; this proves routing, ' +
      'context isolation, and redaction only.',
    model: 'stub-offline', usage: null, _messageCount: messages.length });
}

export async function builderChat({ message, context, history, mode = 'learn',
  agent: requested, operation, tool, approval, provider, audit, actor }) {
  if (!provider) throw new HttpError('chat/not-configured',
    'Builder model provider not configured (offline prep)', 501);
  if (!['learn', 'pro'].includes(mode)) throw new HttpError('chat/bad-mode', 'mode must be learn|pro');
  return runAgent({ message, context, history, mode,
    agent: requested === 'orchestrator' ? undefined : requested,
    operation, tool, approval, provider, audit, actor });
}
