# Flow B — Cross-Group Review Mode & Deal Review Queue UI

This document describes the offline architecture, user experience, and verification of **Flow B: Cross-Group Review Mode & Deal Review Queue UI**.

---

## Two-Column UI Layout (ASCII Architecture)

```
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│  HÀNG ĐỢI DUYỆT (QueuePage)                                            [ Làm mới ] [ Trợ giúp ]│
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│  Tabs: [ Cần duyệt (1) ]  [ Đang chờ (0) ]  [ Đã lên lịch ]  [ Đã gửi ]  [ Bỏ qua ]  [ Tất cả ]    │
├────────────────────────────────────────┬─────────────────────────────────────────────────────┤
│  DANH SÁCH DEAL CHỜ DUYỆT (Cột trái)   │  CHI TIẾT VÀ XEM TRƯỚC NỘI DUNG (Cột phải)          │
├────────────────────────────────────────┼─────────────────────────────────────────────────────┤
│  ┌──────────────────────────────────┐  │  Tiêu đề: Váy hoa vintage mùa hè                    │
│  │ Váy hoa vintage mùa hè           │  │  Link gốc: https://shopee.vn/product/12345/67890    │
│  │ Đích: MOCK · mock-group-support  │  │  Link tiếp thị: https://s.shopee.vn/affiliate/mock..│
│  │ Trạng thái: Chờ duyệt            │  │                                                     │
│  │ Cảnh báo: Biến thể màu sắc...    │  │  ĐÍCH NHẬN: MOCK · mock-group-support               │
│  └──────────────────────────────────┘  │                                                     │
│                                        │  CHÚ THÍCH GỬI (Textarea):                          │
│                                        │  ┌───────────────────────────────────────────────┐  │
│                                        │  │ Bản nháp có link liên kết...                  │  │
│                                        │  └───────────────────────────────────────────────┘  │
│                                        │  [ Sửa nội dung ]  [ Hoàn tác sửa ]                 │
│                                        │                                                     │
│                                        │  ─────────────────────────────────────────────────  │
│                                        │  HỘP THOẠI XÁC NHẬN DUYỆT:                          │
│                                        │  [ ] Tôi đã xem nội dung và cho phép đăng           │
│                                        │                                                     │
│                                        │  [ Duyệt & xếp hàng ]  [ Lên lịch ]  [ Bỏ qua ]     │
└────────────────────────────────────────┴─────────────────────────────────────────────────────┘
```

---

## Step-by-Step Scenario Walkthrough

### 1. Inbound Cross-Group Job Creation
An incoming deal in Source Group A (`mock-group-deals`) generates fresh caption facts, extracts product details, and creates a durable job in `PENDING_REVIEW` targeting Destination Group B (`mock-group-support`). The job is persisted into the local SQLite database.

### 2. Queue Interaction in React UI
The user navigates to `/queue`. `<QueuePage />` queries `tauriClient.listDeals()` and `tauriClient.listJobs()`, rendering the two-column review interface.

### 3. Caption Editing & Undo
The user edits the draft caption in the textarea to customize the copy. Clicking "Hoàn tác sửa nội dung" immediately rolls back to the original database caption without loss of integrity.

### 4. Mandatory Explicit Publish Consent
Clicking "Duyệt & xếp hàng" opens the confirmation modal with the mandatory consent checkbox:
`[ ] Tôi đã xem nội dung và cho phép đăng`
The approval button ("Đồng ý xếp hàng") is strictly disabled until the checkbox is checked, guaranteeing that no deal can be published without explicit operator verification.

### 5. Approval & Mock Dispatch
Upon approval, `tauriClient.approveDeal({ id, allow_publish: true })` transitions the deal and job to `QUEUED`. The user clicks "Mô phỏng gửi MOCK", which dispatches through `MockChannelAdapter` to `mock-group-support`, updating status to `SENT`.

---

## Unhappy Paths & Guardrails

| Test Case | Trigger | Expected Outcome | Verified In Test |
|---|---|---|---|
| **Skip Deal & Undo** | User clicks "Bỏ qua" | Deal transitions to `SKIPPED`; removed from active review. User clicks "Hoàn tác bỏ qua" to restore it back to review | `flow-b-cross-group-review.e2e.test.tsx` |
| **Future Scheduled Job** | Job has future `scheduled_at` | "Mô phỏng gửi MOCK" action is suppressed/hidden, preventing premature send before scheduled due time | `flow-b-cross-group-review.e2e.test.tsx` |
| **Unauthorized Source** | Inbound deal from unpermitted group | Fail-closed: contract route validator rejects with `ROUTE_GROUP_REQUIRED` and adapter send fails with `GROUP_NOT_FOUND` | `flow-b-cross-group-review.e2e.test.tsx` |
| **Same-Group Destination** | Source Group == Destination Group | Rejected by contract route safety validator with `ROUTE_CYCLE` error; prevents accidental in-place spam | `flow-b-cross-group-review.e2e.test.tsx` |

---

## Execution Log Artifact

Detailed timestamped step logs are recorded in:
- [`docs/demo/artifacts/flow-b-cross-group.log`](./artifacts/flow-b-cross-group.log)
