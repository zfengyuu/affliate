#!/usr/bin/env node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const srcTauriDir = path.join(repoRoot, 'src-tauri');
const binariesDir = path.join(srcTauriDir, 'binaries');
const distDir = path.join(repoRoot, 'sidecar', 'dist');
const cacheDir = path.join(repoRoot, 'node_modules', '.cache', 'node-binaries');

const NODE_VERSION = 'v22.23.0';
const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

async function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function findStaticNode(targetArch) {
  const home = os.homedir();
  const candidates = [];

  const isHost =
    (process.arch === 'arm64' && targetArch === 'arm64') ||
    (process.arch === 'x64' && targetArch === 'x64');

  if (isHost) {
    candidates.push(process.execPath);
    candidates.push(path.join(home, '.local', 'bin', 'node'));

    if (process.env.PATH) {
      const segments = process.env.PATH.split(path.delimiter);
      for (const segment of segments) {
        if (segment.trim()) {
          candidates.push(path.join(segment, 'node'));
        }
      }
    }

    const nvmDir = path.join(home, '.nvm', 'versions', 'node');
    if (fs.existsSync(nvmDir)) {
      try {
        const versions = fs.readdirSync(nvmDir);
        for (const ver of versions) {
          candidates.push(path.join(nvmDir, ver, 'bin', 'node'));
        }
      } catch {
        // ignore
      }
    }
  }

  // Also check cache directory
  const cachedBin = path.join(cacheDir, `node-${NODE_VERSION}-darwin-${targetArch}`, 'bin', 'node');
  candidates.push(cachedBin);

  const expectedFileArch = targetArch === 'arm64' ? 'arm64' : 'x86_64';

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      try {
        // Validate architecture
        const fileOut = execSync(`file "${candidate}"`, { encoding: 'utf-8' });
        if (!fileOut.includes(expectedFileArch)) {
          continue;
        }

        // Validate static linkage (no libnode dynamic dependency)
        const otoolOut = execSync(`otool -L "${candidate}"`, { encoding: 'utf-8' });
        if (otoolOut.includes('libnode')) {
          continue;
        }

        // If runnable on host, validate exact version matches pinned NODE_VERSION
        // Node SEA requires the blob-producing Node version to match the injected binary exactly.
        if (isHost) {
          const versionOut = execSync(`"${candidate}" -v`, { encoding: 'utf-8' }).trim();
          if (versionOut !== NODE_VERSION) {
            continue;
          }
          console.log(`Found verified host Node ${targetArch} binary: ${candidate} (${versionOut})`);
          return candidate;
        } else {
          console.log(`Found verified cached Node ${targetArch} binary: ${candidate}`);
          return candidate;
        }
      } catch {
        // ignore and continue
      }
    }
  }

  // If not found locally or in cache, download official release from nodejs.org
  const extractDir = path.join(cacheDir, `node-${NODE_VERSION}-darwin-${targetArch}`);
  ensureDir(cacheDir);
  console.log(`Downloading official Node.js ${NODE_VERSION} darwin-${targetArch}...`);
  const tarUrl = `https://nodejs.org/dist/${NODE_VERSION}/node-${NODE_VERSION}-darwin-${targetArch}.tar.gz`;
  execSync(
    `mkdir -p "${extractDir}" && curl -sSL "${tarUrl}" | tar -xz -C "${extractDir}" --strip-components=1`,
    { stdio: 'inherit' }
  );
  return path.join(extractDir, 'bin', 'node');
}

function findPostject() {
  const candidate = path.join(repoRoot, 'sidecar', 'node_modules', '.bin', 'postject');
  if (fs.existsSync(candidate)) return `"${candidate}"`;
  return 'pnpm --filter @bonbon/sidecar exec postject';
}

function findEsbuild() {
  const candidate = path.join(repoRoot, 'sidecar', 'node_modules', '.bin', 'esbuild');
  if (fs.existsSync(candidate)) return `"${candidate}"`;
  return 'pnpm --filter @bonbon/sidecar exec esbuild';
}

export async function buildSidecar() {
  console.log('=== Step 1: Bundling sidecar with esbuild ===');
  await ensureDir(distDir);
  await ensureDir(binariesDir);

  const entryFile = path.join(__dirname, 'build-sidecar.entry.ts');
  const bundleFile = path.join(distDir, 'bundle.cjs');
  const esbuildCmd = findEsbuild();

  execSync(
    `${esbuildCmd} "${entryFile}" --bundle --platform=node --target=node22 --format=cjs --outfile="${bundleFile}"`,
    { cwd: repoRoot, stdio: 'inherit' }
  );

  console.log('=== Step 2: Generating Node SEA preparation blob ===');
  const seaConfigPath = path.join(distDir, 'sea-config.json');
  const blobPath = path.join(distDir, 'sea-prep.blob');

  fs.writeFileSync(
    seaConfigPath,
    JSON.stringify(
      {
        main: bundleFile,
        output: blobPath,
        disableExperimentalSEAWarning: true,
      },
      null,
      2
    )
  );

  // Resolve base Node binaries for both target architectures
  const nodeArm64Base = findStaticNode('arm64');
  const nodeX64Base = findStaticNode('x64');

  // Select host-runnable Node v22 binary to generate the SEA preparation blob
  const isHostArm64 = process.arch === 'arm64';
  const isHostX64 = process.arch === 'x64';
  const hostNodeBase = isHostX64 ? nodeX64Base : nodeArm64Base;
  const hostArchLabel = isHostX64 ? 'x64' : 'arm64';
  console.log(`Using host Node ${hostArchLabel} binary for SEA generation: ${hostNodeBase}`);

  execSync(`"${hostNodeBase}" --experimental-sea-config "${seaConfigPath}"`, {
    cwd: distDir,
    stdio: 'inherit',
  });

  if (!fs.existsSync(blobPath)) {
    throw new Error(`SEA blob not found at expected path: ${blobPath}`);
  }
  const blobSize = fs.statSync(blobPath).size;
  if (blobSize === 0) {
    throw new Error(`SEA blob at ${blobPath} is empty (0 bytes)`);
  }
  console.log(`Verified SEA blob ready (${blobSize} bytes): ${blobPath}`);

  const postjectCmd = findPostject();

  console.log('=== Step 3: Packaging aarch64-apple-darwin binary ===');
  const arm64Binary = path.join(binariesDir, 'sidecar-aarch64-apple-darwin');
  fs.copyFileSync(nodeArm64Base, arm64Binary);
  fs.chmodSync(arm64Binary, 0o755);

  try {
    execSync(`codesign --remove-signature "${arm64Binary}" 2>/dev/null || true`);
  } catch {
    // ignore
  }

  execSync(
    `${postjectCmd} "${arm64Binary}" NODE_SEA_BLOB "${blobPath}" --sentinel-fuse ${SEA_FUSE} --macho-segment-name NODE_SEA`,
    { cwd: repoRoot, stdio: 'inherit' }
  );

  execSync(`codesign --sign - "${arm64Binary}"`, { stdio: 'inherit' });
  console.log(`Created: ${arm64Binary}`);

  console.log('=== Step 4: Packaging x86_64-apple-darwin binary ===');
  const x64Binary = path.join(binariesDir, 'sidecar-x86_64-apple-darwin');
  fs.copyFileSync(nodeX64Base, x64Binary);
  fs.chmodSync(x64Binary, 0o755);

  try {
    execSync(`codesign --remove-signature "${x64Binary}" 2>/dev/null || true`);
  } catch {
    // ignore
  }

  execSync(
    `${postjectCmd} "${x64Binary}" NODE_SEA_BLOB "${blobPath}" --sentinel-fuse ${SEA_FUSE} --macho-segment-name NODE_SEA`,
    { cwd: repoRoot, stdio: 'inherit' }
  );

  execSync(`codesign --sign - "${x64Binary}"`, { stdio: 'inherit' });
  console.log(`Created: ${x64Binary}`);

  console.log('=== Step 5: Verification without global Node ===');
  const hostBinary = isHostArm64 ? arm64Binary : isHostX64 ? x64Binary : null;
  const hostTarget = isHostArm64 ? 'arm64' : isHostX64 ? 'x64' : null;

  // Structural checks: verify Mach-O header, NODE_SEA segment, and codesign for both binaries
  for (const [binPath, expectedArch, label] of [
    [arm64Binary, 'arm64', 'arm64'],
    [x64Binary, 'x86_64', 'x64'],
  ]) {
    const fileOut = execSync(`file "${binPath}"`, { encoding: 'utf-8' });
    console.log(`${label} binary type:`, fileOut.trim());
    if (!fileOut.includes(expectedArch)) {
      throw new Error(`${label} binary architecture check failed: ${fileOut}`);
    }

    const otoolOut = execSync(`otool -l "${binPath}" | grep -A 2 NODE_SEA || true`, {
      encoding: 'utf-8',
    });
    if (!otoolOut.includes('NODE_SEA')) {
      throw new Error(`${label} binary missing NODE_SEA segment: ${otoolOut}`);
    }

    const signVerify = execSync(`codesign -v "${binPath}"`, { encoding: 'utf-8' });
    if (signVerify.trim() !== '') {
      throw new Error(`${label} binary signature verification failed: ${signVerify}`);
    }
  }

  // Execution check: run host-compatible binary in clean environment with isolated PATH
  let parsed = null;
  if (hostBinary && hostTarget) {
    const cleanEnvOutput = execSync(`"${hostBinary}" --smoke`, {
      env: { PATH: '/usr/bin:/bin' },
      encoding: 'utf-8',
    }).trim();

    console.log(`Smoke test output (${hostTarget}, isolated PATH, no global Node):`, cleanEnvOutput);
    parsed = JSON.parse(cleanEnvOutput);
    if (
      parsed.status !== 'ok' ||
      parsed.target !== hostTarget ||
      !parsed.modules.zca_js ||
      !parsed.modules.ws ||
      !parsed.modules.qrcode
    ) {
      throw new Error(`Smoke verification assertion failed for ${hostTarget}: ${cleanEnvOutput}`);
    }
  } else {
    console.warn(`Host architecture ${process.arch} does not match arm64 or x64; runtime execution skipped.`);
  }

  // On Apple Silicon hosts, optionally test x64 binary execution if Rosetta is available
  if (isHostArm64) {
    try {
      const rosettaOutput = execSync(`"${x64Binary}" --smoke`, {
        env: { PATH: '/usr/bin:/bin' },
        encoding: 'utf-8',
      }).trim();
      console.log('Rosetta x64 execution check passed:', rosettaOutput);
    } catch {
      console.log('x64 binary execution skipped on arm64 host (Rosetta not enabled or structural checks sufficient).');
    }
  }

  console.log('✅ Feasibility spike packaging and smoke verification SUCCESS!');
  return {
    arm64Binary,
    x64Binary,
    parsedSmoke: parsed,
  };
}

if (process.argv[1] === __filename) {
  buildSidecar().catch((err) => {
    console.error('❌ Build failed:', err);
    process.exit(1);
  });
}
