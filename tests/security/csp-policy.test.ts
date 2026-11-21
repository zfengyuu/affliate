import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("P07-T04 Security QA: Content Security Policy (CSP)", () => {
  const tauriConfPath = path.resolve(
    __dirname,
    "../../src-tauri/tauri.conf.json",
  );
  const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, "utf-8"));
  const security = tauriConf.app?.security;

  it("configures a non-null, strict production CSP in tauri.conf.json", () => {
    expect(security).toBeDefined();
    expect(security.csp).toBeDefined();
    expect(typeof security.csp).toBe("string");

    const csp = security.csp as string;

    // Disallow default remote origins
    expect(csp).toContain("default-src 'self'");

    // Restrict script execution: disallow unsafe-eval
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("'unsafe-eval'");

    // Strictly limit IPC connections to self, ipc:, and http://ipc.localhost
    expect(csp).toContain("connect-src 'self' ipc: http://ipc.localhost");
    expect(csp).not.toContain("connect-src *");
    expect(csp).not.toContain("https://");

    // Frame and object embedding must be completely blocked
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("object-src 'none'");

    // Base URI locked to self to prevent base tag injection
    expect(csp).toContain("base-uri 'self'");
  });

  it("configures a separate devCsp permitting Vite HMR without compromising production", () => {
    expect(security.devCsp).toBeDefined();
    expect(typeof security.devCsp).toBe("string");

    const devCsp = security.devCsp as string;

    // Must allow Vite development server HMR WebSocket and HTTP
    expect(devCsp).toContain("ws://localhost:5173");
    expect(devCsp).toContain("http://localhost:5173");

    // Must still disallow unsafe object and frame embedding
    expect(devCsp).toContain("object-src 'none'");
    expect(devCsp).toContain("frame-src 'none'");
    expect(devCsp).toContain("base-uri 'self'");
  });

  it("maintains strict separation between prod CSP and devCsp", () => {
    const csp = security.csp as string;
    const devCsp = security.devCsp as string;

    // Production CSP must NEVER contain development server addresses
    expect(csp).not.toContain("localhost:5173");
    expect(csp).not.toContain("ws://");

    // Production CSP is distinct from devCsp
    expect(csp).not.toEqual(devCsp);
  });
});
