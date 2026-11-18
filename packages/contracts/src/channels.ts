/**
 * Bòn Bon Automation — Shared Contracts: Channel Adapters
 * Schema Version: 1
 *
 * These are provider-neutral domain contracts. Concrete SDK/client types belong
 * inside an adapter implementation and must be mapped before crossing this API.
 */

import type { IsoUtcTimestamp } from './common.js';
import type { ChannelType, ChannelStatus } from './enums.js';

export interface ChannelCapabilities {
  channel: ChannelType;
  supportsInGroupReply: boolean;
  supportsCrossGroupRepublish: boolean;
  supportsQrLogin: boolean;
  supportsDirectCredentials: boolean;
  maxTextLength: number;
  rateLimitPerMinute: number;
  isExperimental: boolean;
}

export interface ChannelHeartbeat {
  accountId: string;
  channel: ChannelType;
  status: ChannelStatus;
  timestamp: IsoUtcTimestamp;
  metadata?: Record<string, unknown>;
}

export const AdapterCommand = {
  CONNECT: 'connect',
  DISCONNECT: 'disconnect',
  LIST_GROUPS: 'listGroups',
  SUBSCRIBE: 'subscribe',
  SEND: 'send',
  HEALTH: 'health',
} as const;
export type AdapterCommand = (typeof AdapterCommand)[keyof typeof AdapterCommand];

/** Retry guidance shared by every adapter; UNKNOWN_OUTCOME must not auto-retry a send. */
export const RetryDisposition = {
  NEVER: 'NEVER',
  SAFE: 'SAFE',
  AFTER_DELAY: 'AFTER_DELAY',
  UNKNOWN_OUTCOME: 'UNKNOWN_OUTCOME',
} as const;
export type RetryDisposition = (typeof RetryDisposition)[keyof typeof RetryDisposition];

export type AdapterRetryPolicy =
  | { disposition: typeof RetryDisposition.AFTER_DELAY; after_ms: number }
  | {
      disposition:
        | typeof RetryDisposition.NEVER
        | typeof RetryDisposition.SAFE
        | typeof RetryDisposition.UNKNOWN_OUTCOME;
      after_ms?: never;
    };

export interface AdapterCommandFailure {
  code: string;
  message: string;
  retry: AdapterRetryPolicy;
}

/** A correlated ACK is returned for every command, including command failures. */
export type AdapterCommandAck<TCommand extends AdapterCommand, TData> =
  | {
      command_id: string;
      command: TCommand;
      acknowledged_at: IsoUtcTimestamp;
      ok: true;
      data: TData;
    }
  | {
      command_id: string;
      command: TCommand;
      acknowledged_at: IsoUtcTimestamp;
      ok: false;
      error: AdapterCommandFailure;
    };

export interface NormalizedChannelGroup {
  group_id: string;
  name: string;
  is_direct: boolean;
  member_count?: number;
  updated_at?: IsoUtcTimestamp;
}

export interface NormalizedChannelMessage {
  message_id: string;
  /** Stable conversation/thread ID, supplied by the provider or derived from its group. */
  thread_id: string;
  group_id: string;
  sender_id: string;
  sender_name?: string;
  text: string;
  sent_at: IsoUtcTimestamp;
  is_from_self: boolean;
}

interface AdapterEventBase {
  schema_version: 1;
  /** Stable for a source event across redelivery and process restarts. */
  event_id: string;
  /** Stable conversation ID; group events use the corresponding group's thread. */
  thread_id: string;
  channel: ChannelType;
  account_id: string;
  occurred_at: IsoUtcTimestamp;
}

export type ChannelAdapterEvent =
  | (AdapterEventBase & {
      event_type: 'GROUP_UPSERTED';
      payload: NormalizedChannelGroup;
    })
  | (AdapterEventBase & {
      event_type: 'GROUP_REMOVED';
      payload: Pick<NormalizedChannelGroup, 'group_id'>;
    })
  | (AdapterEventBase & {
      event_type: 'MESSAGE_RECEIVED';
      payload: NormalizedChannelMessage;
    });

export interface StableEventIdentity {
  channel: ChannelType;
  account_id: string;
  external_event_id: string;
}

export interface StableThreadIdentity {
  channel: ChannelType;
  account_id: string;
  /** Use the provider thread ID when available; otherwise use the normalized group ID. */
  external_thread_id?: string;
  group_id: string;
}

/** Deterministic IDs make duplicate delivery dedupable without provider SDK types. */
export function createStableEventId(identity: StableEventIdentity): string {
  return `event:${encodeURIComponent(identity.channel)}:${encodeURIComponent(identity.account_id)}:${encodeURIComponent(identity.external_event_id)}`;
}

/** Falls back to the normalized group ID for channels without threaded messages. */
export function createStableThreadId(identity: StableThreadIdentity): string {
  const threadKey = identity.external_thread_id || identity.group_id;
  return `thread:${encodeURIComponent(identity.channel)}:${encodeURIComponent(identity.account_id)}:${encodeURIComponent(threadKey)}`;
}
