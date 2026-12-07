import {
  createStableEventId,
  createStableThreadId,
  type AdapterCommand,
  type AdapterCommandAck,
  type NormalizedChannelGroup,
  // @ts-expect-error Node source tests resolve the workspace TypeScript directly.
} from "../../../../packages/contracts/src/channels.ts";
import type { IsoUtcTimestamp } from "@bonbon/contracts/src/common.js";
import type { ChannelStatus } from "@bonbon/contracts/src/enums.js";
import type {
  MockGroupFixture,
  MockMessageFixture,
} from "../mock/mock-adapter.ts";
import type {
  AdapterCommandInput,
  AdapterEventHandler,
  ChannelAdapter,
  ConnectionResult,
  DisconnectionResult,
  HealthResult,
  ListGroupsResult,
  SendInput,
  SendResult,
  SubscribeInput,
  SubscriptionResult,
} from "../types.ts";

const CHANNEL = "ZALO_PERSONAL";

const ERRORS = {
  ACCOUNT_MISMATCH: "The account does not match this adapter.",
  FEATURE_DISABLED: "The experimental Zalo personal mock is disabled.",
  KILL_SWITCH_ACTIVE: "The Zalo personal mock has been stopped.",
  DISCONNECTED: "Connect the mock account first.",
  GROUP_NOT_AUTHORIZED: "The group is not authorized for this operation.",
  LISTENER_ALREADY_RUNNING:
    "Stop the existing listener before changing groups.",
  INVALID_MESSAGE:
    "The send requires a matching thread, text and idempotency key.",
  IDEMPOTENCY_CONFLICT: "The idempotency key belongs to another group.",
} as const;
type FailureCode = keyof typeof ERRORS;

interface MockOptions {
  accountId: string;
  groups: readonly MockGroupFixture[];
  experimentalEnabled?: boolean;
  sourceGroupIds?: readonly string[];
  destinationGroupIds?: readonly string[];
}

interface Listener {
  groups: ReadonlySet<string>;
  onEvent: AdapterEventHandler;
  result: SubscriptionResult;
}

function utcNow(): IsoUtcTimestamp {
  return new Date().toISOString() as IsoUtcTimestamp;
}

function success<C extends AdapterCommand, T>(
  command: C,
  input: AdapterCommandInput,
  data: T,
): AdapterCommandAck<C, T> {
  return {
    command,
    command_id: input.command_id,
    acknowledged_at: utcNow(),
    ok: true,
    data,
  };
}

function failure<C extends AdapterCommand>(
  command: C,
  input: AdapterCommandInput,
  code: FailureCode,
): AdapterCommandAck<C, never> {
  return {
    command,
    command_id: input.command_id,
    acknowledged_at: utcNow(),
    ok: false,
    error: { code, message: ERRORS[code], retry: { disposition: "NEVER" } },
  };
}

/** Offline Zalo personal spike. It consumes local fixtures and holds no credentials. */
export class ZaloPersonalMockAdapter implements ChannelAdapter {
  readonly accountId: string;
  readonly channel = CHANNEL;
  readonly #accountId: string;
  readonly #enabled: boolean;
  readonly #groups = new Map<string, NormalizedChannelGroup>();
  readonly #sources: ReadonlySet<string>;
  readonly #destinations: ReadonlySet<string>;
  readonly #sends = new Map<string, SendResult>();
  #connectedAt?: IsoUtcTimestamp;
  #listener?: Listener;
  #killed = false;
  #subscriptionSequence = 0;

  constructor(options: MockOptions) {
    this.accountId = options.accountId;
    this.#accountId = options.accountId;
    this.#enabled = options.experimentalEnabled === true;
    this.#sources = new Set(options.sourceGroupIds);
    this.#destinations = new Set(options.destinationGroupIds);
    for (const group of options.groups) {
      if (group.account_id !== this.#accountId || group.is_direct !== false)
        continue;
      if (
        !this.#sources.has(group.group_id) &&
        !this.#destinations.has(group.group_id)
      )
        continue;
      this.#groups.set(group.group_id, {
        group_id: group.group_id,
        name: group.name,
        is_direct: false,
        member_count: group.member_count,
        updated_at: group.updated_at,
      });
    }
  }

  #gate(accountId: string, requireConnection = false): FailureCode | undefined {
    if (accountId !== this.#accountId) return "ACCOUNT_MISMATCH";
    if (this.#killed) return "KILL_SWITCH_ACTIVE";
    if (!this.#enabled) return "FEATURE_DISABLED";
    if (requireConnection && !this.#connectedAt) return "DISCONNECTED";
  }

  #threadId(groupId: string): string {
    return createStableThreadId({
      channel: CHANNEL,
      account_id: this.#accountId,
      group_id: groupId,
    });
  }

  async connect(
    input: AdapterCommandInput,
  ): Promise<AdapterCommandAck<"connect", ConnectionResult>> {
    const blocked = this.#gate(input.account_id);
    if (blocked) return failure("connect", input, blocked);
    this.#connectedAt ??= utcNow();
    return success("connect", input, {
      status: "ONLINE",
      connected_at: this.#connectedAt,
    });
  }

  async disconnect(
    input: AdapterCommandInput,
  ): Promise<AdapterCommandAck<"disconnect", DisconnectionResult>> {
    if (input.account_id !== this.#accountId)
      return failure("disconnect", input, "ACCOUNT_MISMATCH");
    this.#listener = undefined;
    this.#connectedAt = undefined;
    return success("disconnect", input, {
      status: "DISCONNECTED",
      disconnected_at: utcNow(),
    });
  }

  async health(
    input: AdapterCommandInput,
  ): Promise<AdapterCommandAck<"health", HealthResult>> {
    if (input.account_id !== this.#accountId)
      return failure("health", input, "ACCOUNT_MISMATCH");
    const status: ChannelStatus = this.#connectedAt ? "ONLINE" : "DISCONNECTED";
    return success("health", input, { status, checked_at: utcNow() });
  }

  async listGroups(
    input: AdapterCommandInput,
  ): Promise<AdapterCommandAck<"listGroups", ListGroupsResult>> {
    const blocked = this.#gate(input.account_id, true);
    if (blocked) return failure("listGroups", input, blocked);
    return success("listGroups", input, {
      groups: Array.from(this.#groups.values(), (group) => ({ ...group })),
      listed_at: utcNow(),
    });
  }

  async subscribe(
    input: SubscribeInput,
    onEvent: AdapterEventHandler,
  ): Promise<AdapterCommandAck<"subscribe", SubscriptionResult>> {
    const blocked = this.#gate(input.account_id, true);
    if (blocked) return failure("subscribe", input, blocked);
    if (input.group_ids !== undefined && !Array.isArray(input.group_ids)) {
      return failure("subscribe", input, "GROUP_NOT_AUTHORIZED");
    }
    const groups = new Set(
      input.group_ids ??
        [...this.#groups.keys()].filter((id) => this.#sources.has(id)),
    );
    if (
      groups.size === 0 ||
      [...groups].some((id) => !this.#sources.has(id) || !this.#groups.has(id))
    ) {
      return failure("subscribe", input, "GROUP_NOT_AUTHORIZED");
    }
    const current = this.#listener;
    if (current) {
      if (
        current.groups.size !== groups.size ||
        [...groups].some((id) => !current.groups.has(id))
      ) {
        return failure("subscribe", input, "LISTENER_ALREADY_RUNNING");
      }
      return success("subscribe", input, { ...current.result });
    }
    const result = {
      subscription_id: `zalo-personal-mock:${encodeURIComponent(this.#accountId)}:${++this.#subscriptionSequence}`,
      subscribed_at: utcNow(),
    };
    this.#listener = { groups, onEvent, result };
    return success("subscribe", input, { ...result });
  }

  stopListening(input: AdapterCommandInput): boolean {
    if (input.account_id !== this.#accountId) return false;
    this.#listener = undefined;
    return true;
  }

  engageKillSwitch(): void {
    this.#killed = true;
    this.#listener = undefined;
    this.#connectedAt = undefined;
  }

  async emitFixtureMessage(message: MockMessageFixture): Promise<boolean> {
    const listener = this.#listener;
    if (
      this.#gate(message.account_id, true) ||
      !listener?.groups.has(message.group_id)
    )
      return false;
    const threadId = this.#threadId(message.group_id);
    const eventId = createStableEventId({
      channel: CHANNEL,
      account_id: this.#accountId,
      external_event_id: JSON.stringify([message.group_id, message.message_id]),
    });
    await listener.onEvent({
      schema_version: 1,
      event_id: eventId,
      thread_id: threadId,
      channel: CHANNEL,
      account_id: this.#accountId,
      occurred_at: message.sent_at,
      event_type: "MESSAGE_RECEIVED",
      payload: {
        message_id: message.message_id,
        thread_id: threadId,
        group_id: message.group_id,
        sender_id: message.sender_id,
        sender_name: message.sender_name,
        text: message.text,
        sent_at: message.sent_at,
        is_from_self: message.is_from_self,
      },
    });
    return true;
  }

  async send(input: SendInput): Promise<AdapterCommandAck<"send", SendResult>> {
    const blocked = this.#gate(input.account_id, true);
    if (blocked) return failure("send", input, blocked);
    if (
      !this.#groups.has(input.group_id) ||
      !this.#destinations.has(input.group_id)
    ) {
      return failure("send", input, "GROUP_NOT_AUTHORIZED");
    }
    if (
      input.thread_id !== this.#threadId(input.group_id) ||
      !input.text.trim() ||
      !input.idempotency_key.trim()
    ) {
      return failure("send", input, "INVALID_MESSAGE");
    }

    const previous = this.#sends.get(input.idempotency_key);
    if (previous) {
      if (previous.thread_id !== input.thread_id)
        return failure("send", input, "IDEMPOTENCY_CONFLICT");
      return success("send", input, { ...previous });
    }
    const result = {
      message_id: `zalo-personal-mock-message:${encodeURIComponent(this.#accountId)}:${this.#sends.size + 1}`,
      thread_id: input.thread_id,
      sent_at: utcNow(),
    };
    this.#sends.set(input.idempotency_key, result);
    return success("send", input, { ...result });
  }
}
