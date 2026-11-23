#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { assertNativePackagingHost, packageTarget } from "./targets.mjs";

export const TAURI_PACKAGE_CONFIG = "scripts/package/tauri.package.config.json";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const cargoTargetRoot = process.env.CARGO_TARGET_DIR
  ? path.resolve(root, process.env.CARGO_TARGET_DIR)
  : path.join(root, "src-tauri", "target");

function parseArgs(argv) {
  const args = { target: undefined, dryRun: false, bundles: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--target") args.target = argv[++index];
    else if (arg === "--bundles") args.bundles = argv[++index];
    else if (arg === "--dry-run") args.dryRun = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!args.target) throw new Error("Pass --target <Rust target triple>.");
  return args;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} exited with status ${result.status}`);
  }
}

function assertBuildInputs(target) {
  const icons = [
    "32x32.png",
    "128x128.png",
    "128x128@2x.png",
    "icon.icns",
    "icon.ico",
  ];
  for (const icon of icons) {
    const iconPath = path.join(root, "src-tauri", "icons", icon);
    if (!fs.existsSync(iconPath))
      throw new Error(`Missing app icon: ${iconPath}`);
  }
  const sidecar = path.join(root, "src-tauri", "binaries", target.sidecar);
  if (!fs.existsSync(sidecar))
    throw new Error(`Missing bundled sidecar: ${sidecar}`);
}

export function buildPlan(triple, platform, arch, bundleOverride) {
  const target = assertNativePackagingHost(triple, platform, arch);
  const bundles = bundleOverride
    ? bundleOverride.split(",").filter(Boolean)
    : target.bundles;
  if (
    bundles.length === 0 ||
    bundles.some((bundle) => !target.bundles.includes(bundle))
  ) {
    throw new Error(
      `Invalid bundle type for ${triple}; choose from ${target.bundles.join(", ")}`,
    );
  }
  return { target, bundles };
}

export function buildExecutionPlan(target, bundles) {
  const createMacDmg = target.os === "darwin" && bundles.includes("dmg");
  const tauriBundles = createMacDmg
    ? bundles.filter((bundle) => bundle !== "dmg")
    : [...bundles];
  if (createMacDmg && !tauriBundles.includes("app")) tauriBundles.push("app");
  return { tauriBundles, createMacDmg };
}

function createMacDmg(appPath, dmgPath, volumeName) {
  fs.mkdirSync(path.dirname(dmgPath), { recursive: true });
  const stagingRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), "bonbon-package-dmg-"),
  );
  try {
    const stagedAppPath = path.join(stagingRoot, path.basename(appPath));
    fs.cpSync(appPath, stagedAppPath, { recursive: true });
    fs.rmSync(dmgPath, { force: true });

    const modernDiskutil = spawnSync(
      "diskutil",
      ["help", "image", "create", "from"],
      { cwd: root, stdio: "ignore" },
    );
    if (!modernDiskutil.error && modernDiskutil.status === 0) {
      run("diskutil", [
        "image",
        "create",
        "from",
        "--format",
        "UDZO",
        "--volumeName",
        volumeName,
        stagingRoot,
        dmgPath,
      ]);
    } else {
      // Older macOS releases do not expose `diskutil image create from`.
      // hdiutil creates the same image without the Finder AppleScript step
      // that times out in unattended builds.
      run("hdiutil", [
        "create",
        "-volname",
        volumeName,
        "-srcfolder",
        stagingRoot,
        "-ov",
        "-format",
        "UDZO",
        dmgPath,
      ]);
    }
    run("hdiutil", ["verify", dmgPath]);
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { target, bundles } = buildPlan(
    args.target,
    process.platform,
    process.arch,
    args.bundles,
  );
  const executionPlan = buildExecutionPlan(target, bundles);

  if (args.dryRun) {
    console.log(
      JSON.stringify(
        {
          target: args.target,
          sidecar: target.sidecar,
          bundles,
          tauriBundles: executionPlan.tauriBundles,
          manualMacDmg: executionPlan.createMacDmg,
          releaseBuildOverrideStrip:
            target.os === "darwin"
              ? "none (build scripts and proc macros only)"
              : null,
          signing:
            "disabled for local packaging; release signing is a separate credentialed step",
        },
        null,
        2,
      ),
    );
    return;
  }

  if (target.os === "darwin") {
    run(process.execPath, [path.join(root, "scripts", "build-sidecar.mjs")]);
  } else {
    run(process.execPath, [
      path.join(root, "scripts", "package", "build-sidecar-windows.mjs"),
    ]);
  }
  assertBuildInputs(target);

  // The default hook is macOS-only. Build the sidecar above, then use the
  // packaging config fragment's frontend-only hook on either native host.
  const packageManager =
    process.platform === "win32" ? "corepack.cmd" : "corepack";
  const tauriArgs = [
    "pnpm",
    "exec",
    "tauri",
    "build",
    "--target",
    args.target,
    "--bundles",
    executionPlan.tauriBundles.join(","),
    "--config",
    TAURI_PACKAGE_CONFIG,
    "--ci",
    "--no-sign",
  ];
  const buildEnvironment = { ...process.env };
  if (target.os === "darwin") {
    // macOS 27 dyld rejects some stripped proc-macro dylibs with a misaligned
    // __LINKEDIT string pool. Keep compile-time build dependencies unstripped;
    // the app's release profile and runtime binary remain unchanged.
    buildEnvironment.CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_STRIP = "none";
  }
  run(packageManager, tauriArgs, { env: buildEnvironment });

  const bundleRoot = path.join(
    cargoTargetRoot,
    args.target,
    "release",
    "bundle",
  );
  if (executionPlan.createMacDmg) {
    const macosBundleRoot = path.join(bundleRoot, "macos");
    const appBundles = fs
      .readdirSync(macosBundleRoot)
      .filter((entry) => entry.endsWith(".app"));
    if (appBundles.length !== 1) {
      throw new Error(
        `Expected one macOS .app bundle in ${macosBundleRoot}; found ${appBundles.length}`,
      );
    }
    const appBundle = appBundles[0];
    const volumeName = appBundle.slice(0, -".app".length);
    const dmgPath = path.join(
      bundleRoot,
      "dmg",
      `${volumeName}_${target.arch}.dmg`,
    );
    createMacDmg(path.join(macosBundleRoot, appBundle), dmgPath, volumeName);
  }
  const expectedExtension = {
    app: ".app",
    dmg: ".dmg",
    msi: ".msi",
    nsis: ".exe",
  };
  for (const bundle of bundles) {
    const directory = path.join(
      bundleRoot,
      bundle === "app" ? "macos" : bundle,
    );
    if (!fs.existsSync(directory)) {
      throw new Error(`Expected bundle output was not created: ${directory}`);
    }
    const artifact = fs
      .readdirSync(directory)
      .some((entry) => entry.toLowerCase().endsWith(expectedExtension[bundle]));
    if (!artifact) {
      throw new Error(
        `No ${expectedExtension[bundle]} artifact found in ${directory}`,
      );
    }
  }
  console.log(`Local unsigned package artifacts are under ${bundleRoot}`);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
