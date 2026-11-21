# Flow D — Error Retry, Backoff, and Idempotent Recovery

This document describes the offline architecture, fault-injection handling, and verification of **Flow D: Error Retry & Idempotent Recovery**.

---

## Fault Handling & Retry Lifecycle

```
[Queue Dispatcher]
        │
        │ Send Attempt 1 (idempotency_key = "idemp-key-retry-001")
        ▼
[Channel Adapter (MockChannelAdapter with injected fault)]
        │
        ├── Fault 1: FAIL_BEFORE_ACCEPT
        │   └── Returns ok: false, disposition: "SAFE" (0 sent messages)
        │
        ▼
[Dispatcher Error Evaluator]
        ├── 1. Check Error Disposition
        │       ├── SAFE: No message sent -> Safe to retry
        │       ├── UNKNOWN_OUTCOME: Ambiguous -> DO NOT blind retry! Must reconcile
        │       └── NEVER: Disconnected -> Reconnect before retry
        ├── 2. Calculate Exponential Backoff Delay
        │       └── delay = base_delay * 2^(attempt - 1)
        ├── 3. Increment Attempt Counter (attempts = 1)
        │
        ▼
[Send Attempt 2 (SAME idempotency_key = "idemp-key-retry-001")]
        │
        ├── Fault Cleared -> Returns ok: true
        ▼
[Delivered Once (total_sent_count == 1)]
```

---

## Step-by-Step Scenario Walkthrough

### 1. Transient Send Failure (`FAIL_BEFORE_ACCEPT`)
The queue dispatcher attempts to send a deal message. The mock adapter injects `FAIL_BEFORE_ACCEPT` from `tests/fixtures/chat/failure-injection.json`:
- Return: `ok: false, error: { code: "SEND_FAILED", retry: { disposition: "SAFE" } }`
- Verified: `adapter.sentMessages.length === 0` (no partial write occurred).

### 2. Exponential Backoff Calculation
The retry manager calculates backoff:
- Attempt 1 failure: `delay = 100ms * 2^0 = 100ms`.
- Attempt counter increments to 1.

### 3. Idempotent Retry Delivery
Attempt 2 uses the exact same `idempotency_key: "idemp-key-retry-001"`. The adapter delivers the message cleanly:
- Total sent messages: `1`.
- Zero duplicate messages delivered.

---

## Unhappy Paths & Recovery Boundaries

| Test Case | Trigger | Expected Outcome | Verified In Test |
|---|---|---|---|
| **Ambiguous Result** | `AMBIGUOUS_AFTER_ACCEPT` fault | Error disposition `UNKNOWN_OUTCOME`. Automated blind retry with a new key is BLOCKED. Same-key reconcile deduplicates and returns original message ID without second send | `flow-d-error-retry.e2e.test.ts` |
| **Disconnect Prior to Dispatch** | Adapter disconnected | Disposition `NEVER`; 0 sent. Reconnecting adapter allows clean retry | `flow-d-error-retry.e2e.test.ts` |
| **Max Retries Exceeded** | 3 consecutive failures | Connection manager transitions to `DEGRADED` via `ConnectionLifecycleManager`. Audit trail records failure while proving zero credentials, tokens, or secrets are leaked | `flow-d-error-retry.e2e.test.ts` |
| **Idempotency Duplicate Suppression** | Duplicate send with same idempotency key | Adapter idempotency gate returns existing message ACK; outbound message array remains strictly size 1 | `flow-d-error-retry.e2e.test.ts` |

---

## Execution Log Artifact

Detailed timestamped step logs are recorded in:
- [`docs/demo/artifacts/flow-d-error-retry.log`](./artifacts/flow-d-error-retry.log)
