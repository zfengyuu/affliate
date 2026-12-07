export const IPC_VERSION = 1 as const;
export const DEFAULT_MAX_FRAME_BYTES = 256 * 1024;
export const DEFAULT_MAX_PENDING = 64;

export const RPC_OPERATIONS = [
  "CONNECT",
  "DISCONNECT",
  "START_LISTENING",
  "GET_CONNECTION_STATE",
  "RECONNECT",
  "LIST_GROUPS",
  "SEND_MESSAGE",
  "ACK_TELEGRAM_EVENT",
  "HEALTH",
  "GET_EPHEMERAL_QR",
  "ZALO_KILL_SWITCH",
  "ZALO_SOURCE_GRANTS",
  "PROCESS_CONTENT",
  "CONVERT_AFFILIATE",
] as const;

export type RpcOperation = (typeof RPC_OPERATIONS)[number];

interface RpcRequestEnvelope {
  v: typeof IPC_VERSION;
  id: string;
  sentAt: string;
  payload: Record<string, unknown>;
}

export type RpcRequest = RpcRequestEnvelope &
  (
    | {
        op: "CONVERT_AFFILIATE" | "ZALO_KILL_SWITCH";
        accountId?: never;
        channel?: never;
      }
    | { op: "HEALTH"; accountId?: string; channel?: string }
    | {
        op: Exclude<
          RpcOperation,
          "CONVERT_AFFILIATE" | "ZALO_KILL_SWITCH" | "HEALTH"
        >;
        accountId: string;
        channel: string;
      }
  );

export interface RpcError {
  code: string;
  message: string;
  retryable: boolean;
}

export interface RpcResponse {
  v: typeof IPC_VERSION;
  requestId: string;
  ok: boolean;
  result?: unknown;
  error?: RpcError;
}

export class IpcProtocolError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "IpcProtocolError";
    this.code = code;
  }
}

const operationSet = new Set<string>(RPC_OPERATIONS);
const secretFieldNames = new Set(
  [
    "auth",
    "authorization",
    "accesstoken",
    "apitoken",
    "bottoken",
    "cookie",
    "cookies",
    "password",
    "qrpayload",
    "qrcode",
    "qrcodetext",
    "qrsecret",
    "secret",
    "secretkey",
    "sessionkey",
    "token",
    "telegramtoken",
    "zaloCookie",
  ].map((name) => name.toLowerCase()),
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertJsonDepth(value: unknown, depth = 0): void {
  if (depth > 32)
    throw new IpcProtocolError(
      "FRAME_TOO_DEEP",
      "IPC frame nesting is too deep.",
    );
  if (Array.isArray(value)) {
    for (const item of value) assertJsonDepth(item, depth + 1);
  } else if (isRecord(value)) {
    for (const child of Object.values(value)) assertJsonDepth(child, depth + 1);
  }
}

export function assertNoSecretFields(value: unknown): void {
  const visit = (current: unknown, depth: number): void => {
    if (depth > 32)
      throw new IpcProtocolError(
        "FRAME_TOO_DEEP",
        "IPC frame nesting is too deep.",
      );
    if (Array.isArray(current)) {
      for (const item of current) visit(item, depth + 1);
      return;
    }
    if (!isRecord(current)) return;
    for (const [key, child] of Object.entries(current)) {
      const normalized = key.replace(/[^a-z0-9]/gi, "").toLowerCase();
      if (secretFieldNames.has(normalized)) {
        throw new IpcProtocolError(
          "SECRET_FIELD",
          "IPC output contains a prohibited secret field.",
        );
      }
      visit(child, depth + 1);
    }
  };
  visit(value, 0);
}

export function parseRequestFrame(
  frame: string | Uint8Array,
  maxFrameBytes = DEFAULT_MAX_FRAME_BYTES,
): RpcRequest {
  const text =
    typeof frame === "string" ? frame : new TextDecoder().decode(frame);
  if (new TextEncoder().encode(text).byteLength > maxFrameBytes) {
    throw new IpcProtocolError(
      "FRAME_TOO_LARGE",
      "IPC frame exceeds the configured byte limit.",
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new IpcProtocolError(
      "MALFORMED_JSON",
      "IPC frame is not valid JSON.",
    );
  }

  assertJsonDepth(parsed);
  if (!isRecord(parsed))
    throw new IpcProtocolError(
      "INVALID_FRAME",
      "IPC request must be a JSON object.",
    );
  if (parsed.v !== IPC_VERSION)
    throw new IpcProtocolError(
      "UNSUPPORTED_VERSION",
      "IPC protocol version is unsupported.",
    );
  if (
    typeof parsed.id !== "string" ||
    !/^[A-Za-z0-9_.:-]{1,128}$/.test(parsed.id)
  ) {
    throw new IpcProtocolError(
      "INVALID_REQUEST_ID",
      "IPC request id is invalid.",
    );
  }
  if (typeof parsed.op !== "string" || !operationSet.has(parsed.op)) {
    throw new IpcProtocolError(
      "INVALID_OPERATION",
      "IPC operation is unsupported.",
    );
  }
  if (
    typeof parsed.sentAt !== "string" ||
    Number.isNaN(Date.parse(parsed.sentAt))
  ) {
    throw new IpcProtocolError(
      "INVALID_TIMESTAMP",
      "IPC request timestamp is invalid.",
    );
  }
  if (parsed.accountId !== undefined && typeof parsed.accountId !== "string") {
    throw new IpcProtocolError(
      "INVALID_ACCOUNT_ID",
      "IPC account id must be a string.",
    );
  }
  if (parsed.channel !== undefined && typeof parsed.channel !== "string") {
    throw new IpcProtocolError(
      "INVALID_CHANNEL",
      "IPC channel must be a string.",
    );
  }
  if (parsed.op === "CONVERT_AFFILIATE" || parsed.op === "ZALO_KILL_SWITCH") {
    if (parsed.accountId !== undefined || parsed.channel !== undefined) {
      throw new IpcProtocolError(
        "UNEXPECTED_ACCOUNT_SCOPE",
        "Process-wide IPC operations cannot target an account.",
      );
    }
  } else if (parsed.op !== "HEALTH") {
    if (
      typeof parsed.accountId !== "string" ||
      parsed.accountId.trim().length === 0
    ) {
      throw new IpcProtocolError(
        "INVALID_ACCOUNT_ID",
        "Account-scoped IPC operations require an account id.",
      );
    }
    if (
      typeof parsed.channel !== "string" ||
      parsed.channel.trim().length === 0
    ) {
      throw new IpcProtocolError(
        "INVALID_CHANNEL",
        "Account-scoped IPC operations require a channel.",
      );
    }
  }
  if (!isRecord(parsed.payload))
    throw new IpcProtocolError(
      "INVALID_PAYLOAD",
      "IPC payload must be a JSON object.",
    );

  return parsed as unknown as RpcRequest;
}

export function encodeResponse(
  response: RpcResponse,
  maxFrameBytes = DEFAULT_MAX_FRAME_BYTES,
): string {
  assertNoSecretFields(response);
  const line = `${JSON.stringify(response)}\n`;
  if (new TextEncoder().encode(line).byteLength > maxFrameBytes) {
    throw new IpcProtocolError(
      "FRAME_TOO_LARGE",
      "IPC response exceeds the configured byte limit.",
    );
  }
  return line;
}

/** Failures whose code and retry state are safe to expose as a transport ACK. */
export class RpcFailure extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, retryable = false) {
    super("Sidecar connector operation failed.");
    this.code = code;
    this.retryable = retryable;
  }
}

export function encodeEvent(
  event: object,
  maxFrameBytes = DEFAULT_MAX_FRAME_BYTES,
): string {
  assertNoSecretFields(event);
  const line = JSON.stringify(event) + "\n";
  if (new TextEncoder().encode(line).byteLength > maxFrameBytes) {
    throw new IpcProtocolError(
      "FRAME_TOO_LARGE",
      "Event exceeded the IPC frame limit.",
    );
  }
  return line;
}
