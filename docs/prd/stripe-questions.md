# Stripe questions

The product owner is the final authority on every Stripe decision (plan §0, "Stripe escalation"). Agents never answer these from memory or from third-party posts. To raise a question, send it to the Orchestrator (the Orchestrator). The Orchestrator logs it here and escalates it to the product owner. Build nothing that depends on an open question.

Environments: Stripe **Sandboxes** only (one for dev, one for staging). Test mode is deprecated and not used. Live keys exist only in production, after P5-ORC-3.

## How to log

| Field | Meaning |
| --- | --- |
| ID | `SQ-<n>`, never reused |
| Phase / task | The task that is blocked, e.g. `P4-ORC-1` |
| Question | One question, phrased so it can be answered in a sentence |
| Raised by / date | Agent and date |
| Answer / date | The product owner's answer, verbatim or closely paraphrased |
| Status | `open`, `answered`, `superseded` |

## Open

| ID | Phase / task | Question | Raised by / date | Status |
| --- | --- | --- | --- | --- |
| SQ-1 | P0-ORC-2 | Who creates the dev and staging Sandboxes, what are they named, and which agents (if any) may use the Stripe CLI against the dev Sandbox? | The Orchestrator / 2026-12-04 | open |
| SQ-2 | P4-ORC-1 | Account creation: `type: 'standard'` or controller properties (and which values)? | plan / 2026-12-04 | open, ask at Phase 4 kickoff |
| SQ-3 | P4-ORC-1 | Connect webhook event list for onboarding and status sync. | plan / 2026-12-04 | open, ask at Phase 4 kickoff |
| SQ-4 | P5-ORC-1 | Checkout (hosted) or Payment Element? | plan / 2026-12-04 | open, ask at Phase 5 kickoff |
| SQ-5 | P5-ORC-1 | Application fee amount and model, and whether it is refunded on refunds. | plan / 2026-12-04 | open, ask at Phase 5 kickoff |
| SQ-6 | P5-ORC-1 | Payment webhook event list and dispute handling. | plan / 2026-12-04 | open, ask at Phase 5 kickoff |
| SQ-8 | P4-API-3 | Webhook endpoints: one endpoint and signing secret for both platform-account and Connect events, or two endpoints (adding a second secret name)? | The API engineer / 2026-12-04 | open, ask at Phase 4 kickoff |
| SQ-7 | P5-ORC-3 | Live cutover: live keys and the live webhook endpoint. | plan / 2026-12-04 | open, ask at go-live |

## Answered

None yet.
