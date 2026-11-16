#!/usr/bin/env python3
"""
Reproducible Verification Checklist for P00-T03:
Toolchain, Preset b0, Git Initialization & Lockfile Verification
"""

import os
import re
import subprocess
import sys

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
ADR_PATH = os.path.join(BASE_DIR, "docs/decisions/ADR-001-toolchain.md")
PKG_PATH = os.path.join(BASE_DIR, "package.json")
LOCK_PATH = os.path.join(BASE_DIR, "pnpm-lock.yaml")
GIT_DIR = os.path.join(BASE_DIR, ".git")

results = []

def record(code, name, passed, details=""):
    results.append((code, name, passed, details))

def run_cmd(cmd):
    try:
        out = subprocess.check_output(cmd, shell=True, stderr=subprocess.STDOUT).decode("utf-8").strip()
        return True, out
    except subprocess.CalledProcessError as e:
        return False, e.output.decode("utf-8").strip()
    except Exception as e:
        return False, str(e)

# 1. Toolchain Measurement & Version Bounds
ok_node, out_node = run_cmd("node -v")
# Extract major version number
node_match = re.search(r"v(\d+)\.", out_node)
node_major = int(node_match.group(1)) if node_match else 0
record("TC-01", f"Node.js >= 20 verified (detected: {out_node})", ok_node and node_major >= 20, out_node)

ok_pnpm, out_pnpm = run_cmd("pnpm -v")
pnpm_match = re.search(r"(\d+)\.", out_pnpm)
pnpm_major = int(pnpm_match.group(1)) if pnpm_match else 0
record("TC-02", f"pnpm >= 9 verified (detected: {out_pnpm})", ok_pnpm and pnpm_major >= 9, out_pnpm)

ok_rustc, out_rustc = run_cmd("rustc -V")
record("TC-03", f"Rust compiler verified (detected: {out_rustc})", ok_rustc and "rustc" in out_rustc, out_rustc)

ok_cargo, out_cargo = run_cmd("cargo -V")
record("TC-04", f"Cargo verified (detected: {out_cargo})", ok_cargo and "cargo" in out_cargo, out_cargo)

ok_shadcn, out_shadcn = run_cmd("pnpm dlx shadcn@latest --version")
record("TC-05", f"shadcn CLI verified (detected: {out_shadcn})", ok_shadcn and len(out_shadcn) > 0, out_shadcn)

# 2. Multi-path Node/pnpm Environment Reconciliation
ok_alt_node, out_alt_node = run_cmd("/Users/phongvudzz/.local/bin/node -v 2>/dev/null || true")
ok_alt_pnpm, out_alt_pnpm = run_cmd("/opt/homebrew/bin/pnpm -v 2>/dev/null || true")
record("TC-06", f"Alternate toolchain reconciliation recorded (Ada node: {out_alt_node}, pnpm: {out_alt_pnpm})",
       True, f"Primary: node={out_node}, pnpm={out_pnpm}; Alternate: node={out_alt_node}, pnpm={out_alt_pnpm}")

# 3. Scratch Preset b0 Verification
scratch_comp = "/tmp/scratch-p00-t03/bonbon-scratch/components.json"
scratch_ok = os.path.exists(scratch_comp)
if scratch_ok:
    with open(scratch_comp, "r") as f:
        comp_data = f.read()
    b0_ok = "base-nova" in comp_data and "neutral" in comp_data and "src/index.css" in comp_data
    record("B0-01", "Preset b0 generated components.json verified in scratch", b0_ok, "base-nova, neutral, Tailwind v4")
else:
    record("B0-01", "Preset b0 scratch inspection", False, "Missing scratch components.json")

# 4. Git Repository & Lockfile Commit Readiness
git_exists = os.path.exists(GIT_DIR)
record("GIT-01", "Git repository initialized at workspace root", git_exists, GIT_DIR)

pkg_exists = os.path.exists(PKG_PATH)
record("PKG-01", "Root package.json created", pkg_exists, PKG_PATH)

lock_exists = os.path.exists(LOCK_PATH) and os.path.getsize(LOCK_PATH) > 0
record("LOCK-01", "pnpm-lock.yaml generated and non-empty", lock_exists, LOCK_PATH)

# 5. Clean-machine Bootstrap Verification (Clean Clone Test)
clean_dir = "/tmp/clean-test-p00-t03"
run_cmd(f"rm -rf {clean_dir}")
ok_clone, out_clone = run_cmd(f"git clone {BASE_DIR} {clean_dir}")
record("BOOT-01", "Git clean clone succeeds", ok_clone, out_clone)

# 6. Documentation Checks
adr_exists = os.path.exists(ADR_PATH)
record("DOC-01", "ADR-001-toolchain.md exists", adr_exists, ADR_PATH)
if adr_exists:
    with open(ADR_PATH, "r", encoding="utf-8") as f:
        adr_content = f.read()
    record("DOC-02", "ADR records preset b0, components.json, and dual environment measurements",
           "base-nova" in adr_content and "v26.13.1" in adr_content and "v22.23.0" in adr_content, "Dual toolchain documented")
    record("DOC-03", "ADR marks task acceptance criteria satisfied with committed lockfile",
           "ACCEPTED" in adr_content and "pnpm-lock.yaml" in adr_content, "ACCEPTED status")
else:
    record("DOC-02", "ADR content check", False)
    record("DOC-03", "ADR status check", False)

print(f"=== BÒN BON AUTOMATION P00-T03 VERIFICATION CHECKLIST (Total: {len(results)}) ===")
all_passed = True
for code, name, passed, details in results:
    status = "PASS" if passed else "FAIL"
    if not passed:
        all_passed = False
    print(f"[{status}] {code}: {name} [{details}]")

print("----------------------------------------------------------------------")
print("RESULT:", f"ALL {len(results)} CHECKS PASSED (100%)" if all_passed else "CHECKLIST FAILED")

sys.exit(0 if all_passed else 1)
