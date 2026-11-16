/**
 * Bòn Bon Automation — Shared Contracts: Node.js Sidecar IPC Protocol
 * Schema Version: 1
 *
 * Defines the NDJSON Stdin/Stdout protocol between Rust Core and Node Sidecar.
 * Includes strict zero-secret enforcement (no cookies, passwords, or tokens in events).
 */

import { SCHEMA_VERSION, type IsoUtcTimestamp } from './common.ts';
import type { ChannelType, ErrorCode } from './enums.ts';

export const SIDECAR_PROTOCOL_VERSION = SCHEMA_VERSION;

/**
 * Operations sent by Rust Core to Node Sidecar via Stdin.
 */
export const SIDECAR_OPERATIONS = {
  CONNECT: 'CONNECT',
  DISCONNECT: 'DISCONNECT',
  LIST_GROUPS: 'LIST_GROUPS',
  SEND_MESSAGE: 'SEND_MESSAGE',
  HEALTH: 'HEALTH',
} as const;
export type SidecarOperation = (typeof SIDECAR_OPERATIONS)[keyof typeof SIDECAR_OPERATIONS];

/**
 * Event kinds emitted by Node Sidecar to Rust Core via Stdout.
 */
export const SIDECAR_EVENT_KINDS = {
  STATUS: 'STATUS',
  QR_CODE: 'QR_CODE',
  MESSAGE: 'MESSAGE',
  SEND_ACK: 'SEND_ACK',
  HEALTH: 'HEALTH',
  ERROR: 'ERROR',
} as const;
export type SidecarEventKind = (typeof SIDECAR_EVENT_KINDS)[keyof typeof SIDECAR_EVENT_KINDS];

/**
 * Synchronous / Correlated RPC Request envelope (Rust -> Sidecar).
 */
export interface RpcRequest<P = unknown> {
  v: typeof SIDECAR_PROTOCOL_VERSION;
  id: string;
  op: SidecarOperation;
  accountId: string;
  channel: ChannelType;
  sentAt: IsoUtcTimestamp;
  payload: P;
}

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
 * Ephemeral QR Code Event payload for UI pairing.
 * MUST NOT contain permanent authorization tokens or cookies.
 */
export interface EphemeralQrPayload {
  qrCodeText: string;
  expiresInSeconds?: number;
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
  qr?: EphemeralQrPayload;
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
  'cookie',
  'zalo_cookie',
  'cookies',
  'token',
  'telegram_token',
  'bot_token',
  'api_token',
  'password',
  'secret',
  'session_key',
  'authorization',
  'secret_key',
  'private_key',
] as const;

/**
 * Recursively scans an object or array to detect any forbidden secret keys.
 * Returns an array of offending path strings (e.g. "payload.user.cookie").
 */
export function findForbiddenSecretKeys(data: unknown, currentPath = ''): string[] {
  if (data === null || data === undefined || typeof data !== 'object') {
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
    const lowerKey = key.toLowerCase();
    const childPath = currentPath ? `${currentPath}.${key}` : key;

    for (const forbidden of FORBIDDEN_SECRET_KEYS) {
      if (lowerKey === forbidden || lowerKey.includes(forbidden)) {
        detected.push(childPath);
        break;
      }
    }

    if (val && typeof val === 'object') {
      detected.push(...findForbiddenSecretKeys(val, childPath));
    }
  }

  return detected;
}

/**
 * Asserts that an envelope or payload does not contain any forbidden secrets.
 * Throws an Error with the offending field paths if found.
 */
export function assertNoSecrets(data: unknown, contextName = 'Payload'): void {
  const violations = findForbiddenSecretKeys(data);
  if (violations.length > 0) {
    throw new Error(
      `[SECURITY VIOLATION] ${contextName} contains forbidden secret keys: ${violations.join(', ')}`
    );
  }
}
