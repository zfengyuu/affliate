import test from "node:test";
import assert from "node:assert/strict";

import {
  PACKAGE_TARGETS,
  assertNativePackagingHost,
  packageTarget,
} from "./targets.mjs";
import { buildPlan } from "./package.mjs";

test("declares exact Tauri sidecar names and supported bundle types", () => {
  assert.equal(
    packageTarget("aarch64-apple-darwin").sidecar,
    "sidecar-aarch64-apple-darwin",
  );
  assert.equal(
    packageTarget("x86_64-apple-darwin").sidecar,
    "sidecar-x86_64-apple-darwin",
  );
  assert.equal(
    packageTarget("x86_64-pc-windows-msvc").sidecar,
    "sidecar-x86_64-pc-windows-msvc.exe",
  );
  assert.deepEqual(packageTarget("x86_64-pc-windows-msvc").bundles, [
    "msi",
    "nsis",
  ]);
});

test("rejects unknown target triples and cross-OS installer builds", () => {
  assert.throws(
    () => packageTarget("x86_64-unknown-linux-gnu"),
    /Unsupported target/,
  );
  assert.throws(
    () =>
      assertNativePackagingHost("x86_64-pc-windows-msvc", "darwin", "arm64"),
    /must be built on win32/,
  );
});

test("allows macOS cross-architecture build planning and validates bundle overrides", () => {
  assert.equal(
    buildPlan("x86_64-apple-darwin", "darwin", "arm64").target.arch,
    "x64",
  );
  assert.deepEqual(
    buildPlan("aarch64-apple-darwin", "darwin", "arm64", "dmg").bundles,
    ["dmg"],
  );
  assert.throws(
    () => buildPlan("aarch64-apple-darwin", "darwin", "arm64", "msi"),
    /Invalid bundle type/,
  );
});
