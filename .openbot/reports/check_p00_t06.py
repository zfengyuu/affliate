import json
import re
import tempfile
from datetime import datetime
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
STATUS_FILE = ROOT / ".openbot/status.json"
PROJECT_STATUS_FILE = ROOT / "STATUS.json"
PROTOCOL_FILE = ROOT / "docs/OPENBOT_PROTOCOL.md"
TASKS_MD = ROOT / "TASKS.md"
REPORT_FILE = ROOT / ".openbot/reports/P00-T06.md"
VALID_STATES = {"TODO", "IN_PROGRESS", "DONE", "BLOCKED", "FAILED"}
HASH_RE = re.compile(r"^[0-9a-f]{40}$")
TASK_ID_RE = re.compile(r"^P[0-9]{2}-T[0-9]{2}[A-Z]?$")


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def validate_task_status(record):
    required = {
        "schema_version", "project", "task_id", "status", "started_at",
        "finished_at", "commit", "acceptance", "tests", "evidence",
        "next_task", "blocker",
    }
    check(set(record) == required, f"status fields differ from schema: {set(record) ^ required}")
    check(record["schema_version"] == 1, "schema_version must be 1")
    check(isinstance(record["project"], str) and record["project"], "project must be non-empty text")
    check(TASK_ID_RE.fullmatch(record["task_id"]) is not None, "task_id format invalid")
    check(record["status"] in VALID_STATES, "status enum invalid")
    for field in ("started_at", "finished_at"):
        value = record[field]
        check(value is None or isinstance(value, str), f"{field} must be string or null")
        if value is not None:
            datetime.fromisoformat(value)
    commit = record["commit"]
    check(commit is None or (isinstance(commit, str) and HASH_RE.fullmatch(commit)), "commit must be null or full lowercase SHA-1 hash")
    check(isinstance(record["acceptance"], list), "acceptance must be an array")
    for item in record["acceptance"]:
        check(set(item) == {"criterion", "status", "evidence"}, "acceptance item fields invalid")
        check(isinstance(item["criterion"], str) and item["criterion"], "criterion must be non-empty text")
        check(item["status"] in {"PASS", "FAIL", "PENDING"}, "acceptance status invalid")
        check(isinstance(item["evidence"], list) and all(isinstance(x, str) for x in item["evidence"]), "acceptance evidence must be text array")
    check(isinstance(record["tests"], list), "tests must be an array")
    for item in record["tests"]:
        check(set(item) == {"name", "command", "result"}, "test item fields invalid")
        check(isinstance(item["name"], str) and item["name"], "test name must be non-empty text")
        check(isinstance(item["command"], str) and item["command"], "test command must be non-empty text")
        check(item["result"] in {"PASS", "FAIL", "SKIP"}, "test result invalid")
    for field in ("evidence",):
        check(isinstance(record[field], list) and all(isinstance(x, str) for x in record[field]), f"{field} must be a text array")
    check(record["next_task"] is None or isinstance(record["next_task"], str), "next_task must be text or null")
    check(record["blocker"] is None or isinstance(record["blocker"], str), "blocker must be text or null")
    if record["status"] == "DONE":
        check(commit is not None, "DONE requires a real commit hash")
        check(record["acceptance"] and all(x["status"] == "PASS" for x in record["acceptance"]), "DONE requires every acceptance criterion PASS")
        check(record["tests"] and all(x["result"] == "PASS" for x in record["tests"]), "DONE requires at least one passing test and no failures/skips")
    if record["status"] == "BLOCKED":
        check(isinstance(record["blocker"], str) and record["blocker"].strip(), "BLOCKED requires an unblock action")


protocol = PROTOCOL_FILE.read_text(encoding="utf-8")
report_template_checks = [
    "### ✅ TASK REPORT — <TASK-ID>",
    "### ⛔ TASK REPORT — <TASK-ID>",
    "- Status: FAILED",
]
for template in report_template_checks:
    check(template in protocol, f"missing report template marker: {template}")
check("Do not use `git add .` or `git add -A`" in protocol, "task-scoped staging rule missing")
check("Do not amend, rebase, or rewrite" in protocol, "baseline-preservation rule missing")
check("Set `DONE` only after every acceptance criterion and required test passes" in protocol, "DONE gate is not documented")
check("commit/hash" in protocol and "Next task:" in protocol and "Evidence:" in protocol, "report template misses commit/hash, evidence, or next task")
check("exactly one uppercase suffix character" in protocol, "split-task ID convention is not documented")
check('"pattern": "^P[0-9]{2}-T[0-9]{2}[A-Z]?$"' in protocol, "task ID schema does not allow one uppercase split suffix")
print("[PASS] AC1: status templates and task-scoped Git rules are present")
print("[PASS] AC2: DONE gate requires all acceptance criteria and tests to pass")
report_text = REPORT_FILE.read_text(encoding="utf-8")
for field in ("Commit/hash:", "Evidence:", "Next task:"):
    check(field in report_text, f"task report is missing {field}")
print("[PASS] AC3: P00-T06 report includes commit/hash, evidence, and next task")

current = json.loads(STATUS_FILE.read_text(encoding="utf-8"))
validate_task_status(current)
print("[PASS] TEST2: .openbot/status.json conforms to the documented status schema")

project = json.loads(PROJECT_STATUS_FILE.read_text(encoding="utf-8"))
check(set(project) == {"project", "version", "last_updated", "tasks"}, "project STATUS.json root fields invalid")
check(isinstance(project["tasks"], dict), "project STATUS.json tasks must be object")
task = project["tasks"].get("P00-T06")
check(task is not None, "P00-T06 missing from project STATUS.json")
check(task["status"] in VALID_STATES, "P00-T06 status invalid")
check(task["commit"] is None or HASH_RE.fullmatch(task["commit"]), "P00-T06 commit format invalid")
check(isinstance(task["test_results"], list) and isinstance(task["evidence"], list), "P00-T06 test/evidence fields invalid")
print("[PASS] TEST3: P00-T06 entry in STATUS.json has valid status/evidence fields")

task_index = TASKS_MD.read_text(encoding="utf-8")
check("P00-T06" in task_index and "STATUS.json" in task_index, "TASKS.md handoff index missing")
print("[PASS] AC4: TASKS.md contains the handoff index")

with tempfile.TemporaryDirectory(prefix="p00-t06-dry-run-") as temp_dir:
    temp = Path(temp_dir)
    fixture = {
        "schema_version": 1,
        "project": "bonbon-automation",
        "task_id": "P99-T99",
        "status": "TODO",
        "started_at": None,
        "finished_at": None,
        "commit": None,
        "acceptance": [],
        "tests": [],
        "evidence": [],
        "next_task": None,
        "blocker": None,
    }
    for valid_id in ("P99-T99", "P06-T06A"):
        fixture["task_id"] = valid_id
        validate_task_status(fixture)
    for invalid_id in ("P06-T06a", "P06-T06AA", "P6-T06A"):
        fixture["task_id"] = invalid_id
        try:
            validate_task_status(fixture)
        except AssertionError:
            continue
        raise AssertionError(f"invalid task ID was accepted: {invalid_id}")
    fixture["task_id"] = "P99-T99"
    print("[PASS] TEST4: task IDs allow one uppercase split suffix and reject malformed suffixes")
    dry_status = temp / "status.json"
    dry_report = temp / "P99-T99.md"
    dry_status.write_text(json.dumps(fixture, indent=2) + "\n", encoding="utf-8")
    fixture["status"] = "IN_PROGRESS"
    fixture["started_at"] = datetime.now().astimezone().isoformat(timespec="seconds")
    fixture["acceptance"] = [{"criterion": "example criterion", "status": "PASS", "evidence": ["fixture"]}]
    fixture["tests"] = [{"name": "example test", "command": "echo PASS", "result": "PASS"}]
    fixture["status"] = "BLOCKED"
    fixture["blocker"] = "dry-run fixture only; no Git operation"
    validate_task_status(fixture)
    dry_report.write_text(
        "### ⛔ TASK REPORT — P99-T99 (DRY-RUN)\n"
        "- Status: BLOCKED\n- Commit/hash: null (dry-run; no Git operation)\n"
        "- Evidence: fixture\n- Blocker: dry-run fixture only\n- Next task: NONE\n",
        encoding="utf-8",
    )
    check(dry_report.exists() and all(token in dry_report.read_text(encoding="utf-8") for token in ("Commit/hash:", "Evidence:", "Next task:")), "dry-run report missing required fields")
    fixture.update(status="TODO", started_at=None, finished_at=None, commit=None, acceptance=[], tests=[], evidence=[], next_task=None, blocker=None)
    dry_status.write_text(json.dumps(fixture, indent=2) + "\n", encoding="utf-8")
    reset = json.loads(dry_status.read_text(encoding="utf-8"))
    validate_task_status(reset)
    check(reset["status"] == "TODO" and reset["started_at"] is None and reset["acceptance"] == [] and reset["tests"] == [], "dry-run status was not reset to TODO")
print("[PASS] TEST1: dry-run report generated; temporary status reset to TODO")

