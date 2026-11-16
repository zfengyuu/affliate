# Task index and handoff

`TASKS.json` remains the canonical task/dependency specification. `STATUS.json` is the operational source of truth; `TASK_BOARD.md` is its quick visual mirror. This index summarizes only the P00 handoff state and must not be used to start work outside the active assignment.

| Task | Title | Dependency | Status | Evidence |
|---|---|---|---|---|
| P00-T01 | Đóng băng scope và thuật ngữ | — | DONE | .openbot/reports/P00-T01.md |
| P00-T02 | Lập evidence matrix Affinex | P00-T01 | DONE | .openbot/reports/P00-T02.md |
| P00-T03 | Xác minh toolchain/preset b0 | P00-T01 | BLOCKED | .openbot/reports/P00-T03.md |
| P00-T04 | ADR kiến trúc & threat model | P00-T01, P00-T03 | TODO | — |
| P00-T05 | Thiết kế schema data + IPC v1 | P00-T04 | TODO | — |
| P00-T06 | Nguyên tắc status sau mỗi task | P00-T01 | BLOCKED | .openbot/reports/P00-T06.md |

P00-T06 đang BLOCKED vì chưa có .git để tạo commit/hash. Cung cấp hoặc cho phép dùng một Git repository, rồi tạo một commit cho task và ghi hash vào báo cáo. Không tạo repository trong quá trình handoff.
