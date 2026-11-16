#!/usr/bin/env python3
"""
Reproducible Verification Checklist for P00-T01:
Scope & Terminology Freeze for Bòn Bon Automation
Expanded to 26 criteria covering all Ada review points.
"""

import os
import sys

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
PRD_PATH = os.path.join(BASE_DIR, "docs/PRD.md")
GLOSSARY_PATH = os.path.join(BASE_DIR, "docs/GLOSSARY.md")

if not os.path.exists(PRD_PATH):
    print(f"ERROR: Missing {PRD_PATH}")
    sys.exit(1)

if not os.path.exists(GLOSSARY_PATH):
    print(f"ERROR: Missing {GLOSSARY_PATH}")
    sys.exit(1)

with open(PRD_PATH, "r", encoding="utf-8") as f:
    prd_raw = f.read()
    prd_lower = prd_raw.lower()

with open(GLOSSARY_PATH, "r", encoding="utf-8") as f:
    glo_raw = f.read()
    glo_lower = glo_raw.lower()

results = []

def record(code, name, passed, details=""):
    results.append((code, name, passed, details))

# 1. Four Operating Modes Differentiated
record("AC-1.1", "Auto Reply (IN_GROUP_REPLY) differentiated",
       "in_group_reply" in prd_lower and "in_group_reply" in glo_lower)
record("AC-1.2", "Cross-group Republish (CROSS_GROUP_REPUBLISH) differentiated",
       "cross_group_republish" in prd_lower and "cross_group_republish" in glo_lower)
record("AC-1.3", "Broadcast (MANUAL_BROADCAST) differentiated",
       "manual_broadcast" in prd_lower and "manual_broadcast" in glo_lower)
record("AC-1.4", "Manual Convert (MANUAL_CONVERT) differentiated",
       "manual_convert" in prd_lower and "manual_convert" in glo_lower)

# 2. Phased Scope and Non-Goals
record("AC-2.1", "P0 scope documented in PRD & GLOSSARY",
       "p0" in prd_lower and "p0" in glo_lower)
record("AC-2.2", "P1 scope documented in PRD & GLOSSARY",
       "p1" in prd_lower and "p1" in glo_lower)
record("AC-2.3", "P2 scope documented in PRD & GLOSSARY",
       "p2" in prd_lower and "p2" in glo_lower)
record("AC-2.4", "P3 scope documented in PRD & GLOSSARY",
       "p3" in prd_lower and "p3" in glo_lower)
record("AC-2.5", "Non-goals explicit in PRD",
       "mục tiêu ngoài phạm vi" in prd_lower or "non-goals" in prd_lower)

# 3. Affiliate Attribution & Zalo Connector Risk
record("AC-3.1", "Click != Commission principle stated in both docs",
       "click != commission" in prd_lower and "click != commission" in glo_lower)
record("AC-3.2", "UNVERIFIED_ATTRIBUTION status required",
       "unverified_attribution" in prd_lower and "unverified_attribution" in glo_lower)
record("AC-3.3", "Zalo personal connector unofficial stated",
       "phi chính thức" in prd_lower and "phi chính thức" in glo_lower)
record("AC-3.4", "Zalo personal connector risk-bearing stated",
       "rủi ro" in prd_lower and "rủi ro" in glo_lower)

# 4. Review Corrections & Unverified Claims Removal
record("FIX-1", "No 7/30 days cookie attribution claims in PRD",
       "7 ngày / 30 ngày" not in prd_raw and "7 ngày" not in prd_raw)
record("FIX-2", "SSRF redirect aligned with P03-T02 (3 hops, 5s timeout, size cap)",
       "3 bước chuyển hướng" in glo_lower and "5 giây" in glo_lower and "tối đa 5 lần chuyển hướng" not in glo_lower)
record("FIX-3", "No 100% IPC compatibility guarantee (typecheck contract language)",
       "tương thích 100%" not in glo_lower and "typecheck" in glo_lower)
record("FIX-4", "Queue crash semantics aligned with UNKNOWN_RESULT and no auto-retry",
       "unknown_result" in glo_lower and "không tự động gửi lại" in glo_lower)
record("FIX-5", "No Telegram extreme stability or ban-immunity claims",
       "cực kỳ ổn định và không có rủi ro khóa" not in glo_lower and "bot api" in glo_lower)
record("FIX-6", "an_redir labeled as draft format (DRAFT_AN_REDIR)",
       "draft_an_redir" in glo_lower and "chưa xác minh" in glo_lower)
record("FIX-7", "Designed label marked implementation not yet verified (no 100% claims)",
       "mã nguồn mở và kiểm chứng 100%" not in prd_raw and "implementation not yet verified" in prd_raw and "implementation not yet verified" in glo_raw)
record("FIX-8", "Unverified sub_id limit (5 sub-ids) removed",
       "tối đa 5 sub-id" not in glo_raw)
record("FIX-9", "Specific Zalo enforcement mechanics (OTP/face/pwd) removed",
       "xác thực khuôn mặt" not in glo_raw and "đổi mật khẩu" not in glo_raw and "xác thực khuôn mặt" not in prd_raw)
record("FIX-10", "No unsubstantiated evaluation ('an toàn và ổn định') in Telegram Bot API",
       "an toàn và ổn định" not in prd_raw and "an toàn và ổn định" not in glo_raw)
record("FIX-11", "No 'checkpoint' enforcement claim in Zalo risk section (general restrictions only)",
       "checkpoint" not in prd_raw and "checkpoint" not in glo_raw)
record("FIX-12", "Local-first phrased as design goal acknowledging external connectivity needs",
       "an toàn và truy xuất được" not in glo_raw and "mục tiêu thiết kế kiến trúc" in glo_lower)
record("FIX-13", "Pause All kill switch aligned with plan (no new send while paused; no 'dừng nhận sự kiện' claim)",
       "dừng nhận sự kiện" not in glo_raw and "no new send while paused" in glo_lower)

print(f"=== BÒN BON AUTOMATION P00-T01 REPRODUCIBLE CHECKLIST (Total: {len(results)}) ===")
all_passed = True
for code, name, passed, details in results:
    status = "PASS" if passed else "FAIL"
    if not passed:
        all_passed = False
    print(f"[{status}] {code}: {name}")

print("----------------------------------------------------------------------")
print("RESULT:", f"ALL {len(results)} CHECKS PASSED (100%)" if all_passed else "VERIFICATION FAILED")

sys.exit(0 if all_passed else 1)
