# Bòn Bon Automation — Offline End-to-End Mock Flows (P07-T02)

This directory documents the four end-to-end offline mock flows implemented for task `P07-T02`. All flows run 100% offline against synthetic fixtures, in-memory SQLite mocks, and simulated channel adapters. They do not log into social networks, make network requests, or send real messages.

---

## Flow Overview

| Flow | Name | Description | Key Modules | Deterministic Log |
|---|---|---|---|---|
| **Flow A** | **Group Bot Reply** | In-group deal detection, commission disclosure formatting, echo loop suppression, and mock reply dispatch | `modes::reply`, `@bonbon/affiliate-core`, `MockChannelAdapter` | [`flow-a-bot-reply.log`](./artifacts/flow-a-bot-reply.log) |
| **Flow B** | **Cross-Group Review** | Cross-group republish planning into `PENDING_REVIEW`, review queue UI, caption edit/undo, explicit publish consent, and simulated dispatch | `modes::republish`, `QueuePage`, `tauriClient`, `MockChannelAdapter` | [`flow-b-cross-group.log`](./artifacts/flow-b-cross-group.log) |
| **Flow C** | **Message Converter** | Raw messy message parsing, Shopee canonicalization, tracking parameter injection, and Vietnamese text/emoji preservation | `@bonbon/affiliate-core` (`rewriteMessageUrls`, `processMessageContent`) | [`flow-c-converter.log`](./artifacts/flow-c-converter.log) |
| **Flow D** | **Error Retry & Recovery** | Transient fault injection (`FAIL_BEFORE_ACCEPT`), exponential backoff, ambiguous outcome hold (`UNKNOWN_OUTCOME`), and idempotent reconciliation | `failure-injection.json`, `MockChannelAdapter`, retry manager | [`flow-d-error-retry.log`](./artifacts/flow-d-error-retry.log) |

---

## Safety & Offline Verification Guarantee

1. **Zero Network Calls:** Tests enforce an active runtime guard (`enforceZeroNetwork`) that intercepts and throws on any attempted `fetch`, `WebSocket`, `EventSource`, `XMLHttpRequest`, `node:http`, `node:https`, `node:net`, `node:tls`, or `node:dgram` UDP socket calls.
2. **Zero Credentials:** Fixtures (`tests/fixtures/chat/`) contain only synthetic identifiers (`mock-account-1`, `mock-group-deals`, `user-kai`). No real cookies, tokens, passwords, API keys, or session tokens exist or are accepted.
3. **Deterministic Artifacts:** Every execution writes timestamped, reproducible execution logs and a machine-readable summary to [`artifacts/e2e-summary.json`](./artifacts/e2e-summary.json).

---

## How to Run the E2E Test Suite

Run the full end-to-end mock flow suite:

```bash
corepack pnpm@11.1.2 test:e2e
```

Run an individual flow test:

```bash
corepack pnpm@11.1.2 test:e2e tests/e2e/flow-a-bot-reply.e2e.test.ts
corepack pnpm@11.1.2 test:e2e tests/e2e/flow-b-cross-group-review.e2e.test.tsx
corepack pnpm@11.1.2 test:e2e tests/e2e/flow-c-message-converter.e2e.test.ts
corepack pnpm@11.1.2 test:e2e tests/e2e/flow-d-error-retry.e2e.test.ts
```

---

## Test Matrix: Happy & Unhappy Paths

```
┌────────────────────────────────────────────────────────────────────────┐
│                        P07-T02 E2E TEST MATRIX                         │
├─────────┬───────────────────────────────┬──────────────────────────────┤
│ Flow    │ Happy Path                    │ Unhappy & Boundary Paths     │
├─────────┼───────────────────────────────┼──────────────────────────────┤
│ Flow A  │ • Inbound deal detected       │ • Route disabled fail-closed │
│         │ • Route permissions verified  │ • Self-echo & bot loop drop  │
│         │ • Statutory disclosure added  │ • Unauthorized group block   │
│         │ • Outbound sent via mock      │ • Non-HTTPS URL rejection    │
│         │                               │ • Oversize payload boundary  │
│         │                               │ • Approval-required hold     │
├─────────┼───────────────────────────────┼──────────────────────────────┤
│ Flow B  │ • Inbound queued PENDING      │ • Skip deal & undo skip      │
│         │ • Two-column QueuePage render │ • Future scheduled lock      │
│         │ • Caption edit & undo revert  │ • Unauthorized source block  │
│         │ • Consent checkbox mandatory  │ • Same-group target reject   │
│         │ • Approval & simulated send   │                              │
├─────────┼───────────────────────────────┼──────────────────────────────┤
│ Flow C  │ • Messy text & emoji preserve │ • Non-Shopee URL untouched   │
│         │ • Product shop_id/item_id ext │ • Oversized text (>100k) err │
│         │ • Tracking sub_id injection   │ • Malformed URL safe bypass  │
│         │ • Valid HTTPS replacement     │ • Dangerous schemes blocked  │
│         │                               │ • Non-numeric ID fail-closed │
│         │                               │ • Short link failure diag    │
├─────────┼───────────────────────────────┼──────────────────────────────┤
│ Flow D  │ • Transient failure caught    │ • Ambiguous outcome hold     │
│         │ • SAFE disposition verified   │ • Reconcile deduplication    │
│         │ • Exponential backoff delay   │ • Disconnect/reconnect retry │
│         │ • Same-key retry succeeds     │ • Max retries FAILED state   │
│         │ • Exactly 1 message delivered │ • Inbound duplicate drop     │
└─────────┴───────────────────────────────┴──────────────────────────────┘
```
