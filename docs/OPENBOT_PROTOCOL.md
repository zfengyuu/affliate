# OpenBot task status protocol

## Purpose and sources of truth

- `TASKS.json` is the task specification and dependency source. `TASKS.md` is the human-readable handoff index.
- Root `STATUS.json` is the project-wide operational status. `TASK_BOARD.md` mirrors its state for quick reading.
- `.openbot/status.json` is the machine-readable status record for the task currently being handed off. Its shape is defined below.
- `.openbot/reports/<TASK-ID>.md` is the durable evidence report for each task. Keep task work within its assigned files and scope.

## State and transition rules

Valid states are `TODO`, `IN_PROGRESS`, `DONE`, `BLOCKED`, and `FAILED`.

Task IDs use `Pnn-Tnn` for ordinary tasks. A split task may add exactly one uppercase suffix character, for example `P06-T06A`; lowercase suffixes, multiple suffix characters, or other deviations are invalid. The same rule applies in status records and their validators.

1. Before work starts, set the task to `IN_PROGRESS` in `STATUS.json` and `TASK_BOARD.md`; record `started_at` in ISO 8601 with timezone.
2. After an acceptance check or test passes, send a concise progress message immediately with the exact result. Do not wait for unrelated work to finish before reporting a meaningful PASS.
3. Set `DONE` only after every acceptance criterion and required test passes, and after the task has one commit. Put the full commit hash in the status record and final report. A plan, mock, or successful partial test does not establish DONE.
4. If a required acceptance item cannot be completed because an external prerequisite is missing, set `BLOCKED`, state the one concrete unblock action, and retain the exact command/output or file evidence. Do not create a Git repository or source tree unless explicitly authorized.
5. Use `FAILED` when implementation or verification was attempted and a task-owned defect prevents acceptance; include the failing command and evidence. A missing prerequisite is `BLOCKED`, not `FAILED`.
6. Never invent a hash, test result, screenshot, or evidence. If there is no Git repository, use `commit: null`; when a real hash is required, the task cannot be DONE.
7. After final status changes, update `STATUS.json`, `TASK_BOARD.md`, `.openbot/status.json`, and the task report consistently. Do not start another task before sending the required status report.

## Git scope and commit hygiene

- Make one commit for each task. Stage only files assigned to that task. Do not use `git add .` or `git add -A` in a shared handoff tree.
- Review `git status --short`, `git diff --cached --name-only`, and `git diff --cached` before committing. If a shared file contains unrelated hunks, stage only the task's hunks and leave the rest unstaged.
- Do not amend, rebase, or rewrite an existing baseline or another task's commit. Keep post-commit changes outside the task's commit visible and report them explicitly.
- A report that must include its own commit hash is self-referential. Commit the substantive task files once, then write the resulting full hash into status/report metadata. Leave those metadata updates unstaged rather than creating a second task commit; state this clearly in the report.
- If Git is absent and a task requires a commit, do not initialize Git on your own. Keep the task BLOCKED, record `commit: null`, include the exact Git diagnostic, and identify who must provide or authorize the repository.

## Completion report format

Every report includes the task ID, status, concrete result, files, exact commands and outputs, acceptance count, evidence, limitations/blocker, and next task. The `commit/hash`, `evidence`, and `next task` fields are required for all three report types. For a task without Git, write `commit/hash: null` and explain whether that blocks completion.

### DONE

```text
### ✅ TASK REPORT — <TASK-ID>
- Status: DONE
- Commit/hash: <full 40-character Git hash>
- Result: <verified outcome>
- Commands / output: <exact command and result>
- Acceptance: <n>/<n> passed
- Evidence: <paths>
- Next task: <TASK-ID or NONE>
```

### BLOCKED

```text
### ⛔ TASK REPORT — <TASK-ID>
- Status: BLOCKED
- Commit/hash: null
- Result: <work completed and unmet criterion>
- Commands / output: <exact blocker command and output>
- Acceptance: <n>/<n> passed; list unmet items
- Evidence: <paths and blocker evidence>
- Blocker: <one concrete unblock action>
- Next task: <TASK-ID or NONE>
```

### FAILED

```text
### ⛔ TASK REPORT — <TASK-ID>
- Status: FAILED
- Commit/hash: <hash if a commit exists, otherwise null>
- Result: <failed implementation or check>
- Commands / output: <exact failing command and output>
- Acceptance: <n>/<n> passed; list unmet items
- Evidence: <paths/logs>
- Blocker: <repair needed, if applicable>
- Next task: <TASK-ID or NONE>
```

## `.openbot/status.json` schema

The file is a single task record. It must be valid JSON and follow this Draft 2020-12 JSON Schema. A DONE record requires a real full commit hash, at least one passing test, and every acceptance row marked PASS. BLOCKED requires a non-empty blocker.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "required": ["schema_version", "project", "task_id", "status", "started_at", "finished_at", "commit", "acceptance", "tests", "evidence", "next_task", "blocker"],
  "properties": {
    "schema_version": {"const": 1},
    "project": {"type": "string", "minLength": 1},
    "task_id": {"type": "string", "pattern": "^P[0-9]{2}-T[0-9]{2}[A-Z]?$"},
    "status": {"enum": ["TODO", "IN_PROGRESS", "DONE", "BLOCKED", "FAILED"]},
    "started_at": {"type": ["string", "null"], "format": "date-time"},
    "finished_at": {"type": ["string", "null"], "format": "date-time"},
    "commit": {"type": ["string", "null"], "pattern": "^[0-9a-f]{40}$"},
    "acceptance": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["criterion", "status", "evidence"],
        "properties": {
          "criterion": {"type": "string", "minLength": 1},
          "status": {"enum": ["PASS", "FAIL", "PENDING"]},
          "evidence": {"type": "array", "items": {"type": "string"}}
        },
        "additionalProperties": false
      }
    },
    "tests": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["name", "command", "result"],
        "properties": {
          "name": {"type": "string", "minLength": 1},
          "command": {"type": "string", "minLength": 1},
          "result": {"enum": ["PASS", "FAIL", "SKIP"]}
        },
        "additionalProperties": false
      }
    },
    "evidence": {"type": "array", "items": {"type": "string"}},
    "next_task": {"type": ["string", "null"]},
    "blocker": {"type": ["string", "null"]}
  },
  "additionalProperties": false,
  "allOf": [
    {
      "if": {"properties": {"status": {"const": "DONE"}}},
      "then": {
        "properties": {
          "commit": {"type": "string", "pattern": "^[0-9a-f]{40}$"},
          "acceptance": {"minItems": 1, "items": {"properties": {"status": {"const": "PASS"}}}},
          "tests": {"minItems": 1, "items": {"properties": {"result": {"const": "PASS"}}}}
        }
      }
    },
    {
      "if": {"properties": {"status": {"const": "BLOCKED"}}},
      "then": {"properties": {"blocker": {"type": "string", "minLength": 1}}}
    }
  ]
}
```

## Verification and dry-run

Run `python3 .openbot/reports/check_p00_t06.py`. The checklist validates the current task record and project status fields, checks the three report templates, then uses a temporary fixture to generate a dry-run report and reset its status to `TODO`. The dry-run never changes the real task status and never creates a commit.
