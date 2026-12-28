# Aura Companion — UI/UX Redesign Proposal

Status: preview only, on `feature/aura-builder`. Not deployed. Live Companion,
backend, SYSTEM_PROMPT, crisis behavior, memory/journal, voice, and auth are
untouched. Based on remote main Companion structure (chat / journal /
resources / community, login gate, 988); the separate local memory-logging
work is not included or pushed by this redesign.

## Principle
Aura is a quiet, welcoming place to show up exactly as you are — a private
sanctuary, not a medical portal, dashboard, or generic chatbot. The person
is the center; the technology is almost invisible.

## Visual direction
- Palette: cream `#FAF6F0`, warm white `#FFFDF9`, muted taupe `#A89B8C`,
  soft clay `#C4A484`, deep warm brown text `#3E362E`, sage accent `#8A9B84`.
- Serif display (Georgia) for welcome/headings; clean sans for body.
  17px base, 1.6 line height, generous whitespace, soft radii, no harsh
  borders or dashboard statistics.
- Refined text/line icons only; minimal clutter; gentle contrast meeting
  readability (dark brown on cream).

## Desktop layout
```
┌──────────────┬────────────────────────────────────────────┐
│  Aura        │   Welcome back.                            │
│  (quiet nav) │   You don't need to know what to say.      │
│  Home        │                                            │
│  Journal     │   [ conversation, spacious, centered ]     │
│  Memories    │   starters: "Today feels heavy" …          │
│  Wall        │                                            │
│  Resources   │   [ prominent input        🎙  Send ]      │
│  Profile     │   In crisis, call or text 988              │
└──────────────┴────────────────────────────────────────────┘
```
Conversation column max ~720px, centered; nav secondary and quiet.

## Mobile layout (first-class)
- Single column; welcome + conversation first; input + microphone pinned
  within thumb reach at bottom; bottom tab bar (Home, Journal, Memories,
  Wall, Resources, Profile) with large touch targets; no crowded top nav;
  message text 17px, comfortable line length.

## Home / conversation
- Warm welcome, gentle invitation, contextual starters ("Today feels
  heavy", "I miss them", "Tell me a small comforting thought", "I don't
  know what to say"). Starters fill/send into the same conversation.
- Aura replies visually distinct (warm white card, serif touch) from user
  messages (soft clay tint). Voice: microphone uses browser speech
  recognition where available, labeled; speak-aloud preserved in concept.
- AI disclosure and 988 remain visible but calm, never alarming.

## Other areas (nothing removed)
Journal (write, dated entries), Memories (loved-one profile + memory log),
Remembrance Wall (community posts, report/block preserved in concept),
Resources (988, Crisis Text Line, real support), Profile & Settings
(account, sign out, delete account). Each is a quiet single-column view.

## Hidden Builder (critical)
- Ordinary users see only Companion. No developer dashboard, cards, or
  controls in the normal experience.
- Discreet entry: tiny dot bottom-right or Ctrl+Shift+B. The entry point
  is NEVER security — production access stays server-side, invitation-only,
  entitlement checked per request (existing Builder architecture).
- Authorization-check state (fail-closed when unavailable), then conversational helper overlay for entitled accounts only; six agents work behind
  the conversation; contextual drawer on demand. Builder history/context
  fully separate; Companion grief memories never enter Builder, and Builder
  project data never enters Companion.

## Preview implementation
`index.html` in this folder: standalone, zero external resources. Companion
and Builder chats are wired to their worker contracts when
`window.AURA_CONFIG` is injected; default empty config = labeled SIMULATED
offline fallback for Companion and fail-closed authorization for Builder
(no demo credential anywhere in the UI). It does not replace
live `index.html`; integrating this skin onto the real React app is a later,
separately approved step that must preserve every existing handler.

## Acceptance checks
JS syntax, HTTP 200 serve, existing test suite, ordinary-user Builder
inaccessibility without gate, responsive breakpoints in code, 988 visible,
no Companion content in Builder and vice versa.
