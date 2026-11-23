#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const sidecarRoot = path.join(root, "sidecar");
const workDir = path.join(sidecarRoot, "dist", "windows-x64");
const output = path.join(
  root,
  "src-tauri",
  "binaries",
  "sidecar-x86_64-pc-windows-msvc.exe",
);
const fuse = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";
const require = createRequire(import.meta.url);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`${command} failed (${result.status})`);
}

async function buildWindowsSidecar() {
  if (process.platform !== "win32" || process.arch !== "x64") {
    throw new Error(
      "The Windows sidecar must be built on a native Windows x64 host.",
    );
  }
  if (process.version !== "v22.23.0") {
    throw new Error(
      `Node SEA build requires Node v22.23.0; found ${process.version}.`,
    );
  }

  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const bundle = path.join(workDir, "bundle.cjs");
  const config = path.join(workDir, "sea-config.json");
  const blob = path.join(workDir, "sea-prep.blob");
  const entry = path.join(root, "scripts", "build-sidecar.entry.ts");
  const esbuild = require(path.join(sidecarRoot, "node_modules", "esbuild"));
  await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    platform: "node",
    target: "node22",
    format: "cjs",
    outfile: bundle,
  });

  fs.writeFileSync(
    config,
    JSON.stringify({
      main: bundle,
      output: blob,
      disableExperimentalSEAWarning: true,
    }),
  );
  run(process.execPath, ["--experimental-sea-config", config], {
    cwd: workDir,
  });
  if (!fs.statSync(blob).size)
    throw new Error("Node SEA generated an empty blob.");

  fs.copyFileSync(process.execPath, output);
  const { inject } = require(
    path.join(sidecarRoot, "node_modules", "postject", "dist", "api.js"),
  );
  await inject(output, "NODE_SEA_BLOB", fs.readFileSync(blob), {
    sentinelFuse: fuse,
    overwrite: true,
  });

  const executable = fs.readFileSync(output);
  if (executable[0] !== 0x4d || executable[1] !== 0x5a) {
    throw new Error("Generated sidecar does not have a Windows PE MZ header.");
  }
  if (!executable.includes(Buffer.from("NODE_SEA_BLOB"))) {
    throw new Error(
      "Generated PE sidecar does not contain the SEA resource marker.",
    );
  }
  console.log(`Created unsigned Windows x64 sidecar: ${output}`);
}

buildWindowsSidecar().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
