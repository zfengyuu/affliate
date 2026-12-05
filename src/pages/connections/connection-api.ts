import { invoke } from "@tauri-apps/api/core";
import type { ChannelAccount, ChannelType } from "@bonbon/contracts";
import { z } from "zod";

import { tauriClient } from "@/lib/tauri-client";

const channel = z.enum(["MOCK", "ZALO_PERSONAL", "ZALO_GMF", "TELEGRAM"]);
const connectionState = z.enum([
  "DISCONNECTED",
  "CONNECTING",
  "QR_WAIT",
  "CONNECTED",
  "LISTENING",
  "DEGRADED",
  "RECONNECTING",
  "STOPPED",
]);

const lifecycleError = z
  .object({
    code: z.string().max(100),
    attempt: z.number().int().min(0).max(255),
    retryable: z.boolean(),
    message: z.string().optional(),
    action: z.string().optional(),
  })
  .transform(({ code, attempt, retryable }) => ({
    code: /^[A-Z0-9_]+$/.test(code) ? code : "UNKNOWN_ERROR",
    attempt,
    retryable,
  }));

const connectionSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  accountId: z.string().min(1).max(128),
  channel,
  state: connectionState,
  connected: z.boolean(),
  listening: z.boolean(),
  attempt: z.number().int().min(0).max(255),
  retryLimit: z.number().int().min(1).max(255),
  qrExpiresAt: z.string().nullable().optional(),
  lastError: lifecycleError.nullable().optional(),
  updatedAt: z.string().min(1).max(64),
});

const qrResponseSchema = z.union([
  z.object({
    account_id: z.string().min(1).max(128),
    qr_image: z.string().startsWith("data:image/png;base64,").max(100_000),
    expires_in_seconds: z.number().int().positive().max(100),
  }),
]);

export type ConnectionState = z.infer<typeof connectionState>;
export type ConnectionSnapshot = z.infer<typeof connectionSnapshotSchema>;
export type LoginRequest = { account_id: string; channel: ChannelType };

export class ConnectionApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConnectionApiError";
  }
}

async function invokeRequest<T>(
  command: string,
  request: Record<string, unknown>,
  schema: z.ZodType<T>,
  errorMessage: string,
): Promise<T> {
  let result: unknown;
  try {
    result = await invoke<unknown>(command, { request });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error) {
      if (error.code === "ZALO_IDENTITY_REQUIRED") {
        throw new ConnectionApiError(
          "Hãy tạo hồ sơ thử nghiệm mới có mã người dùng Zalo.",
        );
      }
      if (error.code === "KILL_SWITCH_ACTIVE") {
        throw new ConnectionApiError(
          "Bỏ tạm dừng trước khi kết nối tài khoản thử.",
        );
      }
    }
    throw new ConnectionApiError(errorMessage);
  }

  const parsed = schema.safeParse(result);
  if (!parsed.success) throw new ConnectionApiError(errorMessage);
  return parsed.data;
}

function snapshotSchemaFor(accountId: string) {
  return connectionSnapshotSchema.refine(
    (snapshot) => snapshot.accountId === accountId,
    "The response does not match the requested account.",
  );
}

export const connectionApi = {
  async createZaloPersonalTestAccount(
    displayName: string,
    expectedUserId: string,
  ): Promise<ChannelAccount> {
    try {
      return await tauriClient.createZaloPersonalTestAccount({
        display_name: displayName,
        expected_user_id: expectedUserId,
      });
    } catch {
      throw new ConnectionApiError("Không thể tạo tài khoản Zalo thử nghiệm.");
    }
  },

  async listAccounts(): Promise<ChannelAccount[]> {
    try {
      const accounts = await tauriClient.listAccounts();
      return accounts.map((account) => {
        const safeAccount = { ...account };
        delete safeAccount.last_error;
        return safeAccount;
      });
    } catch {
      throw new ConnectionApiError("Không thể tải danh sách kết nối.");
    }
  },

  getState(request: LoginRequest) {
    return invokeRequest(
      "get_connection_state",
      request,
      snapshotSchemaFor(request.account_id),
      "Chưa thể xác minh trạng thái kết nối.",
    );
  },

  startLogin(request: LoginRequest) {
    return invokeRequest(
      "start_login",
      request,
      snapshotSchemaFor(request.account_id),
      "Không thể bắt đầu kết nối.",
    );
  },

  startListening(request: LoginRequest) {
    return invokeRequest(
      "start_listening",
      request,
      snapshotSchemaFor(request.account_id),
      "Không thể bắt đầu lắng nghe.",
    );
  },

  reconnect(request: LoginRequest) {
    return invokeRequest(
      "reconnect_account",
      request,
      snapshotSchemaFor(request.account_id),
      "Không thể kết nối lại.",
    );
  },

  disconnect(request: LoginRequest) {
    return invokeRequest(
      "disconnect_account",
      request,
      snapshotSchemaFor(request.account_id),
      "Chưa thể xác nhận listener đã dừng.",
    );
  },

  async getEphemeralQr(
    accountId: string,
  ): Promise<{ expiresInSeconds: number; qrImage: string }> {
    let result: unknown;
    try {
      result = await invoke<unknown>("get_ephemeral_qr", {
        request: { account_id: accountId },
      });
    } catch {
      throw new ConnectionApiError("Connector chưa cấp được mã ghép nối.");
    }

    const parsed = qrResponseSchema.safeParse(result);
    if (!parsed.success) {
      throw new ConnectionApiError("Connector chưa cấp được mã ghép nối.");
    }

    // This one-time image is used only as an <img> source, then discarded when the dialog
    // closes or expires. It is never written to browser storage or logs.
    return {
      expiresInSeconds: parsed.data.expires_in_seconds,
      qrImage: parsed.data.qr_image,
    };
  },

  async logoutAccount(accountId: string): Promise<void> {
    const response = await invokeRequest(
      "logout_account",
      { account_id: accountId },
      z.object({ success: z.literal(true) }),
      "Chưa thể xác nhận phiên đã bị xóa.",
    );
    if (!response.success) {
      throw new ConnectionApiError("Chưa thể xác nhận phiên đã bị xóa.");
    }
  },
};
