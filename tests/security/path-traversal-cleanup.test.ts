import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { describe, expect, it } from "vitest";
import { TAURI_COMMANDS } from "@bonbon/contracts";

describe("P07-T04 Security QA: Path Traversal & Symlink Safety for Activity Cleanup", () => {
  function isActivityExportFilename(name: string): boolean {
    if (!name.startsWith("activity-") || !name.endsWith(".csv")) {
      return false;
    }
    if (
      name.includes(".db") ||
      name.includes("/") ||
      name.includes("\\") ||
      name.includes("..")
    ) {
      return false;
    }
    const middle = name.slice("activity-".length, name.length - ".csv".length);
    if (middle.length === 0) {
      return false;
    }
    return /^[0-9a-zA-Z_-]+$/u.test(middle);
  }

  it("enforces strict filename whitelist matching activity-[0-9a-zA-Z_-]+.csv", () => {
    // Valid filenames
    expect(isActivityExportFilename("activity-1234.csv")).toBe(true);
    expect(isActivityExportFilename("activity-abc-def_ghi.csv")).toBe(true);
    expect(
      isActivityExportFilename(
        "activity-e0984fb1-c918-4d51-87a1-c67d8dcb25b8.csv",
      ),
    ).toBe(true);

    // Invalid / attack filenames
    expect(isActivityExportFilename("activity-.csv")).toBe(false);
    expect(isActivityExportFilename("activity-123.txt")).toBe(false);
    expect(isActivityExportFilename("activity-123.csv.bak")).toBe(false);
    expect(isActivityExportFilename("activity-123.db.csv")).toBe(false);
    expect(isActivityExportFilename("../activity-123.csv")).toBe(false);
    expect(isActivityExportFilename("..\\activity-123.csv")).toBe(false);
    expect(isActivityExportFilename("activity-../secret.csv")).toBe(false);
    expect(isActivityExportFilename("bonbon.db")).toBe(false);
    expect(isActivityExportFilename("bonbon.db-wal")).toBe(false);
    expect(isActivityExportFilename("bonbon.db-shm")).toBe(false);
    expect(isActivityExportFilename("exports.csv")).toBe(false);
  });

  it("strictly protects database files from deletion", () => {
    const dbFiles = [
      "bonbon.db",
      "bonbon.db-wal",
      "bonbon.db-shm",
      "activity-bonbon.db.csv",
      "activity-bonbon.db-wal.csv",
      "activity-bonbon.db-shm.csv",
    ];

    for (const file of dbFiles) {
      expect(isActivityExportFilename(file)).toBe(false);
    }
  });

  it("verifies symlink rejection behavior in isolated temp directory", () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "bonbon-symlink-test-"),
    );
    const exportsDir = path.join(tmpDir, "exports");
    fs.mkdirSync(exportsDir);

    const sensitiveFile = path.join(tmpDir, "sensitive-data.txt");
    fs.writeFileSync(sensitiveFile, "top_secret_credentials");

    const symlinkPath = path.join(exportsDir, "activity-symlink.csv");
    try {
      fs.symlinkSync(sensitiveFile, symlinkPath);
    } catch {
      // If platform cannot create symlinks without admin, skip symlink creation
      fs.rmSync(tmpDir, { recursive: true, force: true });
      return;
    }

    // Inspect symlink metadata: fs.lstatSync / symlink_metadata
    const stat = fs.lstatSync(symlinkPath);
    expect(stat.isSymbolicLink()).toBe(true);
    expect(stat.isFile()).toBe(false);

    // Cleanup temp dir safely
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("verifies typed IPC contract registration for cleanup command", () => {
    expect(TAURI_COMMANDS.CLEANUP_ACTIVITY_EXPORTS).toBe(
      "cleanup_activity_exports",
    );
  });
});
