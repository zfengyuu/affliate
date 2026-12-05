import type {
  AdapterCommandAck,
  AdapterCommandFailure,
  AdapterRetryPolicy,
  ChannelAdapterEvent,
  NormalizedChannelGroup,
  NormalizedChannelMessage,
} from '@bonbon/contracts/src/channels.js';
import type { IsoUtcTimestamp } from '@bonbon/contracts/src/common.js';
import type {
  AdapterEventHandler,
  ChannelAdapter,
  ConnectInput,
  ConnectionResult,
  DisconnectInput,
  DisconnectionResult,
  HealthInput,
  HealthResult,
  ListGroupsInput,
  ListGroupsResult,
  SendInput,
  SendResult,
  SubscribeInput,
  SubscriptionResult,
} from '../types.ts';

const MOCK_CHANNEL = 'MOCK' as const;

export interface MockGroupFixture extends NormalizedChannelGroup {
  account_id: string;
}

export interface MockMessageFixture {
  account_id: string;
  message_id: string;
  thread_key?: string;
  group_id: string;
  sender_id: string;
  sender_name?: string;
  text: string;
  sent_at: IsoUtcTimestamp;
  is_from_self: boolean;
}

export type MockSendFault = 'FAIL_BEFORE_ACCEPT' | 'AMBIGUOUS_AFTER_ACCEPT';

export interface MockOutboundMessage {
  account_id: string;
  message_id: string;
  idempotency_key: string;
  group_id: string;
  thread_id: string;
  text: string;
  sent_at: IsoUtcTimestamp;
}

export interface MockAdapterOptions {
  account_id: string;
  groups: readonly MockGroupFixture[];
  messages: readonly MockMessageFixture[];
  send_faults?: readonly MockSendFault[];
  /** Local async gate for deterministic send/disconnect race tests; performs no I/O. */
  before_send_ack?: (message: MockOutboundMessage) => Promise<void>;
}

interface MockSubscription {
  group_ids?: ReadonlySet<string>;
  on_event: AdapterEventHandler;
}

function nowUtc(): IsoUtcTimestamp {
  return new Date().toISOString() as IsoUtcTimestamp;
}

function stablePart(value: string): string {
  return encodeURIComponent(value);
}

function stableEventId(accountId: string, externalEventId: string): string {
  return `event:${stablePart(MOCK_CHANNEL)}:${stablePart(accountId)}:${stablePart(externalEventId)}`;
}

function stableThreadId(accountId: string, externalThreadId: string | undefined, groupId: string): string {
  return `thread:${stablePart(MOCK_CHANNEL)}:${stablePart(accountId)}:${stablePart(externalThreadId || groupId)}`;
}

function successAck<TCommand extends 'connect' | 'disconnect' | 'listGroups' | 'subscribe' | 'send' | 'health', TData>(
  command: TCommand,
  commandId: string,
  data: TData
): AdapterCommandAck<TCommand, TData> {
  return { command_id: commandId, command, acknowledged_at: nowUtc(), ok: true, data };
}

function failureAck<
  TCommand extends 'connect' | 'disconnect' | 'listGroups' | 'subscribe' | 'send' | 'health',
  TData,
>(
  command: TCommand,
  commandId: string,
  code: string,
  message: string,
  retry: AdapterRetryPolicy
): AdapterCommandAck<TCommand, TData> {
  const error: AdapterCommandFailure = {
    code,
    message,
    retry,
  };
  return { command_id: commandId, command, acknowledged_at: nowUtc(), ok: false, error };
}

function belongsToAccount(inputAccountId: string, expectedAccountId: string): boolean {
  return inputAccountId === expectedAccountId;
}

/**
 * Fully in-memory mock channel adapter. It consumes local fixtures and never
 * imports or calls HTTP, socket, browser, or provider SDK APIs.
 */
export class MockChannelAdapter implements ChannelAdapter {
  readonly #accountId: string;
  readonly #groups: readonly NormalizedChannelGroup[];
  readonly #messages: readonly MockMessageFixture[];
  readonly #sendFaults: MockSendFault[];
  readonly #beforeSendAck?: (message: MockOutboundMessage) => Promise<void>;
  readonly #subscriptions = new Map<string, MockSubscription>();
  readonly #sentByIdempotencyKey = new Map<string, MockOutboundMessage>();
  readonly #sentMessages: MockOutboundMessage[] = [];
  #connected = false;
  #subscriptionSequence = 0;
  #messageSequence = 0;

  constructor(options: MockAdapterOptions) {
    this.#accountId = options.account_id;
    this.#groups = options.groups
      .filter((group) => group.account_id === options.account_id)
      .map((group) => ({
        group_id: group.group_id,
        name: group.name,
        is_direct: group.is_direct,
        member_count: group.member_count,
        updated_at: group.updated_at,
      }));
    this.#messages = options.messages.filter((message) => message.account_id === options.account_id);
    this.#sendFaults = [...(options.send_faults ?? [])];
    this.#beforeSendAck = options.before_send_ack;
  }

  get sentMessages(): readonly MockOutboundMessage[] {
    return this.#sentMessages.map((message) => ({ ...message }));
  }

  get accountId(): string {
    return this.#accountId;
  }

  get channel(): typeof MOCK_CHANNEL {
    return MOCK_CHANNEL;
  }

  async connect(input: ConnectInput): Promise<AdapterCommandAck<'connect', ConnectionResult>> {
    if (!belongsToAccount(input.account_id, this.#accountId)) {
      return failureAck('connect', input.command_id, 'ACCOUNT_MISMATCH', 'Account does not match this mock adapter.', { disposition: 'NEVER' });
    }
    this.#connected = true;
    return successAck('connect', input.command_id, { status: 'ONLINE', connected_at: nowUtc() });
  }

  async disconnect(input: DisconnectInput): Promise<AdapterCommandAck<'disconnect', DisconnectionResult>> {
    if (!belongsToAccount(input.account_id, this.#accountId)) {
      return failureAck('disconnect', input.command_id, 'ACCOUNT_MISMATCH', 'Account does not match this mock adapter.', { disposition: 'NEVER' });
    }
    this.#connected = false;
    this.#subscriptions.clear();
    return successAck('disconnect', input.command_id, { status: 'DISCONNECTED', disconnected_at: nowUtc() });
  }

  async listGroups(input: ListGroupsInput): Promise<AdapterCommandAck<'listGroups', ListGroupsResult>> {
    if (!belongsToAccount(input.account_id, this.#accountId)) {
      return failureAck('listGroups', input.command_id, 'ACCOUNT_MISMATCH', 'Account does not match this mock adapter.', { disposition: 'NEVER' });
    }
    if (!this.#connected) {
      return failureAck('listGroups', input.command_id, 'DISCONNECTED', 'Connect the mock account before listing groups.', { disposition: 'SAFE' });
    }
    return successAck('listGroups', input.command_id, {
      groups: this.#groups.map((group) => ({ ...group })),
      listed_at: nowUtc(),
    });
  }

  async subscribe(
    input: SubscribeInput,
    onEvent: AdapterEventHandler
  ): Promise<AdapterCommandAck<'subscribe', SubscriptionResult>> {
    if (!belongsToAccount(input.account_id, this.#accountId)) {
      return failureAck('subscribe', input.command_id, 'ACCOUNT_MISMATCH', 'Account does not match this mock adapter.', { disposition: 'NEVER' });
    }
    if (!this.#connected) {
      return failureAck('subscribe', input.command_id, 'DISCONNECTED', 'Connect the mock account before subscribing.', { disposition: 'SAFE' });
    }
    const subscriptionId = `mock-subscription-${this.#accountId}-${++this.#subscriptionSequence}`;
    this.#subscriptions.set(subscriptionId, {
      group_ids: input.group_ids ? new Set(input.group_ids) : undefined,
      on_event: onEvent,
    });
    return successAck('subscribe', input.command_id, {
      subscription_id: subscriptionId,
      subscribed_at: nowUtc(),
    });
  }

  async send(input: SendInput): Promise<AdapterCommandAck<'send', SendResult>> {
    if (!belongsToAccount(input.account_id, this.#accountId)) {
      return failureAck('send', input.command_id, 'ACCOUNT_MISMATCH', 'Account does not match this mock adapter.', { disposition: 'NEVER' });
    }
    if (!this.#connected) {
      return failureAck('send', input.command_id, 'DISCONNECTED', 'Connect the mock account before sending.', { disposition: 'NEVER' });
    }
    if (!this.#groups.some((group) => group.group_id === input.group_id)) {
      return failureAck('send', input.command_id, 'GROUP_NOT_FOUND', 'The mock group is not available to this account.', { disposition: 'NEVER' });
    }

    const previous = this.#sentByIdempotencyKey.get(input.idempotency_key);
    if (previous) {
      return successAck('send', input.command_id, {
        message_id: previous.message_id,
        thread_id: previous.thread_id,
        sent_at: previous.sent_at,
      });
    }

    const fault = this.#sendFaults.shift();
    if (fault === 'FAIL_BEFORE_ACCEPT') {
      return failureAck('send', input.command_id, 'MOCK_SEND_REJECTED', 'Injected failure before accepting the mock message.', { disposition: 'SAFE' });
    }

    const message: MockOutboundMessage = {
      account_id: this.#accountId,
      message_id: `mock-message-${this.#accountId}-${++this.#messageSequence}`,
      idempotency_key: input.idempotency_key,
      group_id: input.group_id,
      thread_id: input.thread_id,
      text: input.text,
      sent_at: nowUtc(),
    };
    this.#sentMessages.push(message);
    this.#sentByIdempotencyKey.set(input.idempotency_key, message);

    if (fault === 'AMBIGUOUS_AFTER_ACCEPT') {
      return failureAck('send', input.command_id, 'SEND_TIMEOUT_UNKNOWN', 'Injected lost acknowledgement after accepting the mock message.', { disposition: 'UNKNOWN_OUTCOME' });
    }

    await this.#beforeSendAck?.({ ...message });
    if (!this.#connected) {
      return failureAck('send', input.command_id, 'SEND_TIMEOUT_UNKNOWN', 'Connection ended while the mock acknowledgement was in flight.', { disposition: 'UNKNOWN_OUTCOME' });
    }
    return successAck('send', input.command_id, {
      message_id: message.message_id,
      thread_id: message.thread_id,
      sent_at: message.sent_at,
    });
  }

  async health(input: HealthInput): Promise<AdapterCommandAck<'health', HealthResult>> {
    if (!belongsToAccount(input.account_id, this.#accountId)) {
      return failureAck('health', input.command_id, 'ACCOUNT_MISMATCH', 'Account does not match this mock adapter.', { disposition: 'NEVER' });
    }
    return successAck('health', input.command_id, {
      status: this.#connected ? 'ONLINE' : 'DISCONNECTED',
      checked_at: nowUtc(),
    });
  }

  /** Emit every local message fixture for this account to currently subscribed handlers. */
  async emitFixtureMessages(duplicateDeliveryCount = 1): Promise<number> {
    let delivered = 0;
    for (const fixture of this.#messages) {
      delivered += await this.emitMessage(fixture, duplicateDeliveryCount);
    }
    return delivered;
  }

  /** Emit the same source event one or more times to simulate at-least-once delivery. */
  async emitMessage(
    message: MockMessageFixture,
    deliveryCount = 1
  ): Promise<number> {
    if (!this.#connected || message.account_id !== this.#accountId) return 0;
    if (!Number.isInteger(deliveryCount) || deliveryCount < 1 || deliveryCount > 20) {
      throw new RangeError('deliveryCount must be an integer from 1 to 20');
    }
    const threadId = stableThreadId(this.#accountId, message.thread_key, message.group_id);
    const payload: NormalizedChannelMessage = {
      message_id: message.message_id,
      thread_id: threadId,
      group_id: message.group_id,
      sender_id: message.sender_id,
      sender_name: message.sender_name,
      text: message.text,
      sent_at: message.sent_at,
      is_from_self: message.is_from_self,
    };
    const event: ChannelAdapterEvent = {
      schema_version: 1,
      event_id: stableEventId(this.#accountId, message.message_id),
      thread_id: threadId,
      channel: MOCK_CHANNEL,
      account_id: this.#accountId,
      occurred_at: message.sent_at,
      event_type: 'MESSAGE_RECEIVED',
      payload,
    };
    let delivered = 0;
    for (let copy = 0; copy < deliveryCount; copy += 1) {
      for (const subscription of this.#subscriptions.values()) {
        if (subscription.group_ids && !subscription.group_ids.has(message.group_id)) continue;
        await subscription.on_event(event);
        delivered += 1;
      }
    }
    return delivered;
  }
}
