#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { assertNativePackagingHost, packageTarget } from "./targets.mjs";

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

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { target, bundles } = buildPlan(
    args.target,
    process.platform,
    process.arch,
    args.bundles,
  );

  if (args.dryRun) {
    console.log(
      JSON.stringify(
        {
          target: args.target,
          sidecar: target.sidecar,
          bundles,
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

  // The default hook is macOS-only. Build the sidecar above, then replace the
  // hook with the frontend-only build so Tauri does not invoke the wrong builder.
  const configOverride = JSON.stringify({
    build: { beforeBuildCommand: "corepack pnpm build" },
  });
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
    bundles.join(","),
    "--config",
    configOverride,
    "--ci",
    "--no-sign",
  ];
  run(packageManager, tauriArgs);

  const bundleRoot = path.join(
    cargoTargetRoot,
    args.target,
    "release",
    "bundle",
  );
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
