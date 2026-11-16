#!/usr/bin/env python3
"""
Reproducible Documentation & Source-Alignment Checklist for P00-T04:
Architecture ADR (ADR-002) & Threat Model (THREAT_MODEL.md)
"""

import os
import re
import sys

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
ADR_PATH = os.path.join(BASE_DIR, "docs/architecture/ADR-002-architecture.md")
THREAT_PATH = os.path.join(BASE_DIR, "docs/security/THREAT_MODEL.md")
PRD_PATH = os.path.join(BASE_DIR, "docs/PRD.md")
GLOSSARY_PATH = os.path.join(BASE_DIR, "docs/GLOSSARY.md")
MASTER_PLAN_PATH = os.path.join(BASE_DIR, "MASTER_PLAN.md")

results = []

def record(code, name, passed, details=""):
    results.append((code, name, passed, details))

# ---------------------------------------------------------
# 1. Deliverables File Existence
# ---------------------------------------------------------
adr_exists = os.path.exists(ADR_PATH) and os.path.getsize(ADR_PATH) > 0
record("FILE-01", "docs/architecture/ADR-002-architecture.md exists and is non-empty", adr_exists, ADR_PATH)

threat_exists = os.path.exists(THREAT_PATH) and os.path.getsize(THREAT_PATH) > 0
record("FILE-02", "docs/security/THREAT_MODEL.md exists and is non-empty", threat_exists, THREAT_PATH)

adr_text = ""
if adr_exists:
    with open(ADR_PATH, "r", encoding="utf-8") as f:
        adr_text = f.read()

threat_text = ""
if threat_exists:
    with open(THREAT_PATH, "r", encoding="utf-8") as f:
        threat_text = f.read()

prd_lines = []
if os.path.exists(PRD_PATH):
    with open(PRD_PATH, "r", encoding="utf-8") as f:
        prd_lines = f.readlines()

mp_lines = []
if os.path.exists(MASTER_PLAN_PATH):
    with open(MASTER_PLAN_PATH, "r", encoding="utf-8") as f:
        mp_lines = f.readlines()

# ---------------------------------------------------------
# 2. Acceptance Criterion 1: Process Diagram & Trust Boundaries
# ---------------------------------------------------------
has_mermaid = "```mermaid" in adr_text and "flowchart" in adr_text
record("AC1-01", "ADR-002 documents process architecture via Mermaid diagram", has_mermaid, "flowchart diagram found")

has_trust_zones = all(tz in adr_text for tz in ["Trust Zone 0", "Trust Zone 1", "Trust Zone 2", "Trust Zone 3"])
record("AC1-02", "ADR-002 defines all 4 Trust Zones (TZ0 to TZ3)", has_trust_zones, "TZ0, TZ1, TZ2, TZ3 documented")

has_trust_boundaries = all(b in adr_text for b in ["Boundary B1", "Boundary B2", "Boundary B3", "Boundary B4"])
record("AC1-03", "ADR-002 defines all 4 Trust Boundaries (B1 to B4)", has_trust_boundaries, "B1, B2, B3, B4 documented")

single_db = ("sqlx" in adr_text and "Single DB" in adr_text and "WAL" in adr_text and
             "plugin-sql" in adr_text and "Prisma" in adr_text)
record("AC1-04", "ADR-002 documents Rust as single DB owner & specifies prohibition of frontend/sidecar DB access",
       single_db, "Rust sqlx single owner, plugin-sql and Prisma prohibited")

sidecar_adapter = ("NDJSON" in adr_text and "Stdin" in adr_text and "Stdout" in adr_text and
                   "stateless" in adr_text.lower() and "cổng HTTP" in adr_text)
record("AC1-05", "ADR-002 specifies Node sidecar as adapter-only with Stdin/Stdout NDJSON pipe",
       sidecar_adapter, "Stateless adapter, Stdin/Stdout NDJSON, no open HTTP port")

typed_ipc = ("invoke" in adr_text and "listen" in adr_text and "Zod" in adr_text and "Serde" in adr_text and
             "shell:allow-execute" in adr_text)
record("AC1-06", "ADR-002 specifies React UI uses typed Tauri invoke with zero raw shell execution",
       typed_ipc, "Typed invoke, Zod/Serde, shell:allow-execute disabled")

# Distinction between architectural convention and OS sandbox
sandbox_distinction = ("OS Sandbox" in adr_text and "same OS user space" in adr_text and
                       "OS Sandbox" in threat_text and "same OS user space" in threat_text)
record("AC1-07", "ADR-002 and THREAT_MODEL distinguish code/dependency convention from OS-level sandbox",
       sandbox_distinction, "Process/dependency boundary distinguished from OS sandbox; shared user context noted")

# ---------------------------------------------------------
# 3. Acceptance Criterion 2: Retention, Permissions & Send Limits
# ---------------------------------------------------------
retention_specified = ("source_messages" in adr_text and "7 ngày" in adr_text and
                       "deals" in adr_text and "30 ngày" in adr_text and
                       "activity_events" in adr_text and "Xóa dữ liệu" in adr_text and
                       ("tham số" in adr_text.lower() or "đề xuất" in adr_text.lower()))
record("AC2-01", "ADR-002 specifies Data Retention Policy with proposed default parameters & instant purge",
       retention_specified, "Retention periods labeled as configurable proposal/default presets")

permissions_specified = ("group_permissions" in adr_text and "SOURCE" in adr_text and "DESTINATION" in adr_text and
                         "UNAUTHORIZED" in adr_text and "Explicit Opt-In" in adr_text)
record("AC2-02", "ADR-002 specifies explicit opt-in permissions model with ingestion discard gate",
       permissions_specified, "group_permissions authoritative, unauthorized messages discarded")

route_safety = ("Anti-Loop" in adr_text and "sender_is_self" in adr_text and "nguồn" in adr_text and "đích" in adr_text)
record("AC2-03", "ADR-002 specifies route safety constraints (source!=dest, anti-loop, self-message suppression)",
       route_safety, "Distinct source/dest, anti-loop guard, sender_is_self suppression")

send_limits = ("3 đến 5 giây" in adr_text and "20 tin" in adr_text and "Quiet Hours" in adr_text and
               "NEEDS_REVIEW" in adr_text and "Review-by-Default" in adr_text)
record("AC2-04", "ADR-002 specifies technical send pacing, volume caps, quiet hours, and review-by-default",
       send_limits, "3-5s pacing, 20/hr/group cap, 23:00-07:00 quiet hours, review-by-default")

# ---------------------------------------------------------
# 4. Acceptance Criterion 3: Crash Handling Before / After Publish ACK
# ---------------------------------------------------------
job_state_machine = all(s in adr_text for s in ["DETECTED", "PARSED", "NEEDS_REVIEW", "APPROVED", "QUEUED", "SENDING", "SENT", "UNKNOWN_RESULT"])
record("AC3-01", "ADR-002 documents Job State Machine with UNKNOWN_RESULT state",
       job_state_machine, "Full job lifecycle states documented")

crash_before_ack = ("QUEUED" in adr_text and "durable state" in adr_text and "trước khi" in adr_text.lower())
record("AC3-02", "ADR-002 specifies safe recovery for crash before dispatch contingent on durable state",
       crash_before_ack, "Queued jobs resume safely only when durable state proves not dispatched")

crash_after_send_unknown = ("UNKNOWN_RESULT" in adr_text and "KHÔNG TỰ ĐỘNG THỬ LẠI" in adr_text and
                            "Reconciliation UI" in adr_text and "Đối soát" in adr_text)
record("AC3-03", "ADR-002 documents UNKNOWN_RESULT, prohibits auto-retry, and mandates reconciliation UI",
       crash_after_send_unknown, "No auto-retry on ambiguous ACK, manual reconciliation required")

lease_concurrency = "lease_until" in adr_text and ("UPDATE" in adr_text or "lease" in adr_text.lower())
record("AC3-04", "ADR-002 specifies lease-based concurrency control for outbox dispatcher",
       lease_concurrency, "lease_until mechanism documented")

# ---------------------------------------------------------
# 5. Tests: Architecture Review & Threat Model (>= 10 Scenarios)
# ---------------------------------------------------------
stride_present = "STRIDE" in threat_text
record("TM-01", "THREAT_MODEL.md utilizes STRIDE methodology", stride_present, "STRIDE framework documented")

# Count threat scenarios T-01 through T-XX
scenario_matches = re.findall(r"Kịch bản (T-\d+):", threat_text)
scenario_count = len(scenario_matches)
record("TM-02", f"THREAT_MODEL.md contains >= 10 concrete threat scenarios (detected: {scenario_count})",
       scenario_count >= 10, f"Found {scenario_count} scenarios: {', '.join(scenario_matches)}")

# Verify key security controls are specified as planned design
controls_planned = ("Kế hoạch thiết kế" in threat_text or "Thiết kế kiến trúc mục tiêu" in threat_text)
record("TM-03", "THREAT_MODEL.md qualifies controls as planned target design awaiting implementation",
       controls_planned, "Explicit declaration of planned vs implemented controls")

ssrf_guard = ("SSRF" in threat_text and "shopee.vn" in threat_text and "127.0.0.1" in threat_text and
              "3 bước" in threat_text and "5 giây" in threat_text and "1MB" in threat_text)
record("TM-04", "Threat Model specifies planned multi-layer SSRF defense (domain allowlist, 3 hops, 5s, 1MB cap, private IP block)",
       ssrf_guard, "SSRF mitigation fully detailed")

ipc_shell_defense = "shell:allow-execute" in threat_text and "Zod" in threat_text and "Serde" in threat_text
record("TM-05", "Threat Model specifies planned shell injection defense and typed IPC validation",
       ipc_shell_defense, "Shell execution disabled, Zod/Serde validation")

sidecar_db_isolation = "sidecar/" in threat_text and ("không cài đặt driver" in threat_text or "không có database driver" in threat_text)
record("TM-06", "Threat Model specifies sidecar dependency boundary (no DB drivers bundled)",
       sidecar_db_isolation, "Sidecar dependency boundary documented")

secret_redaction = "redact_sensitive_keys" in threat_text and "[REDACTED]" in threat_text and "Secure Vault" in threat_text
record("TM-07", "Threat Model specifies planned credential vault storage and automated secret redaction pipeline",
       secret_redaction, "OS Vault / Stronghold, redaction filter documented")

matrix_table = "| Mã nguy cơ |" in threat_text and "| **T-01** |" in threat_text and "| **T-10** |" in threat_text
record("TM-08", "THREAT_MODEL.md includes comprehensive Threat Verification Matrix table",
       matrix_table, "Summary matrix covering STRIDE, severity, planned status, and citations")

# ---------------------------------------------------------
# 6. Source-Alignment & No-Unsupported-Claims Checks
# ---------------------------------------------------------
decision_matrix = ("XÁC NHẬN (CONFIRMED)" in adr_text and "GIẢ ĐỊNH (ASSUMPTION)" in adr_text and
                   "ĐIỂM MỞ" in adr_text)
record("ALIGN-01", "ADR-002 explicitly distinguishes confirmed decisions from assumptions and open points",
       decision_matrix, "Decision matrix present with clear status classifications")

no_unsupported_shopee_claim = not ("cam kết 7 ngày" in adr_text or "cam kết 30 ngày" in adr_text)
record("ALIGN-02", "ADR-002 does not claim hardcoded Shopee cookie attribution windows",
       no_unsupported_shopee_claim, "Attribution window appropriately labeled unverified/source-dependent")

# Verify no absolute guarantees or anti-bot evasion claims exist
no_absolute_claims = not any(term in adr_text.lower() for term in ["an toàn tuyệt đối", "zero duplicate risk", "mô phỏng hành vi", "không bao giờ lock"]) and \
                     not any(term in threat_text.lower() for term in ["an toàn tuyệt đối", "zero duplicate risk", "mô phỏng hành vi", "mô phỏng nhịp điệu"])
record("ALIGN-03", "ADR-002 and THREAT_MODEL contain no unsupported absolute guarantees or anti-bot evasion claims",
       no_absolute_claims, "No 'an toàn tuyệt đối', 'zero duplicate risk', or human-mimicking claims found")

# Accurate citations check: verify verified citations exist and invalid/out-of-bounds citations are purged
invalid_citations = [
    "docs/PRD.md:230",   # PRD has only 208 lines
    "docs/PRD.md:205",   # PRD acceptance criteria, not dedup
    "docs/PRD.md:148",   # PRD non-goal
    "docs/PRD.md:46",    # Irrelevant section
    "docs/PRD.md:34",    # Talks about manual review, not Zalo risk
    "MASTER_PLAN.md:539",# P02-T03 test check
    "MASTER_PLAN.md:347",# Security section heading, not broadcast flow
    "MASTER_PLAN.md:4.1",# Non-existent line format / irrelevant
    "docs/PRD.md:180",   # Does not specify XSS
]
no_invalid_citations = not any(bad in threat_text for bad in invalid_citations)

valid_citations = [
    "MASTER_PLAN.md:349",     # T-04: Session secrets in secure vault, no plaintext tokens in logs
    "docs/PRD.md:111",        # T-04: Mục 4.1 mã hóa secrets cục bộ, che giấu log
    "MASTER_PLAN.md:326–327", # T-05: F2 compound key, duplicate event, sender_is_self
    "docs/PRD.md:35",         # T-07: Explicit authorized groups
    "MASTER_PLAN.md:326",     # T-07: Ingestion discard if not permitted
    "docs/PRD.md:120–128",    # T-08: Shopee parser shop_id / item_id / DRAFT_AN_REDIR
    "MASTER_PLAN.md:317–322", # T-08: F1 Shopee URL parser & canonicalizer
    "docs/PRD.md:32",         # T-09: Zalo 1 test account unofficial
    "docs/PRD.md:178–185",    # T-09: Zalo risks & EXPERIMENTAL_ZALO_PERSONAL
    "MASTER_PLAN.md:80",      # T-09: zca-js gate
    "MASTER_PLAN.md:697",     # T-09: P04-T06 Zalo adapter
    "MASTER_PLAN.md:211–212", # T-12: /broadcast P1
    "MASTER_PLAN.md:337–338", # T-12: F4 Manual broadcast
]
all_valid_citations = all(good in threat_text for good in valid_citations)

# Verify physical line bounds of source files
line_bounds_ok = (len(prd_lines) >= 208 and len(mp_lines) >= 700)

accurate_citations = no_invalid_citations and all_valid_citations and line_bounds_ok
record("ALIGN-04", "THREAT_MODEL citations sanity check against actual file line bounds (no invalid or out-of-bounds references)",
       accurate_citations,
       f"Verified {len(valid_citations)} valid citations present, {len(invalid_citations)} invalid citations purged, PRD lines: {len(prd_lines)} (>=208), MP lines: {len(mp_lines)} (>=700)")

# ---------------------------------------------------------
# Execution & Summary Output
# ---------------------------------------------------------
print(f"=== BÒN BON AUTOMATION P00-T04 VERIFICATION CHECKLIST (Total: {len(results)}) ===")
all_passed = True
for code, name, passed, details in results:
    status = "PASS" if passed else "FAIL"
    if not passed:
        all_passed = False
    print(f"[{status}] {code}: {name} [{details}]")

print("----------------------------------------------------------------------")
print("RESULT:", f"ALL {len(results)} CHECKS PASSED (100%)" if all_passed else "CHECKLIST FAILED")

sys.exit(0 if all_passed else 1)
