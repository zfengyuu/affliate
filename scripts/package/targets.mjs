export const PACKAGE_TARGETS = Object.freeze({
  "aarch64-apple-darwin": Object.freeze({
    os: "darwin",
    arch: "arm64",
    bundles: ["app", "dmg"],
    sidecar: "sidecar-aarch64-apple-darwin",
  }),
  "x86_64-apple-darwin": Object.freeze({
    os: "darwin",
    arch: "x64",
    bundles: ["app", "dmg"],
    sidecar: "sidecar-x86_64-apple-darwin",
  }),
  "x86_64-pc-windows-msvc": Object.freeze({
    os: "win32",
    arch: "x64",
    bundles: ["msi", "nsis"],
    sidecar: "sidecar-x86_64-pc-windows-msvc.exe",
  }),
});

export function packageTarget(triple) {
  const target = PACKAGE_TARGETS[triple];
  if (!target) {
    throw new Error(
      `Unsupported target '${triple}'. Supported targets: ${Object.keys(PACKAGE_TARGETS).join(", ")}`,
    );
  }
  return target;
}

export function assertNativePackagingHost(triple, platform, arch) {
  const target = packageTarget(triple);
  if (platform !== target.os) {
    throw new Error(
      `${triple} installer must be built on ${target.os}; current host is ${platform}`,
    );
  }
  if (target.os === "win32" && arch !== target.arch) {
    throw new Error(
      `${triple} installer requires a ${target.arch} Windows host; current host is ${arch}`,
    );
  }
  return target;
}
