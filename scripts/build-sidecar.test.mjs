import test from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const srcTauriDir = path.join(repoRoot, 'src-tauri');
const binariesDir = path.join(srcTauriDir, 'binaries');

test('P04-T03: sidecar dev binaries exist for arm64 and x64', () => {
  const arm64Binary = path.join(binariesDir, 'sidecar-aarch64-apple-darwin');
  const x64Binary = path.join(binariesDir, 'sidecar-x86_64-apple-darwin');

  assert.ok(fs.existsSync(arm64Binary), 'sidecar-aarch64-apple-darwin binary must exist');
  assert.ok(fs.existsSync(x64Binary), 'sidecar-x86_64-apple-darwin binary must exist');

  const arm64Stat = fs.statSync(arm64Binary);
  const x64Stat = fs.statSync(x64Binary);
  assert.ok(arm64Stat.size > 20_000_000, 'arm64 binary must be a complete self-contained binary (>20MB)');
  assert.ok(x64Stat.size > 20_000_000, 'x64 binary must be a complete self-contained binary (>20MB)');
});

test('P04-T03: arm64 sidecar binary runs without global Node in PATH and smoke-loads modules', () => {
  const arm64Binary = path.join(binariesDir, 'sidecar-aarch64-apple-darwin');

  // Completely clean environment: PATH has only /usr/bin:/bin, no node, no npm, no nvm
  const output = execSync(`"${arm64Binary}" --smoke`, {
    env: { PATH: '/usr/bin:/bin' },
    encoding: 'utf-8',
  }).trim();

  const parsed = JSON.parse(output);
  assert.equal(parsed.status, 'ok', 'Status must be ok');
  assert.equal(parsed.bundler, 'node-sea+esbuild', 'Bundler must match node-sea+esbuild');
  assert.equal(parsed.modules.zca_js, true, 'zca-js must be loaded and functional');
  assert.equal(parsed.modules.ws, true, 'ws must be loaded and functional');
  assert.equal(parsed.modules.qrcode, true, 'qrcode must be loaded and functional');
  assert.ok(parsed.qr_sample_len > 100, 'qrcode must produce valid in-memory data URL');
});

test('P04-T03: arm64 sidecar binary supports --version and --help flags', () => {
  const arm64Binary = path.join(binariesDir, 'sidecar-aarch64-apple-darwin');

  const versionOut = execSync(`"${arm64Binary}" --version`, {
    env: { PATH: '/usr/bin:/bin' },
    encoding: 'utf-8',
  }).trim();
  assert.equal(versionOut, '0.1.0', 'Version flag must return 0.1.0');

  const helpOut = execSync(`"${arm64Binary}" --help`, {
    env: { PATH: '/usr/bin:/bin' },
    encoding: 'utf-8',
  }).trim();
  assert.ok(helpOut.includes('BonBon Automation Sidecar'), 'Help text must contain description');
});

test('P04-T03: x86_64 sidecar binary has valid Mach-O header and NODE_SEA segment', () => {
  const x64Binary = path.join(binariesDir, 'sidecar-x86_64-apple-darwin');

  const fileOutput = execSync(`file "${x64Binary}"`, { encoding: 'utf-8' });
  assert.ok(fileOutput.includes('Mach-O 64-bit executable x86_64'), 'Binary must be x86_64 Mach-O');

  const otoolOutput = execSync(`otool -l "${x64Binary}"`, { encoding: 'utf-8' });
  assert.ok(otoolOutput.includes('NODE_SEA'), 'Binary must contain NODE_SEA segment');
  assert.ok(otoolOutput.includes('__NODE_SEA_BLOB'), 'Binary must contain __NODE_SEA_BLOB section');

  const signOutput = execSync(`codesign -v "${x64Binary}"`, { encoding: 'utf-8' });
  assert.equal(signOutput, '', 'Binary must have valid ad-hoc signature');
});

test('P04-T03: Tauri config declares sidecar externalBin and cargo check passes', () => {
  const tauriConfPath = path.join(srcTauriDir, 'tauri.conf.json');
  const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf-8'));

  assert.ok(Array.isArray(tauriConf.bundle?.externalBin), 'tauri.conf.json bundle.externalBin must be an array');
  assert.ok(
    tauriConf.bundle.externalBin.includes('binaries/sidecar'),
    'tauri.conf.json must include binaries/sidecar in externalBin'
  );

  // Cargo outputs progress to stderr; execSync succeeds (exits 0) without throwing.
  const cargoCheck = execSync('cargo check 2>&1', { cwd: srcTauriDir, encoding: 'utf-8' });
  assert.ok(cargoCheck.includes('Finished') || cargoCheck.includes('Checking'), 'cargo check must succeed');
});
