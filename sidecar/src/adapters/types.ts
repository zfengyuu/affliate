/** Provider-neutral adapter boundary for the Node sidecar. */

import type {
  AdapterCommandAck,
  ChannelAdapterEvent,
  NormalizedChannelGroup,
} from "@bonbon/contracts/src/channels.js";
import type {
  ChannelStatus,
  ChannelType,
} from "@bonbon/contracts/src/enums.js";
import type { IsoUtcTimestamp } from "@bonbon/contracts/src/common.js";

export interface AdapterCommandInput {
  command_id: string;
  account_id: string;
}

export type ConnectInput = AdapterCommandInput;
export type DisconnectInput = AdapterCommandInput;
export type ListGroupsInput = AdapterCommandInput;
export type HealthInput = AdapterCommandInput;

/** Current, time-bounded consent supplied by Rust. */
export interface ZaloSourceGrant {
  group_id: string;
  expires_at: string;
}

export interface SubscribeInput extends AdapterCommandInput {
  group_ids?: string[];
}

export interface SendInput extends AdapterCommandInput {
  group_id: string;
  thread_id: string;
  text: string;
  /** Stable across retries of this logical send. */
  idempotency_key: string;
  /** Telegram requires an explicit grant. Null denotes destination consent without a deadline. */
  consent_expires_at_ms?: number | null;
  /** Telegram must start sending while Rust still holds its permission lock. */
  dispatch_before_ms?: number;
  /** Admission from the Rust worker while holding the current Zalo grant. */
  zalo_authorization?: {
    expected_user_id: string;
    not_after_ms: number;
  };
}

export interface ConnectionResult {
  status: ChannelStatus;
  connected_at: IsoUtcTimestamp;
}

export interface DisconnectionResult {
  status: ChannelStatus;
  disconnected_at: IsoUtcTimestamp;
}

export interface ListGroupsResult {
  groups: NormalizedChannelGroup[];
  listed_at: IsoUtcTimestamp;
}

export interface SubscriptionResult {
  subscription_id: string;
  subscribed_at: IsoUtcTimestamp;
}

export interface SendResult {
  message_id: string;
  thread_id: string;
  sent_at: IsoUtcTimestamp;
}

export interface HealthResult {
  status: ChannelStatus;
  checked_at: IsoUtcTimestamp;
}

export type AdapterEventHandler = (
  event: ChannelAdapterEvent,
) => void | Promise<void>;

/**
 * Every method returns an ACK correlated by command_id. Concrete provider SDK
 * types and transport objects stay private to the implementing adapter.
 */
export interface ChannelAdapter {
  readonly accountId: string;
  readonly channel: ChannelType;
  connect(
    input: ConnectInput,
  ): Promise<AdapterCommandAck<"connect", ConnectionResult>>;
  disconnect(
    input: DisconnectInput,
  ): Promise<AdapterCommandAck<"disconnect", DisconnectionResult>>;
  listGroups(
    input: ListGroupsInput,
  ): Promise<AdapterCommandAck<"listGroups", ListGroupsResult>>;
  subscribe(
    input: SubscribeInput,
    onEvent: AdapterEventHandler,
  ): Promise<AdapterCommandAck<"subscribe", SubscriptionResult>>;
  send(input: SendInput): Promise<AdapterCommandAck<"send", SendResult>>;
  health(
    input: HealthInput,
  ): Promise<AdapterCommandAck<"health", HealthResult>>;
}
