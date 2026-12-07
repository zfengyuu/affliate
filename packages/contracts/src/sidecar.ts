/**
 * Bòn Bon Automation — Shared Contracts: Node.js Sidecar IPC Protocol
 * Schema Version: 1
 *
 * Defines the NDJSON Stdin/Stdout protocol between Rust Core and Node Sidecar.
 * Includes strict zero-secret enforcement (no cookies, passwords, tokens, or QR secrets in events).
 */

import { SCHEMA_VERSION, type IsoUtcTimestamp } from "./common.ts";
import type { ChannelType, ErrorCode } from "./enums.ts";

export const SIDECAR_PROTOCOL_VERSION = SCHEMA_VERSION;

/**
 * Operations sent by Rust Core to Node Sidecar via Stdin.
 */
export const SIDECAR_OPERATIONS = {
  CONNECT: "CONNECT",
  DISCONNECT: "DISCONNECT",
  LIST_GROUPS: "LIST_GROUPS",
  SEND_MESSAGE: "SEND_MESSAGE",
  ACK_TELEGRAM_EVENT: "ACK_TELEGRAM_EVENT",
  HEALTH: "HEALTH",
  GET_EPHEMERAL_QR: "GET_EPHEMERAL_QR",
  ZALO_KILL_SWITCH: "ZALO_KILL_SWITCH",
  ZALO_SOURCE_GRANTS: "ZALO_SOURCE_GRANTS",
  CONVERT_AFFILIATE: "CONVERT_AFFILIATE",
} as const;
export type SidecarOperation =
  (typeof SIDECAR_OPERATIONS)[keyof typeof SIDECAR_OPERATIONS];

/**
 * Event kinds emitted by Node Sidecar to Rust Core via Stdout.
 * Note: QR login text/secrets are NEVER emitted as events.
 */
export const SIDECAR_EVENT_KINDS = {
  STATUS: "STATUS",
  QR_PAIRING_REQUIRED: "QR_PAIRING_REQUIRED",
  MESSAGE: "MESSAGE",
  GROUP_UPSERTED: "GROUP_UPSERTED",
  GROUP_REMOVED: "GROUP_REMOVED",
  TELEGRAM_POLL_CHECKPOINT: "TELEGRAM_POLL_CHECKPOINT",
  SEND_ACK: "SEND_ACK",
  HEALTH: "HEALTH",
  ERROR: "ERROR",
} as const;
export type SidecarEventKind =
  (typeof SIDECAR_EVENT_KINDS)[keyof typeof SIDECAR_EVENT_KINDS];

/**
 * Synchronous / Correlated RPC Request envelope (Rust -> Sidecar).
 */
interface RpcRequestEnvelope<P = unknown> {
  v: typeof SIDECAR_PROTOCOL_VERSION;
  id: string;
  sentAt: IsoUtcTimestamp;
  payload: P;
}

/**
 * Account-scoped connector operations require both accountId and channel. Local affiliate
 * conversion and the process-wide Zalo kill switch are accountless. HEALTH may be accountless.
 */
export type RpcRequest<P = unknown> = RpcRequestEnvelope<P> &
  (
    | {
        op: "CONVERT_AFFILIATE" | "ZALO_KILL_SWITCH";
        accountId?: never;
        channel?: never;
      }
    | { op: "HEALTH"; accountId?: string; channel?: ChannelType }
    | {
        op: Exclude<
          SidecarOperation,
          "CONVERT_AFFILIATE" | "ZALO_KILL_SWITCH" | "HEALTH"
        >;
        accountId: string;
        channel: ChannelType;
      }
  );

/**
 * Synchronous / Correlated RPC Response envelope (Sidecar -> Rust).
 */
export interface RpcResponse<R = unknown> {
  v: typeof SIDECAR_PROTOCOL_VERSION;
  requestId: string;
  ok: boolean;
  result?: R;
  error?: {
    code: ErrorCode | string;
    message: string;
    retryable: boolean;
  };
}

/**
 * Inbound Normalized Message Payload from Sidecar.
 */
export interface InboundMessageContent {
  text?: string;
  urls?: string[];
}

/**
 * Ephemeral QR Pairing Notification payload for UI.
 * Contains ONLY non-sensitive metadata (expiration, timestamps).
 * Absolutely NO QR login text or session tokens allowed in event payloads.
 */
export interface QrPairingRequiredPayload {
  expiresInSeconds?: number;
  sessionStartedAt?: IsoUtcTimestamp;
}

/**
 * Response payload for the dedicated, short-lived GET_EPHEMERAL_QR RPC call.
 * This is retrieved strictly on-demand into RAM and never broadcast over event buses or stored.
 */
export interface EphemeralQrResponse {
  accountId: string;
  qrPayload: string;
  expiresInSeconds: number;
}

/**
 * Outbound Send Message Payload (Rust -> Sidecar).
 */
export interface SendMessagePayload {
  destinationGroupId: string;
  text: string;
  idempotencyKey: string;
}

/**
 * Outbound Send Message ACK (Sidecar -> Rust).
 */
export interface SendAckPayload {
  idempotencyKey: string;
  externalMessageId?: string;
  sentAt: IsoUtcTimestamp;
}

/**
 * Asynchronous Event notification envelope (Sidecar -> Rust).
 * Enforces Zero-Secret invariant: No cookies, passwords, tokens, or QR secrets.
 */
export interface ConnectorEvent {
  v: typeof SIDECAR_PROTOCOL_VERSION;
  eventId: string;
  accountId: string;
  channel: ChannelType;
  kind: SidecarEventKind;
  timestamp: IsoUtcTimestamp;
  groupId?: string;
  messageId?: string;
  fromSelf?: boolean;
  content?: InboundMessageContent;
  qrPairing?: QrPairingRequiredPayload;
  sendAck?: SendAckPayload;
  error?: {
    code: ErrorCode | string;
    message: string;
    retryable: boolean;
  };
}

/**
 * Forbidden secret property names that MUST NEVER appear in any event or IPC envelope.
 */
export const FORBIDDEN_SECRET_KEYS: readonly string[] = [
  "cookie",
  "zalo_cookie",
  "cookies",
  "token",
  "telegram_token",
  "bot_token",
  "api_token",
  "password",
  "secret",
  "session_key",
  "authorization",
  "secret_key",
  "private_key",
  "qr_secret",
  "qrcodetext",
  "qr_code_text",
  "qr_payload",
] as const;

/**
 * Recursively scans an object or array to detect any forbidden secret keys.
 * Returns an array of offending path strings (e.g. "payload.user.cookie").
 */
export function findForbiddenSecretKeys(
  data: unknown,
  currentPath = "",
): string[] {
  if (data === null || data === undefined || typeof data !== "object") {
    return [];
  }

  const detected: string[] = [];

  if (Array.isArray(data)) {
    data.forEach((item, index) => {
      const childPath = currentPath ? `${currentPath}[${index}]` : `[${index}]`;
      detected.push(...findForbiddenSecretKeys(item, childPath));
    });
    return detected;
  }

  const record = data as Record<string, unknown>;
  for (const [key, val] of Object.entries(record)) {
    const lowerKey = key.toLowerCase().replace(/[-_]/g, "");
    const childPath = currentPath ? `${currentPath}.${key}` : key;

    for (const forbidden of FORBIDDEN_SECRET_KEYS) {
      const normalizedForbidden = forbidden.toLowerCase().replace(/[-_]/g, "");
      if (
        lowerKey === normalizedForbidden ||
        lowerKey.includes(normalizedForbidden)
      ) {
        detected.push(childPath);
        break;
      }
    }

    if (val && typeof val === "object") {
      detected.push(...findForbiddenSecretKeys(val, childPath));
    }
  }

  return detected;
}

/**
 * Asserts that an envelope or payload does not contain any forbidden secrets.
 * Throws an Error with the offending field paths if found.
 */
export function assertNoSecrets(data: unknown, contextName = "Payload"): void {
  const violations = findForbiddenSecretKeys(data);
  if (violations.length > 0) {
    throw new Error(
      `[SECURITY VIOLATION] ${contextName} contains forbidden secret keys: ${violations.join(", ")}`,
    );
  }
}
