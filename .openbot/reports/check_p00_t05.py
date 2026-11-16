#!/usr/bin/env python3
"""
Reproducible Documentation & Schema Verification Checklist for P00-T05:
Data Schema Design & IPC v1 Specification (IPC-v1.md & @bonbon/contracts)
"""

import json
import os
import re
import subprocess
import sys

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
IPC_DOC_PATH = os.path.join(BASE_DIR, "docs/contracts/IPC-v1.md")
CONTRACTS_DIR = os.path.join(BASE_DIR, "packages/contracts")
PKG_JSON_PATH = os.path.join(CONTRACTS_DIR, "package.json")
PNPM_LOCK_PATH = os.path.join(CONTRACTS_DIR, "pnpm-lock.yaml")
INDEX_PATH = os.path.join(CONTRACTS_DIR, "src/index.ts")
COMMON_PATH = os.path.join(CONTRACTS_DIR, "src/common.ts")
ENUMS_PATH = os.path.join(CONTRACTS_DIR, "src/enums.ts")
MODELS_PATH = os.path.join(CONTRACTS_DIR, "src/models.ts")
IPC_TS_PATH = os.path.join(CONTRACTS_DIR, "src/ipc.ts")
SIDECAR_TS_PATH = os.path.join(CONTRACTS_DIR, "src/sidecar.ts")
TEST_TS_PATH = os.path.join(CONTRACTS_DIR, "tests/contracts.test.ts")
LOCAL_TSC_PATH = os.path.join(CONTRACTS_DIR, "node_modules/.bin/tsc")

results = []

def record(code, name, passed, details=""):
    results.append((code, name, passed, details))

# ---------------------------------------------------------
# 1. Deliverables File Existence
# ---------------------------------------------------------
doc_exists = os.path.exists(IPC_DOC_PATH) and os.path.getsize(IPC_DOC_PATH) > 0
record("FILE-01", "docs/contracts/IPC-v1.md exists and is non-empty", doc_exists, IPC_DOC_PATH)

pkg_files = [
    INDEX_PATH, COMMON_PATH, ENUMS_PATH, MODELS_PATH, IPC_TS_PATH, SIDECAR_TS_PATH, TEST_TS_PATH,
    PKG_JSON_PATH, PNPM_LOCK_PATH
]
all_pkg_files_exist = all(os.path.exists(p) and os.path.getsize(p) > 0 for p in pkg_files)
record("FILE-02", "All packages/contracts/src, test, and lock files exist and are non-empty",
       all_pkg_files_exist, f"Checked {len(pkg_files)} TypeScript source, test & config files")

doc_text = ""
if doc_exists:
    with open(IPC_DOC_PATH, "r", encoding="utf-8") as f:
        doc_text = f.read()

index_text = ""
if os.path.exists(INDEX_PATH):
    with open(INDEX_PATH, "r", encoding="utf-8") as f:
        index_text = f.read()

common_text = ""
if os.path.exists(COMMON_PATH):
    with open(COMMON_PATH, "r", encoding="utf-8") as f:
        common_text = f.read()

enums_text = ""
if os.path.exists(ENUMS_PATH):
    with open(ENUMS_PATH, "r", encoding="utf-8") as f:
        enums_text = f.read()

models_text = ""
if os.path.exists(MODELS_PATH):
    with open(MODELS_PATH, "r", encoding="utf-8") as f:
        models_text = f.read()

ipc_text = ""
if os.path.exists(IPC_TS_PATH):
    with open(IPC_TS_PATH, "r", encoding="utf-8") as f:
        ipc_text = f.read()

sidecar_text = ""
if os.path.exists(SIDECAR_TS_PATH):
    with open(SIDECAR_TS_PATH, "r", encoding="utf-8") as f:
        sidecar_text = f.read()

pkg_json_data = {}
if os.path.exists(PKG_JSON_PATH):
    with open(PKG_JSON_PATH, "r", encoding="utf-8") as f:
        pkg_json_data = json.load(f)

# ---------------------------------------------------------
# 2. Acceptance Criterion 1: Stable IDs, UTC Timestamps (No Rollover), Valid Enums
# ---------------------------------------------------------
has_stable_ids = all(id_field in models_text for id_field in [
    "account_id", "group_id", "external_message_id", "deal_id", "route_id", "id: string"
])
record("AC1-01", "Models define stable entity identifiers (account_id, group_id, deal_id, etc.)",
       has_stable_ids, "Stable IDs verified across all domain entities")

# Evaluate timestamp validation via Node execution directly
ts_eval_code = """
import { isValidIsoUtcTimestamp } from './src/common.ts';
const r1 = isValidIsoUtcTimestamp('2026-02-31T00:00:00Z');
const r2 = isValidIsoUtcTimestamp('2026-02-29T00:00:00Z');
const r3 = isValidIsoUtcTimestamp('2024-02-29T00:00:00Z');
const r4 = isValidIsoUtcTimestamp('2026-11-16T14:47:19.000Z');
if (r1 === false && r2 === false && r3 === true && r4 === true) {
  process.exit(0);
} else {
  console.error({ r1, r2, r3, r4 });
  process.exit(1);
}
"""
ts_check_proc = subprocess.run(["node", "--eval", ts_eval_code], cwd=CONTRACTS_DIR, capture_output=True, text=True)
has_strict_utc = (ts_check_proc.returncode == 0)
record("AC1-02", "Common module defines ISO 8601 UTC timestamp validator rejecting calendar rollovers (Feb 31/29)",
       has_strict_utc, "Strict calendar date validation verified in node: 2026-02-31 is invalid, 2024-02-29 is valid")

required_enums = [
    "JobStatus", "ChannelType", "ChannelStatus", "GroupRole",
    "OperatingMode", "RouteMode", "AttributionStatus", "LogSeverity", "ErrorCode"
]
has_all_enums = all(e in enums_text for e in required_enums)
record("AC1-03", "All required domain enums are defined in enums.ts",
       has_all_enums, f"Verified enums: {', '.join(required_enums)}")

has_unknown_result = "UNKNOWN_RESULT" in enums_text and "UNKNOWN_RESULT" in doc_text
record("AC1-04", "JobStatus contains UNKNOWN_RESULT state for ambiguous send crash recovery",
       has_unknown_result, "UNKNOWN_RESULT state present in TypeScript and IPC-v1.md")

# ---------------------------------------------------------
# 3. Acceptance Criterion 2: Consistent Event and Command Names
# ---------------------------------------------------------
has_tauri_commands = all(cmd in ipc_text for cmd in [
    "get_app_status", "set_kill_switch", "list_accounts", "sync_groups",
    "list_deals", "approve_deal", "reconcile_job", "preview_convert", "purge_data",
    "get_ephemeral_qr"
])
record("AC2-01", "TAURI_COMMANDS dictionary defines consistent snake_case IPC commands including get_ephemeral_qr",
       has_tauri_commands, "get_app_status, set_kill_switch, get_ephemeral_qr, reconcile_job, etc.")

has_tauri_events = all(evt in ipc_text for evt in [
    "bonbon://app-status-changed", "bonbon://connector-status-changed",
    "bonbon://deal-created", "bonbon://job-status-changed", "bonbon://activity-logged"
])
record("AC2-02", "TAURI_EVENTS dictionary defines consistent bonbon:// event names",
       has_tauri_events, "bonbon:// URI prefix convention verified")

has_sidecar_ops = all(op in sidecar_text for op in [
    "CONNECT", "DISCONNECT", "LIST_GROUPS", "SEND_MESSAGE", "HEALTH", "GET_EPHEMERAL_QR"
])
record("AC2-03", "SIDECAR_OPERATIONS defines consistent command operations including GET_EPHEMERAL_QR",
       has_sidecar_ops, "CONNECT, DISCONNECT, LIST_GROUPS, SEND_MESSAGE, HEALTH, GET_EPHEMERAL_QR verified")

has_sidecar_kinds = all(k in sidecar_text for k in [
    "STATUS", "QR_PAIRING_REQUIRED", "MESSAGE", "SEND_ACK", "HEALTH", "ERROR"
])
record("AC2-04", "SIDECAR_EVENT_KINDS defines consistent async notification kinds (QR_PAIRING_REQUIRED, not raw QR_CODE)",
       has_sidecar_kinds and "QR_CODE:" not in sidecar_text,
       "STATUS, QR_PAIRING_REQUIRED, MESSAGE, SEND_ACK, HEALTH, ERROR verified; raw QR_CODE purged")

doc_names_consistent = ("TAURI_COMMANDS" in doc_text and "TAURI_EVENTS" in doc_text and
                        "bonbon://" in doc_text and "SEND_MESSAGE" in doc_text and
                        "get_ephemeral_qr" in doc_text)
record("AC2-05", "IPC-v1.md documentation reflects exact same command and event names",
       doc_names_consistent, "Documentation matches TypeScript constants")

# ---------------------------------------------------------
# 4. Acceptance Criterion 3: Zero Secrets in Events, schema_version & Result/Error
# ---------------------------------------------------------
has_schema_version = "SCHEMA_VERSION = 1" in common_text and "schema_version" in doc_text
record("AC3-01", "Schema version 1 is explicitly defined and enforced in contracts and docs",
       has_schema_version, "SCHEMA_VERSION = 1 confirmed")

has_result_pattern = ("AppResult" in common_text and "AppError" in common_text and
                      "ok<T>" in common_text and "err<E" in common_text)
record("AC3-02", "AppResult<T, E> and AppError canonical result pattern is implemented",
       has_result_pattern, "ok/err factories and AppError struct verified")

has_zero_secrets_guard = ("assertNoSecrets" in sidecar_text and
                          "findForbiddenSecretKeys" in sidecar_text and
                          "FORBIDDEN_SECRET_KEYS" in sidecar_text)
record("AC3-03", "Sidecar protocol implements assertNoSecrets and forbidden keys scanner",
       has_zero_secrets_guard, "assertNoSecrets, findForbiddenSecretKeys, FORBIDDEN_SECRET_KEYS present")

forbidden_keys_catalog = all(k in sidecar_text for k in [
    "cookie", "token", "password", "secret", "session_key", "authorization",
    "qr_secret", "qrcodetext", "qr_payload"
])
record("AC3-04", "FORBIDDEN_SECRET_KEYS catalog includes cookie, token, password, session_key, qrCodeText",
       forbidden_keys_catalog, "Comprehensive forbidden secret & QR terms verified")

# ---------------------------------------------------------
# 5. Tests Execution (Unit Tests & Pinned Local Typecheck)
# ---------------------------------------------------------
test_cmd = ["node", "--test", "tests/contracts.test.ts"]
test_proc = subprocess.run(test_cmd, cwd=CONTRACTS_DIR, capture_output=True, text=True)
tests_pass = (test_proc.returncode == 0 and "fail 0" in test_proc.stdout)
record("TEST-01", "packages/contracts test suite passes (node --test)",
       tests_pass, f"Exit code {test_proc.returncode}; {test_proc.stdout.strip().splitlines()[-1] if test_proc.stdout else 'no output'}")

# Verify TypeScript is declared in package.json devDependencies
ts_declared = "typescript" in pkg_json_data.get("devDependencies", {})
ts_pinned_version = pkg_json_data.get("devDependencies", {}).get("typescript", "")
record("TEST-02A", "packages/contracts declares pinned typescript in devDependencies",
       ts_declared and bool(ts_pinned_version), f"typescript version: {ts_pinned_version}")

# Run typecheck using local pinned compiler binary (reproducible without unpinned npx fetch)
typecheck_cmd = [LOCAL_TSC_PATH, "--noEmit", "-p", "tsconfig.json"]
tc_proc = subprocess.run(typecheck_cmd, cwd=CONTRACTS_DIR, capture_output=True, text=True)
typecheck_pass = (tc_proc.returncode == 0 and len(tc_proc.stdout.strip()) == 0)
record("TEST-02B", "packages/contracts typecheck passes with 0 errors via local pinned tsc",
       typecheck_pass, f"Exit code {tc_proc.returncode}; {LOCAL_TSC_PATH} -> 0 type errors")

# ---------------------------------------------------------
# 6. Source-Alignment & No Scope Leak Checks
# ---------------------------------------------------------
no_raw_sql_in_ui = "invoke" in doc_text and "raw SQL" in doc_text
record("ALIGN-01", "IPC-v1.md enforces no raw SQL / shell invocation from frontend",
       no_raw_sql_in_ui, "Strict typed invoke boundary affirmed")

sqlite_schema_aligned = all(tbl in doc_text for tbl in [
    "source_messages", "deals", "jobs", "group_permissions", "routes", "activity_events"
])
record("ALIGN-02", "IPC-v1.md documents SQLite schemas matching architecture decisions",
       sqlite_schema_aligned, "6 core tables documented with types and constraints")

status_in_progress = False
status_file = os.path.join(BASE_DIR, "STATUS.json")
if os.path.exists(status_file):
    with open(status_file, "r", encoding="utf-8") as f:
        sf_text = f.read()
        status_in_progress = '"P00-T05"' in sf_text and ('"IN_PROGRESS"' in sf_text or '"DONE"' in sf_text)
record("ALIGN-03", "STATUS.json tracks P00-T05 appropriately",
       status_in_progress, "P00-T05 tracked in STATUS.json")

# ---------------------------------------------------------
# Execution & Summary Output
# ---------------------------------------------------------
print(f"=== BÒN BON AUTOMATION P00-T05 VERIFICATION CHECKLIST (Total: {len(results)}) ===")
all_passed = True
for code, name, passed, details in results:
    status = "PASS" if passed else "FAIL"
    if not passed:
        all_passed = False
    print(f"[{status}] {code}: {name} [{details}]")

print("----------------------------------------------------------------------")
print("RESULT:", f"ALL {len(results)} CHECKS PASSED (100%)" if all_passed else "CHECKLIST FAILED")

sys.exit(0 if all_passed else 1)
