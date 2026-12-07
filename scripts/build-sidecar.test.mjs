import test from "node:test";
import assert from "node:assert/strict";
import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");
const srcTauriDir = path.join(repoRoot, "src-tauri");
const binariesDir = path.join(srcTauriDir, "binaries");

test("P04-T03: sidecar dev binaries exist for arm64 and x64", () => {
  const arm64Binary = path.join(binariesDir, "sidecar-aarch64-apple-darwin");
  const x64Binary = path.join(binariesDir, "sidecar-x86_64-apple-darwin");

  assert.ok(
    fs.existsSync(arm64Binary),
    "sidecar-aarch64-apple-darwin binary must exist",
  );
  assert.ok(
    fs.existsSync(x64Binary),
    "sidecar-x86_64-apple-darwin binary must exist",
  );

  const arm64Stat = fs.statSync(arm64Binary);
  const x64Stat = fs.statSync(x64Binary);
  assert.ok(
    arm64Stat.size > 20_000_000,
    "arm64 binary must be a complete self-contained binary (>20MB)",
  );
  assert.ok(
    x64Stat.size > 20_000_000,
    "x64 binary must be a complete self-contained binary (>20MB)",
  );
});

test("P04-T03: host sidecar binary runs without global Node and checks modules without generating QR", () => {
  const isHostArm64 = process.arch === "arm64";
  const isHostX64 = process.arch === "x64";
  const hostBinary = isHostArm64
    ? path.join(binariesDir, "sidecar-aarch64-apple-darwin")
    : isHostX64
      ? path.join(binariesDir, "sidecar-x86_64-apple-darwin")
      : null;
  const hostTarget = isHostArm64 ? "arm64" : isHostX64 ? "x64" : null;

  assert.ok(
    hostBinary && fs.existsSync(hostBinary),
    `Host sidecar binary must exist for ${process.arch}`,
  );

  // Completely clean environment: PATH has only /usr/bin:/bin, no node, no npm, no nvm
  const output = execSync(`"${hostBinary}" --smoke`, {
    env: { PATH: "/usr/bin:/bin" },
    encoding: "utf-8",
  }).trim();

  const parsed = JSON.parse(output);
  assert.equal(parsed.status, "ok", "Status must be ok");
  assert.equal(
    parsed.target,
    hostTarget,
    `Target architecture must match host (${hostTarget})`,
  );
  assert.equal(
    parsed.bundler,
    "node-sea+esbuild",
    "Bundler must match node-sea+esbuild",
  );
  assert.equal(
    parsed.modules.zca_js,
    true,
    "zca-js must be loaded and functional",
  );
  assert.equal(parsed.modules.ws, true, "ws must be loaded and functional");
  assert.equal(
    parsed.modules.qrcode,
    true,
    "qrcode must be loaded and functional",
  );
  assert.equal(
    parsed.qr_generated,
    false,
    "module smoke must not generate a QR payload",
  );
});

test("P04-T03: host sidecar binary supports --version and --help flags", () => {
  const isHostArm64 = process.arch === "arm64";
  const isHostX64 = process.arch === "x64";
  const hostBinary = isHostArm64
    ? path.join(binariesDir, "sidecar-aarch64-apple-darwin")
    : isHostX64
      ? path.join(binariesDir, "sidecar-x86_64-apple-darwin")
      : null;

  assert.ok(
    hostBinary && fs.existsSync(hostBinary),
    `Host sidecar binary must exist for ${process.arch}`,
  );

  const versionOut = execSync(`"${hostBinary}" --version`, {
    env: { PATH: "/usr/bin:/bin" },
    encoding: "utf-8",
  }).trim();
  assert.equal(versionOut, "0.1.0", "Version flag must return 0.1.0");

  const helpOut = execSync(`"${hostBinary}" --help`, {
    env: { PATH: "/usr/bin:/bin" },
    encoding: "utf-8",
  }).trim();
  assert.ok(
    helpOut.includes("BonBon Automation Sidecar"),
    "Help text must contain description",
  );
});

test("P04-T03: both arm64 and x86_64 sidecar binaries have valid Mach-O headers, NODE_SEA segments, and signatures", () => {
  const arm64Binary = path.join(binariesDir, "sidecar-aarch64-apple-darwin");
  const x64Binary = path.join(binariesDir, "sidecar-x86_64-apple-darwin");

  const arm64File = execSync(`file "${arm64Binary}"`, { encoding: "utf-8" });
  assert.ok(
    arm64File.includes("Mach-O 64-bit executable arm64"),
    "Binary must be arm64 Mach-O",
  );
  const arm64Otool = execSync(`otool -l "${arm64Binary}"`, {
    encoding: "utf-8",
  });
  assert.ok(
    arm64Otool.includes("NODE_SEA"),
    "arm64 binary must contain NODE_SEA segment",
  );
  assert.ok(
    arm64Otool.includes("__NODE_SEA_BLOB"),
    "arm64 binary must contain __NODE_SEA_BLOB section",
  );
  const arm64Sign = execSync(`codesign -v "${arm64Binary}"`, {
    encoding: "utf-8",
  });
  assert.equal(arm64Sign, "", "arm64 binary must have valid ad-hoc signature");

  const x64File = execSync(`file "${x64Binary}"`, { encoding: "utf-8" });
  assert.ok(
    x64File.includes("Mach-O 64-bit executable x86_64"),
    "Binary must be x86_64 Mach-O",
  );
  const x64Otool = execSync(`otool -l "${x64Binary}"`, { encoding: "utf-8" });
  assert.ok(
    x64Otool.includes("NODE_SEA"),
    "x64 binary must contain NODE_SEA segment",
  );
  assert.ok(
    x64Otool.includes("__NODE_SEA_BLOB"),
    "x64 binary must contain __NODE_SEA_BLOB section",
  );
  const x64Sign = execSync(`codesign -v "${x64Binary}"`, { encoding: "utf-8" });
  assert.equal(x64Sign, "", "x64 binary must have valid ad-hoc signature");
});

test("P04-T03: Tauri config declares sidecar externalBin and build hooks", () => {
  const tauriConfPath = path.join(srcTauriDir, "tauri.conf.json");
  const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, "utf-8"));

  assert.ok(
    Array.isArray(tauriConf.bundle?.externalBin),
    "tauri.conf.json bundle.externalBin must be an array",
  );
  assert.ok(
    tauriConf.bundle.externalBin.includes("binaries/sidecar"),
    "tauri.conf.json must include binaries/sidecar in externalBin",
  );
  assert.ok(
    tauriConf.build?.beforeDevCommand?.includes(
      "node scripts/build-sidecar.mjs",
    ),
    "beforeDevCommand must trigger sidecar build",
  );
  assert.ok(
    tauriConf.build?.beforeBuildCommand?.includes(
      "node scripts/build-sidecar.mjs",
    ),
    "beforeBuildCommand must trigger sidecar build",
  );

  // Cargo outputs progress to stderr; execSync succeeds (exits 0) without throwing.
  const cargoCheck = execSync("cargo check 2>&1", {
    cwd: srcTauriDir,
    encoding: "utf-8",
  });
  assert.ok(
    cargoCheck.includes("Finished") || cargoCheck.includes("Checking"),
    "cargo check must succeed",
  );
});

test("P04-T03: corepack pnpm tauri dev starts up cleanly with sidecar build and launches", async () => {
  const child = spawn("corepack", ["pnpm", "tauri", "dev"], {
    cwd: repoRoot,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const killTree = () => {
    try {
      if (child.pid) {
        process.kill(-child.pid, "SIGKILL");
      }
    } catch {
      // ignore
    }
  };

  let output = "";
  const launched = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      killTree();
      reject(
        new Error(
          `Tauri dev launch timed out after 60s. Output so far:\n${output}`,
        ),
      );
    }, 60000);

    const checkSuccess = () => {
      const stripped = output.replace(/\x1b\[[0-9;]*m/g, "");
      if (
        stripped.includes(
          "Running BeforeDevCommand (`node scripts/build-sidecar.mjs",
        ) &&
        stripped.includes("Running `target/debug/bonbon-automation`")
      ) {
        clearTimeout(timer);
        killTree();
        resolve(true);
        return true;
      }
      return false;
    };

    const onData = (data) => {
      output += data.toString();
      checkSuccess();
    };

    child.stdout.on("data", onData);
    child.stderr.on("data", onData);

    child.on("error", (err) => {
      clearTimeout(timer);
      killTree();
      reject(err);
    });

    child.on("exit", (code) => {
      clearTimeout(timer);
      if (checkSuccess()) {
        resolve(true);
      } else {
        reject(
          new Error(`Tauri dev exited with code ${code}. Output:\n${output}`),
        );
      }
    });
  });

  assert.equal(launched, true, "Tauri dev must reach application launch state");
});
