# Task index and handoff

`TASKS.json` is the canonical task/dependency specification. Read current task states from `STATUS.json`; `TASK_BOARD.md` is the quick visual mirror. This file is a handoff index and intentionally does not copy status values that can become stale.

## P00-T06 — Nguyên tắc status sau mỗi task

- Dependency: P00-T01.
- Scope: define task states, completion gates, status/report fields, commit hygiene, and a dry-run validation procedure.
- Deliverables: `docs/OPENBOT_PROTOCOL.md`, `.openbot/status.json`, `.openbot/reports/P00-T06.md`, `.openbot/reports/check_p00_t06.py`.
- Current state: see the P00-T06 record in `STATUS.json`.
- Do not start another task from this handoff until its final status report has been sent.
