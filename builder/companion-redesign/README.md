# Aura Companion Redesign — Preview

Standalone preview of the calm sanctuary redesign. Does not replace the
live Companion. See DESIGN-PROPOSAL.md.

Run: `cd builder && npm run preview` then open the companion-redesign page,
or open `index.html` directly in a browser.

Wiring: Companion chat posts to the Companion proxy contract when
`window.AURA_CONFIG.companionProxyUrl` is configured; by default it is a
clearly labeled SIMULATED offline fallback (nothing sent; crisis/988 logic
runs on-device first). The hidden Builder entry (discreet dot bottom-right,
Ctrl+Shift+B, or typing/speaking the activation phrase in Companion) runs
`checkBuilderAuthorization()` against the configured Builder worker's
`GET /builder/me` with the ID token if available. There is no demo
credential: offline, unconfigured, or unauthorized fails closed in
Companion with a generic message and no Builder exposure. The activation
phrase is never displayed or stored, and Companion/Builder histories stay
separate. See the root README for configuration and the local developer
harness note.
