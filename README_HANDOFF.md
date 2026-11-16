# Bòn Bon Automation — OpenBot handoff kit

**Created:** 2026-11-16. **This is a plan, not implemented source code.**

## Contents

1. `MASTER_PLAN.md` — product scope, Affinex parity, detailed UI/UX, contracts, schema, flows, test gates, **all 69 tasks** with dependencies, files and acceptance.
2. `TASKS.json` — machine-readable task DAG; each task starts `TODO`.
3. `TASK_BOARD.md` — human checklist.
4. `STATUS.json` — initial state, update after each task.
5. `OPENBOT_INSTRUCTIONS.md` — copy to OpenBot as project instruction, including mandatory after-each-task report.
6. `AFFINEX_AUDIT.md` — previous evidence-level audited UI/UX snapshot (only Overview and menu directly observed).

## How to hand off

- Place contents at project root (or in a project `planning/` folder; update any paths accordingly).
- Paste `OPENBOT_INSTRUCTIONS.md` into OpenBot's instructions.
- Tell OpenBot to start with `P00-T01`, not jump directly to Zalo.
- Request **a visible status report after EACH DONE** with tests, changed files and commit.
- The final release requires all P0 tasks and gates; optional P1-P3 can remain TODO with a documented scope decision.

## Why one-task-at-a-time

Each task has explicit `deps`, `goal`, `files`, `acceptance`, `tests`, and `priority`, reducing accidental implementation of unobserved Affinex UI or use of unapproved Zalo API.
