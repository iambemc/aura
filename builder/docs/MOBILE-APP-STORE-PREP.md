# Aura Mobile — App Store Preparation (prep only, no submission)

Status: planning document. Nothing here authorizes building a store binary,
creating developer accounts, or submitting to Apple/Google. No deploy, no
production change. Decisions marked **Brittany's call** need her explicit
approval before implementation.

Context assumed from this repo: Aura Companion is a web experience
(chat / journal / memories / remembrance wall / resources / profile, voice
input, 988 crisis handling, Firebase-style ID-token auth, Companion proxy
worker `POST /chat` + `/tts`, separate invitation-only Builder worker).
Builder is an owner/developer tool, **not** a consumer feature.

## 1. Native strategy: Capacitor vs React Native

| Criterion | Capacitor (wrap the web app) | React Native (rewrite) |
|---|---|---|
| Reuse of existing Companion UI/logic | High — same HTML/CSS/JS (or React web build) in a WebView shell | Low — screens rebuilt; only API contracts reused |
| Crisis (988), auth, isolation logic | Single codebase, one place to audit | Duplicated logic = drift risk in safety-critical paths |
| Native feel / performance | Good for chat/journal; WebView scrolling/keyboard quirks need care | Best native feel, gestures, lists |
| Mic / speech, push, secure storage | Via Capacitor plugins (native bridges) | Via RN libraries; more native code to maintain |
| Store review risk | Apple Guideline 4.2 (minimum functionality): a thin wrapper of a website can be rejected — must add real native value (push, offline journal, haptics, native share, biometric lock) | Lower 4.2 risk |
| Team skill / maintenance | Web skills already in use; one release train | New toolchain (Metro, native builds, OTA policy), two platform codebases' worth of deps |
| Time to a testable build | Days–weeks | Weeks–months |

**Recommendation: Capacitor first**, because the safety-critical behavior
(crisis-first replies, Companion/Builder separation, account deletion) must
not fork into a second implementation, and the warm redesign is already
mobile-first web. Mitigate the 4.2 risk with genuinely native features
(§4–§6), not a bare wrapper. Revisit React Native only if WebView limits
(voice latency, keyboard, background audio) prove blocking in testing.
**Brittany's call:** confirm Capacitor-first before any scaffolding.

Builder in the store build: **exclude it.** Ship the store binary with the
Builder entry, activation-phrase handling, and Builder worker URL compiled
out (build-time flag, not a runtime toggle). Reasons: hidden functionality
(Apple 2.3.1 / Google deceptive-behavior policy), reviewer confusion, and
attack surface. Builder stays web/owner-only. If it is ever included, it
must be disclosed in review notes with a reviewer path — never hidden.

## 2. Auth & session

- Keep Firebase Auth (or current provider) as the identity source; the app
  holds only short-lived ID tokens, refreshed by the SDK. Workers keep
  verifying tokens server-side per request (existing pattern).
- Token/refresh storage: platform secure storage only (iOS Keychain /
  Android Keystore via a vetted secure-storage plugin). Never
  `localStorage`/WebView storage for refresh tokens.
- Guest mode: anonymous sign-in yields a real ID token (existing design);
  guests can use Companion, never Builder, and must be able to upgrade to a
  permanent account without losing journal/memories (account linking).
- If any third-party login (Google/Facebook) is offered, Apple requires
  **Sign in with Apple** as an equivalent option (Guideline 4.8).
- Biometric app lock (Face ID / fingerprint) as an optional privacy layer
  for journal/memories — local unlock only, not a substitute for auth.
- Session revocation: sign-out and account deletion revoke refresh tokens
  server-side; entitlement (Builder) is re-read server-side per request,
  never trusted from the client or token claims.
- Deep links / universal links must not carry tokens or journal content.

## 3. Microphone & voice permissions

- Ask **in context** (first tap on the mic), never at launch; typing must
  always remain a full alternative.
- iOS: `NSMicrophoneUsageDescription` with a plain-language reason
  ("Aura uses the microphone only when you tap to speak instead of
  typing."); add `NSSpeechRecognitionUsageDescription` only if using
  Apple's speech recognition. Android: `RECORD_AUDIO` runtime permission
  with the same rationale; no background recording, no always-on listening.
- Disclose where audio/transcripts go: on-device recognition vs Companion
  proxy / TTS provider, retention (default: audio not stored; transcript
  treated as chat content), and that voice is optional.
- Handle denial gracefully (explain, link to Settings, keep typing).
  Test with VoiceOver/TalkBack and large text sizes.

## 4. Privacy disclosures

Grief journals, memories, and chat are sensitive personal data; treat the
privacy work as a launch blocker, not paperwork.

- **Apple:** App Privacy "nutrition labels" (data types collected, linked
  to identity or not, tracking or not); privacy manifest
  (`PrivacyInfo.xcprivacy`) including required-reason APIs and third-party
  SDK signatures; a public privacy-policy URL; App Tracking Transparency
  only if tracking — plan is **no tracking, no ads, no data brokers**, so
  no ATT prompt.
- **Google:** Data safety section matching the same facts; public privacy
  policy URL; prominent in-app disclosure for any sensitive-data use.
- Disclose AI processing plainly: messages are sent to the Companion
  service / model provider to generate replies; name categories of
  subprocessors in the policy; state retention and that Companion content
  is never used for Builder or sold.
- Data minimization: journal/memories private by default; wall posts are
  the only public content and must be labeled as such before posting.
- Encryption in transit (TLS everywhere) and at rest (provider defaults
  verified, not assumed); no grief content in analytics/crash logs —
  scrub logs and disable content-bearing telemetry.
- Children: decide minimum age and enforce it in metadata/age rating;
  if under-13 use is possible, COPPA (US) obligations apply — **Brittany's
  call** with legal review. Do not market to children by default.
- Health claims: Aura is not a therapist/medical device; metadata and
  in-app copy must avoid diagnosis/treatment claims (Apple 5.2.3 / 1.4,
  Google health-apps policy). Keep the AI + not-a-therapist disclosure.

## 5. Account deletion (required, not optional)

- Apple Guideline 5.1.1(v): apps with account creation must offer
  **in-app account deletion**. Google Play: in-app deletion path **plus**
  a web URL where deletion can be requested without the app.
- Deletion must cover all subtrees: Companion (journal, memories, wall
  posts, reports), platform profile, and any Builder data
  (`src/account-deletion.mjs` plan/execute is the starting point — verify
  it covers the store build's data before launch).
- Flow: re-authenticate → plain-language summary of what is deleted →
  confirm → server-side deletion + token revocation → confirmation.
  Decide and disclose any grace period / backup purge window honestly;
  wall posts are deleted or irreversibly anonymized, user's choice stated.
- Also offer data export (journal/memories) before deletion — good
  practice and supports privacy-law requests (CCPA/GDPR access/erasure).

## 6. AI content reporting & safety

- **Report AI responses:** every Companion reply gets a discreet
  report affordance (inaccurate / harmful / other) sending the flagged
  exchange (with consent copy) to a moderation queue; acknowledge receipt.
- **UGC (remembrance wall):** Apple Guideline 1.2 requires content
  filtering, report + block, timely moderation, and a published contact.
  Keep existing report/block; add pre-post guidance and a moderation SLA
  (who reviews, how fast — **Brittany's call**, must be staffed).
- **Google generative-AI policy:** in-app reporting of offensive AI output
  is required for GenAI apps; content must comply with the inappropriate-
  content policy; disclose AI-generated content where required.
- **Crisis safety:** 988 (call/text) and 911 guidance visible without
  login and without network (on-device crisis logic already first in the
  UI shells); never let the model be the only crisis path; test crisis
  flows offline, in guest mode, and after session expiry.
- No simulated replies presented as real in the store build: offline
  fallback copy must stay clearly labeled, as in the current UI shells.

## 7. Apple App Store requirements checklist (prep)

- [ ] Apple Developer Program membership (individual vs organization —
      organization needs D-U-N-S; **Brittany's call**), App ID / bundle ID,
      signing certificates, provisioning.
- [ ] Guideline 4.2 native value beyond the website (see §1); 2.3.1 no
      hidden features (Builder excluded, §1); 4.8 Sign in with Apple if
      third-party login; 5.1.1(v) in-app deletion; 1.2 UGC moderation;
      5.1.2 data-use/consent accuracy vs privacy labels.
- [ ] Privacy labels + privacy manifest + policy URL (§4); age-rating
      questionnaire answered for grief/self-harm-adjacent content honestly.
- [ ] If paid features exist: StoreKit in-app purchase, restore purchases,
      subscription terms/disclosure (3.1.2); no external-payment steering
      beyond current entitlements.
- [ ] Review notes: demo/guest path for reviewers, crisis-resource
      explanation, AI disclosure, moderation contact. TestFlight beta
      before submission; screenshots/metadata with no medical claims.
- [ ] Accessibility: Dynamic Type, VoiceOver labels, contrast, reduced
      motion; iPhone + iPad layouts if iPad is claimed.

## 8. Google Play requirements checklist (prep)

- [ ] Play Console developer account (identity verification; organization
      vs personal affects testing requirements — new personal accounts may
      need closed testing with minimum testers before production).
- [ ] Target API level per current Play deadline; Android App Bundle;
      64-bit; Play App Signing.
- [ ] Data safety form + privacy policy URL (§4); account-deletion web URL
      (§5); GenAI reporting (§6); content rating (IARC) questionnaire.
- [ ] Permissions declaration discipline: `RECORD_AUDIO` justified in
      context; no sensitive permissions without a core-feature need.
- [ ] If paid features: Play Billing, subscription disclosure/cancellation.
- [ ] Internal/closed testing track first; pre-launch report reviewed;
      store listing with no medical claims; target-audience declaration
      consistent with the age decision in §4.

## 9. Suggested sequence (each step separately approved)

1. Decide: Capacitor-first, Builder excluded from store build, minimum
   age, paid vs free, developer-account type. (**Brittany's calls**)
2. Privacy policy + data inventory drafted from actual data flows;
   deletion/export verified end-to-end against the backend.
3. Capacitor shell spike: auth + secure storage, mic permission flow,
   offline crisis path, push-notification decision (only if a real,
   gentle use case exists — no engagement nudges on grief content).
4. Internal testing (TestFlight / Play internal), accessibility pass,
   moderation/reporting queue staffed and tested.
5. Store listings, labels/forms, review notes; submit only on Brittany's
   explicit go-ahead. **No submission is authorized by this document.**

## Open gaps

- Live Companion proxy contract (`/chat`, `/tts`) request/response shape
  must be confirmed from the production worker before wiring a store build;
  the UI shells parse tolerantly and label fallback replies.
- Moderation staffing/SLA, minimum age, monetization, and developer-account
  type are undecided. Legal review of privacy policy, terms, and
  health-adjacent claims has not happened.
- Push notifications, offline journal sync/conflict rules, and data-export
  format are undesigned.
