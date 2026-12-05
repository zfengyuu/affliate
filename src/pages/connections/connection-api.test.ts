import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, listAccounts } = vi.hoisted(() => ({
  invoke: vi.fn(),
  listAccounts: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/lib/tauri-client", () => ({ tauriClient: { listAccounts } }));

import { connectionApi } from "@/pages/connections/connection-api";

describe("connectionApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns only a bounded QR image to the one-time pairing view", async () => {
    const privateQrPayload = "mock-session-token-should-never-render";
    const qrImage = "data:image/png;base64,c3ludGhldGljLXFy";
    invoke.mockResolvedValue({
      account_id: "account-1",
      qr_image: qrImage,
      expires_in_seconds: 30,
    });

    const result = await connectionApi.getEphemeralQr("account-1");

    expect(result).toEqual({ expiresInSeconds: 30, qrImage });
    expect(JSON.stringify(result)).not.toContain(privateQrPayload);
    expect(invoke).toHaveBeenCalledWith("get_ephemeral_qr", {
      request: { account_id: "account-1" },
    });
  });

  it("sanitizes lifecycle errors before returning a snapshot", async () => {
    const privateDetail = "session-secret-value";
    invoke.mockResolvedValue({
      schemaVersion: 1,
      accountId: "account-1",
      channel: "MOCK",
      state: "DEGRADED",
      connected: false,
      listening: false,
      attempt: 1,
      retryLimit: 3,
      qrExpiresAt: null,
      lastError: {
        code: "CONNECTOR_UNAVAILABLE",
        message: privateDetail,
        action: `retry ${privateDetail}`,
        attempt: 1,
        retryable: true,
      },
      updatedAt: "2026-11-20T01:00:00.000Z",
    });

    const snapshot = await connectionApi.getState({
      account_id: "account-1",
      channel: "MOCK",
    });

    expect(snapshot.lastError).toEqual({
      code: "CONNECTOR_UNAVAILABLE",
      attempt: 1,
      retryable: true,
    });
    expect(JSON.stringify(snapshot)).not.toContain(privateDetail);
  });

  it("returns a generic error for invalid QR responses without exposing payload text", async () => {
    const privateQrPayload = "secret-in-invalid-response";
    invoke.mockResolvedValue({
      account_id: "account-1",
      qr_payload: privateQrPayload,
      expires_in_seconds: 0,
    });

    await expect(connectionApi.getEphemeralQr("account-1")).rejects.toThrow(
      "Connector chưa cấp được mã ghép nối.",
    );
    await expect(connectionApi.getEphemeralQr("account-1")).rejects.not.toThrow(
      privateQrPayload,
    );
  });
});
