import { Api, GrammyError } from "grammy";
import type { Chat, Update } from "grammy/types";
import {
  createStableEventId,
  createStableThreadId,
  type AdapterCommand,
  type AdapterCommandAck,
  type ChannelAdapterEvent,
  type NormalizedChannelGroup,
  // @ts-expect-error Source tests use Node type stripping.
} from "../../../../packages/contracts/src/channels.ts";
import type { IsoUtcTimestamp } from "@bonbon/contracts/src/common.js";
import type {
  AdapterCommandInput,
  AdapterEventHandler,
  ChannelAdapter,
  HealthResult,
  SendInput,
  SubscribeInput,
} from "../types.js";

const CHANNEL = "TELEGRAM";
const POLL_SECONDS = 20;
const POLL_LIMIT = 25;
const POLL_FRESHNESS_MS = 45_000;
const CHECKPOINT_INTERVAL_MS = 60 * 60 * 1000;
// A received update can already be up to 24 hours old. Drop the old offset
// with time to spare before Telegram can start a new ID sequence after a week.
const OFFSET_MAX_AGE_MS = 5 * 24 * 60 * 60 * 1000;
const now = () => new Date().toISOString() as IsoUtcTimestamp;

export type TelegramApi = Pick<
  Api,
  "getMe" | "getWebhookInfo" | "getUpdates" | "getChatMember" | "sendMessage"
>;
export const createTelegramApi = (value: string): TelegramApi =>
  new Api(value, {
    timeoutSeconds: 30,
    baseFetchConfig: { redirect: "error" },
    sensitiveLogs: false,
  });

// grammY's Node declarations use the older AbortSignal shim. Its runtime listens
// only for the standard abort event, so Node's built-in signal works here.
type GrammySignal = NonNullable<Parameters<Api["getMe"]>[0]>;
function grammySignal(signal: AbortSignal): GrammySignal {
  return signal as unknown as GrammySignal;
}

function success<C extends AdapterCommand, D>(
  command: C,
  input: AdapterCommandInput,
  data: D,
): AdapterCommandAck<C, D> {
  return {
    command,
    command_id: input.command_id,
    acknowledged_at: now(),
    ok: true,
    data,
  };
}

function failure<C extends AdapterCommand>(
  command: C,
  input: AdapterCommandInput,
  code: string,
  retry: "NEVER" | "SAFE" | "UNKNOWN_OUTCOME" = "NEVER",
): AdapterCommandAck<C, never> {
  return {
    command,
    command_id: input.command_id,
    acknowledged_at: now(),
    ok: false,
    error: {
      code,
      message: "Telegram could not complete the operation.",
      retry: { disposition: retry },
    },
  };
}

function telegramGroup(
  chat: Chat,
  redact: (text: string) => string,
): NormalizedChannelGroup | undefined {
  if (chat.type !== "group" && chat.type !== "supergroup") return undefined;
  return {
    group_id: String(chat.id),
    name:
      Array.from(redact(chat.title).trim()).slice(0, 200).join("").trimEnd() ||
      String(chat.id),
    is_direct: false,
  };
}

function isRemoved(update: NonNullable<Update["my_chat_member"]>): boolean {
  const membership = update.new_chat_member;
  return (
    membership.status === "left" ||
    membership.status === "kicked" ||
    (membership.status === "restricted" && !membership.is_member)
  );
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

type CredentialClient = {
  api: TelegramApi;
  redact: (text: string) => string;
};

export type TelegramPollCheckpoint = {
  phase: "CHECK" | "RECORD";
  started_at_ms: number;
};

export class TelegramAdapter implements ChannelAdapter {
  readonly #groups = new Map<string, NormalizedChannelGroup>();
  #session?: CredentialClient & {
    controller: AbortController;
    connected: boolean;
  };
  #listener?: { controller: AbortController; done: Promise<void> };
  #offset?: { nextId: number; receivedAt: number };
  #caughtUpAt?: number;
  #pollFailed = false;
  #nextClient?: CredentialClient;

  readonly #accountId: string;
  readonly #botId: string;
  readonly #checkpoint: (checkpoint: TelegramPollCheckpoint) => Promise<void>;

  constructor(
    accountId: string,
    botId: string,
    checkpoint: (checkpoint: TelegramPollCheckpoint) => Promise<void>,
  ) {
    this.#accountId = accountId;
    this.#botId = botId;
    this.#checkpoint = checkpoint;
  }

  get accountId(): string {
    return this.#accountId;
  }

  get channel(): typeof CHANNEL {
    return CHANNEL;
  }

  stage(api: TelegramApi, credential: string): () => void {
    const encoded = encodeURIComponent(credential);
    const client = {
      api,
      redact: (text: string) =>
        text
          .replaceAll(credential, "[redacted]")
          .replaceAll(encoded, "[redacted]")
          .replaceAll(encoded.replace("%3A", "%3a"), "[redacted]"),
    };
    this.#nextClient = client;
    return () => {
      if (this.#nextClient === client) this.#nextClient = undefined;
    };
  }

  async connect(input: AdapterCommandInput) {
    if (input.account_id !== this.#accountId)
      return failure("connect", input, "INVALID_ACCOUNT_ID");
    if (this.#nextClient) {
      this.#session = {
        ...this.#nextClient,
        controller: new AbortController(),
        connected: false,
      };
      this.#nextClient = undefined;
    }
    const session = this.#session;
    if (!session) return failure("connect", input, "TELEGRAM_SETUP_REQUIRED");
    const deadline = grammySignal(
      AbortSignal.any([session.controller.signal, AbortSignal.timeout(4500)]),
    );
    try {
      const bot = await session.api.getMe(deadline);
      if (this.#session !== session)
        return failure("connect", input, "CANCELLED");
      if (String(bot.id) !== this.#botId || !bot.is_bot) {
        await this.#reset();
        return failure("connect", input, "TELEGRAM_IDENTITY_MISMATCH");
      }
      const webhook = await session.api.getWebhookInfo(deadline);
      if (this.#session !== session)
        return failure("connect", input, "CANCELLED");
      if (webhook.url) {
        await this.#reset();
        return failure("connect", input, "TELEGRAM_WEBHOOK_CONFIGURED");
      }
      session.connected = true;
      return success("connect", input, {
        status: "ONLINE" as const,
        connected_at: now(),
      });
    } catch (error) {
      if (
        error instanceof GrammyError &&
        (error.error_code === 401 || error.error_code === 404)
      ) {
        if (this.#session === session) await this.#reset();
        return failure("connect", input, "AUTH_EXPIRED");
      }
      return failure("connect", input, "TELEGRAM_UNAVAILABLE", "SAFE");
    }
  }

  async disconnect(input: AdapterCommandInput) {
    if (input.account_id !== this.#accountId)
      return failure("disconnect", input, "INVALID_ACCOUNT_ID");
    await this.#reset();
    return success("disconnect", input, {
      status: "DISCONNECTED" as const,
      disconnected_at: now(),
    });
  }

  async listGroups(input: AdapterCommandInput) {
    if (input.account_id !== this.#accountId || !this.#session?.connected)
      return failure("listGroups", input, "NOT_CONNECTED");
    return success("listGroups", input, {
      groups: Array.from(this.#groups.values()),
      listed_at: now(),
    });
  }

  async subscribe(input: SubscribeInput, onEvent: AdapterEventHandler) {
    const session = this.#session;
    if (input.account_id !== this.#accountId || !session?.connected)
      return failure("subscribe", input, "NOT_CONNECTED");
    if (!this.#listener) {
      const controller = new AbortController();
      this.#pollFailed = false;
      this.#listener = {
        controller,
        done: this.#poll(session, onEvent, controller.signal),
      };
    }
    return success("subscribe", input, {
      subscription_id: this.#accountId,
      subscribed_at: now(),
    });
  }

  async send(input: SendInput) {
    const session = this.#session;
    if (input.account_id !== this.#accountId || !session?.connected)
      return failure("send", input, "NOT_CONNECTED");
    if (!this.#pollIsCurrent())
      return failure("send", input, "TELEGRAM_POLL_NOT_READY");
    const expiry = input.consent_expires_at_ms;
    if (
      expiry !== null &&
      (expiry === undefined ||
        !Number.isSafeInteger(expiry) ||
        expiry <= Date.now())
    )
      return failure("send", input, "TELEGRAM_CONSENT_REQUIRED");
    const dispatchBefore = input.dispatch_before_ms;
    if (
      dispatchBefore === undefined ||
      !Number.isSafeInteger(dispatchBefore) ||
      dispatchBefore <= Date.now()
    )
      return failure("send", input, "TELEGRAM_POLL_NOT_READY");
    const chatId = Number(input.group_id);
    if (
      !/^-[1-9]\d{0,15}$/.test(input.group_id) ||
      !Number.isSafeInteger(chatId) ||
      input.text.length > 4096
    ) {
      return failure("send", input, "TELEGRAM_INVALID_MESSAGE");
    }
    try {
      const membership = await session.api.getChatMember(
        chatId,
        Number(this.#botId),
        grammySignal(
          AbortSignal.any([
            session.controller.signal,
            AbortSignal.timeout(4500),
          ]),
        ),
      );
      const allowed =
        membership.status === "creator" ||
        membership.status === "administrator" ||
        membership.status === "member" ||
        (membership.status === "restricted" &&
          membership.is_member &&
          membership.can_send_messages);
      if (String(membership.user.id) !== this.#botId || !allowed)
        return failure("send", input, "TELEGRAM_MEMBERSHIP_REQUIRED");
    } catch (error) {
      if (error instanceof GrammyError) {
        if (error.error_code === 429)
          return failure("send", input, "PROVIDER_429_NOT_SENT");
        if ([400, 403].includes(error.error_code))
          return failure("send", input, "TELEGRAM_MEMBERSHIP_REQUIRED");
      }
      return failure("send", input, "TELEGRAM_POLL_NOT_READY");
    }
    if (this.#session !== session || !this.#pollIsCurrent())
      return failure("send", input, "TELEGRAM_POLL_NOT_READY");
    const dispatchAt = Date.now();
    if (expiry !== null && expiry <= dispatchAt)
      return failure("send", input, "TELEGRAM_CONSENT_REQUIRED");
    if (dispatchBefore <= dispatchAt)
      return failure("send", input, "TELEGRAM_POLL_NOT_READY");
    try {
      const message = await session.api.sendMessage(
        chatId,
        input.text,
        {},
        grammySignal(session.controller.signal),
      );
      if (
        String(message.chat.id) !== input.group_id ||
        !Number.isSafeInteger(message.message_id) ||
        message.message_id <= 0
      ) {
        return failure(
          "send",
          input,
          "SEND_TIMEOUT_UNKNOWN",
          "UNKNOWN_OUTCOME",
        );
      }
      return success("send", input, {
        message_id: String(message.message_id),
        thread_id: input.thread_id,
        sent_at: now(),
      });
    } catch (error) {
      if (error instanceof GrammyError) {
        if (error.error_code === 429)
          return failure("send", input, "PROVIDER_429_NOT_SENT");
        if (error.error_code === 401)
          return failure("send", input, "AUTH_EXPIRED");
        if (error.error_code === 403)
          return failure("send", input, "ACCOUNT_RESTRICTED");
      }
      return failure("send", input, "SEND_TIMEOUT_UNKNOWN", "UNKNOWN_OUTCOME");
    }
  }

  async health(input: AdapterCommandInput) {
    if (input.account_id !== this.#accountId)
      return failure("health", input, "INVALID_ACCOUNT_ID");
    const status = !this.#session?.connected
      ? "DISCONNECTED"
      : this.#pollFailed
        ? "DEGRADED"
        : "ONLINE";
    return success<"health", HealthResult>("health", input, {
      status,
      checked_at: now(),
    });
  }

  #pollIsCurrent() {
    return (
      this.#listener !== undefined &&
      this.#caughtUpAt !== undefined &&
      this.#isFresh(this.#caughtUpAt)
    );
  }

  #isFresh(startedAt: number) {
    const age = Date.now() - startedAt;
    return age >= 0 && age < POLL_FRESHNESS_MS;
  }

  async #reset() {
    const listener = this.#listener;
    this.#session?.controller.abort();
    this.#session = undefined;
    this.#listener = undefined;
    this.#caughtUpAt = undefined;
    listener?.controller.abort();
    await listener?.done;
    this.#groups.clear();
    this.#offset = undefined;
    this.#pollFailed = false;
  }

  async #poll(
    { api, redact }: CredentialClient,
    onEvent: AdapterEventHandler,
    signal: AbortSignal,
  ) {
    let checkedAt: number | undefined;
    let recordedAt: number | undefined;
    const isRecent = (at: number | undefined, nowMs: number) =>
      at !== undefined && nowMs >= at && nowMs - at < CHECKPOINT_INTERVAL_MS;
    while (!signal.aborted) {
      try {
        const startedAt = Date.now();
        if (this.#offset) {
          const age = startedAt - this.#offset.receivedAt;
          if (age < 0 || age >= OFFSET_MAX_AGE_MS) this.#offset = undefined;
        }
        const updates = await api.getUpdates(
          {
            offset: this.#offset?.nextId,
            timeout: POLL_SECONDS,
            limit: POLL_LIMIT,
            allowed_updates: ["message", "my_chat_member"],
          },
          grammySignal(signal),
        );
        if (signal.aborted) return;
        if (!this.#isFresh(startedAt)) {
          this.#caughtUpAt = undefined;
          continue;
        }
        const checkpointDue = !isRecent(recordedAt, startedAt);
        if (checkpointDue && !isRecent(checkedAt, startedAt)) {
          this.#caughtUpAt = undefined;
          await this.#checkpoint({ phase: "CHECK", started_at_ms: startedAt });
          if (signal.aborted) return;
          checkedAt = startedAt;
        }
        // A successful empty poll already confirmed the prior batch. Later
        // requests can start at Telegram's earliest unconfirmed update again.
        if (updates.length === 0) this.#offset = undefined;
        else this.#caughtUpAt = undefined;
        const onFreshEvent: AdapterEventHandler = (event) => {
          if (signal.aborted || !this.#isFresh(startedAt))
            throw new Error("Telegram poll is no longer current.");
          return onEvent(event);
        };
        for (const update of updates) {
          if (signal.aborted) return;
          await this.#handleUpdate(update, onFreshEvent, redact);
          if (signal.aborted) return;
          this.#offset = {
            nextId: update.update_id + 1,
            receivedAt: startedAt,
          };
        }
        // A full page may have more pending membership changes behind it.
        if (updates.length < POLL_LIMIT) {
          if (checkpointDue) {
            await this.#checkpoint({
              phase: "RECORD",
              started_at_ms: startedAt,
            });
            if (signal.aborted) return;
            recordedAt = startedAt;
          }
          this.#caughtUpAt = startedAt;
          this.#pollFailed = false;
        }
      } catch (error) {
        if (signal.aborted) return;
        this.#caughtUpAt = undefined;
        checkedAt = undefined;
        this.#pollFailed = true;
        if (
          error instanceof GrammyError &&
          [401, 403, 404, 409].includes(error.error_code)
        )
          return;
        const seconds =
          error instanceof GrammyError
            ? error.parameters.retry_after
            : undefined;
        await pause(
          Math.max(1000, Math.min(3_600_000, (seconds ?? 1) * 1000)),
          signal,
        );
      }
    }
  }

  async #handleUpdate(
    update: Update,
    onEvent: AdapterEventHandler,
    redact: (text: string) => string,
  ) {
    const { my_chat_member: membership, message } = update;
    const chat = membership?.chat ?? message?.chat;
    const group = chat && telegramGroup(chat, redact);
    if (!group) return;
    const account = { channel: CHANNEL, account_id: this.#accountId } as const;
    const occurred_at = now();
    const thread = { ...account, group_id: group.group_id };
    const eventBase = {
      ...account,
      occurred_at,
      schema_version: 1 as const,
      thread_id: createStableThreadId(thread),
    };
    const eventId = (kind: string) =>
      createStableEventId({
        ...account,
        external_event_id: String(update.update_id) + "." + kind,
      });
    if (membership && isRemoved(membership)) {
      await onEvent({
        ...eventBase,
        event_id: eventId("left"),
        event_type: "GROUP_REMOVED",
        payload: { group_id: group.group_id },
      });
      this.#groups.delete(group.group_id);
      return;
    }
    if (membership || !this.#groups.has(group.group_id)) {
      await onEvent({
        ...eventBase,
        event_id: eventId("group"),
        event_type: "GROUP_UPSERTED",
        payload: group,
      });
      this.#groups.set(group.group_id, group);
    }
    if (
      !message?.text ||
      !message.from ||
      message.from.is_bot ||
      String(message.from.id) === this.#botId
    )
      return;
    const thread_id = createStableThreadId({
      ...thread,
      external_thread_id:
        message.message_thread_id === undefined
          ? undefined
          : group.group_id + "." + message.message_thread_id,
    });
    const event: ChannelAdapterEvent = {
      ...eventBase,
      event_id: eventId("message"),
      event_type: "MESSAGE_RECEIVED",
      thread_id,
      payload: {
        message_id: String(message.message_id),
        group_id: group.group_id,
        thread_id,
        sender_id: String(message.from.id),
        text: redact(message.text),
        sent_at: new Date(message.date * 1000).toISOString() as IsoUtcTimestamp,
        is_from_self: false,
      },
    };
    await onEvent(event);
  }
}
