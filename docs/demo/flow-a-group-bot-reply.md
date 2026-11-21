# Flow A — Group Bot Reply Mode (In-Group Reply)

This document describes the offline architecture, lifecycle, and verification of **Flow A: In-Group Bot Reply Mode**.

---

## Architecture & Lifecycle

```
[External Chat User]
        │
        │ Inbound Deal Message ("Áo sơ mi lụa: https://shopee.vn/product/12345/67890")
        ▼
[Channel Ingress Adapter (MockChannelAdapter)]
        │
        │ Event: NormalizedChannelMessage
        ▼
[Reply Mode Planner (modes::reply)]
        ├── 1. Check Route Enabled (enabled == true)
        ├── 2. Check Source Permission (group_id authorized on account)
        ├── 3. Echo & Bot Loop Suppression (is_from_self, sender_is_bot, external_account_id)
        ├── 4. Link Processor (@bonbon/affiliate-core)
        │       └── Injects affiliate_id & sub_id
        ├── 5. Commission Disclosure Appender
        │       └── "Tiết lộ: Đây là liên kết tiếp thị liên kết; tôi có thể nhận hoa hồng..."
        └── 6. Output Plan State (Ready / PendingApproval)
        │
        │ Dispatch Command (idempotency_key = "idemp-reply-<message_id>")
        ▼
[Outbound Dispatcher]
        │
        ▼
[Destination Group (MockChannelAdapter.sentMessages)]
```

---

## Step-by-Step Scenario Walkthrough

### 1. Inbound Ingestion
A user (`Kai`) posts a deal link in the authorized group `mock-group-deals` on `mock-account-1`:
```json
{
  "message_id": "inbound-msg-101",
  "group_id": "mock-group-deals",
  "sender_id": "user-kai",
  "sender_name": "Kai",
  "is_from_self": false,
  "text": "Mọi người ơi cho mình hỏi áo sơ mi này đẹp không: https://shopee.vn/product/12345/67890"
}
```

### 2. Route Evaluation & Security Checks
The planner validates:
- Route `id: "route-reply-001"` is active and mode is `IN_GROUP_REPLY`.
- `group_id` matches the authorized group permission list.
- Message is not from self (`is_from_self: false`) and sender is not a bot.

### 3. Link Conversion & Statutory Disclosure
The raw Shopee URL is converted into a tracked affiliate link:
```
https://s.shopee.vn/an_redir?origin_link=https%3A%2F%2Fshopee.vn%2Fproduct-i.12345.67890&affiliate_id=178000123&sub_id=sub_flow_a
```
The response body appends the statutory Vietnamese commission disclosure:
```
Chào bạn! Dưới đây là link sản phẩm bạn quan tâm:
https://s.shopee.vn/an_redir?origin_link=https%3A%2F%2Fshopee.vn%2Fproduct-i.12345.67890&affiliate_id=178000123&sub_id=sub_flow_a

Tiết lộ: Đây là liên kết tiếp thị liên kết; tôi có thể nhận hoa hồng nếu bạn mua hàng qua liên kết này.
```

### 4. Outbound Dispatch
The mock channel adapter delivers the message to `mock-group-deals`. The outbound message is verified in `adapter.sentMessages[0]`.

---

## Unhappy Paths & Boundary Protections

| Test Case | Trigger | Expected Outcome | Verified In Test |
|---|---|---|---|
| **Disabled Route** | `enabled: false` on route rule | Planner returns Ignored; 0 outbound messages | `flow-a-bot-reply.e2e.test.ts` |
| **Self-Echo Loop** | `is_from_self: true` or own `account_id` | Echo suppression drops message; no recursive loop | `flow-a-bot-reply.e2e.test.ts` |
| **Bot Sender Loop** | `sender_is_bot: true` | Suppressed; bots cannot trigger automated bot replies | `flow-a-bot-reply.e2e.test.ts` |
| **Unauthorized Group** | Unmapped external group ID | Rejected by adapter gate with `GROUP_NOT_FOUND` (disposition `NEVER`); 0 outbound messages | `flow-a-bot-reply.e2e.test.ts` |
| **Insecure HTTP URL** | `http://insecure-shopee.vn/...` | Rejected from affiliate conversion; left unchanged | `flow-a-bot-reply.e2e.test.ts` |
| **Oversized Payload** | Length > 100,000 chars or > 220KB UTF-8 | Blocked by rewriter and message processor limit boundaries (`MESSAGE_TOO_LONG` / `MESSAGE_TOO_LARGE`) | `flow-a-bot-reply.e2e.test.ts` |
| **Approval-Required** | `require_approval: true` | Held in `PendingApproval`; sends only after approval | `flow-a-bot-reply.e2e.test.ts` |

---

## Execution Log Artifact

Detailed timestamped step logs are recorded in:
- [`docs/demo/artifacts/flow-a-bot-reply.log`](./artifacts/flow-a-bot-reply.log)
