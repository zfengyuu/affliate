/// <reference types="node" />
import { randomUUID } from "node:crypto";
import { Socket } from "node:net";
import type { ConnectionSnapshot } from "../../lifecycle/manager.js";
import type { ChannelAdapterEvent } from "@bonbon/contracts/src/channels.js";
import {
  DEFAULT_MAX_PENDING,
  RpcFailure,
  type RpcRequest,
} from "../../transport/protocol.js";
import type { TelegramPollCheckpoint } from "./telegram-adapter.js";
// @ts-expect-error Source tests use Node type stripping.
import { createTelegramApi, TelegramAdapter } from "./telegram-adapter.ts";

export const TELEGRAM_CREDENTIAL_FD = 42;
const MAX_FRAME_BYTES = 512;
const MAX_ACCOUNTS = 16;
const MAX_PENDING_CREDENTIALS = 16;
const TIMEOUT_MS = 2000;

interface Envelope {
  requestId: string;
  accountId: string;
  botId: string;
  bytes: Buffer;
}

function pipeError(): Error {
  return new RpcFailure("TELEGRAM_SETUP_REQUIRED");
}

type CredentialRejection =
  "TELEGRAM_CREDENTIAL_BACKPRESSURE" | "TELEGRAM_CREDENTIAL_EXPIRED";

export class TelegramCredentials {
  readonly #frames = new Map<
    string,
    { envelope: Envelope; timer: ReturnType<typeof setTimeout> }
  >();
  readonly #waiting = new Map<string, (envelope?: Envelope) => void>();
  readonly #rejected = new Map<string, CredentialRejection>();
  #buffer = Buffer.alloc(MAX_FRAME_BYTES);
  #length = 0;
  #closed = false;

  readonly #input: Socket;

  constructor(input: Socket) {
    this.#input = input;
    input.on("data", (chunk: Buffer) => {
      try {
        this.#consume(chunk);
      } catch {
        this.close();
      } finally {
        chunk.fill(0);
      }
    });
    input.once("end", () => this.close());
    input.once("error", () => this.close());
    input.once("close", () => this.close());
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#buffer.fill(0);
    this.#input.destroy();
    for (const { envelope, timer } of this.#frames.values()) {
      envelope.bytes.fill(0);
      clearTimeout(timer);
    }
    this.#frames.clear();
    this.#rejected.clear();
    for (const deliver of this.#waiting.values()) deliver();
    this.#waiting.clear();
  }

  take(requestId: string): Promise<Envelope> {
    if (this.#closed) return Promise.reject(pipeError());
    const rejection = this.#rejected.get(requestId);
    if (rejection) return Promise.reject(new RpcFailure(rejection, true));
    const existing = this.#frames.get(requestId);
    if (existing) {
      clearTimeout(existing.timer);
      this.#frames.delete(requestId);
      return Promise.resolve(existing.envelope);
    }
    if (this.#waiting.has(requestId)) return Promise.reject(pipeError());
    if (this.#waiting.size >= MAX_PENDING_CREDENTIALS) {
      const code = "TELEGRAM_CREDENTIAL_BACKPRESSURE";
      this.#rememberRejection(requestId, code);
      return Promise.reject(new RpcFailure(code, true));
    }
    return new Promise((resolve, reject) => {
      const finish = (envelope?: Envelope, error?: RpcFailure) => {
        clearTimeout(timer);
        this.#waiting.delete(requestId);
        if (envelope) resolve(envelope);
        else reject(error ?? pipeError());
      };
      const timer = setTimeout(() => {
        const code = "TELEGRAM_CREDENTIAL_EXPIRED";
        this.#rememberRejection(requestId, code);
        finish(undefined, new RpcFailure(code, true));
      }, TIMEOUT_MS);
      this.#waiting.set(requestId, finish);
    });
  }

  #rememberRejection(requestId: string, code: CredentialRejection) {
    this.#rejected.set(requestId, code);
    if (this.#rejected.size > DEFAULT_MAX_PENDING) {
      const oldest = this.#rejected.keys().next();
      if (!oldest.done) this.#rejected.delete(oldest.value);
    }
  }

  #consume(chunk: Buffer) {
    for (const byte of chunk) {
      if (this.#length === this.#buffer.length) throw pipeError();
      this.#buffer[this.#length++] = byte;
      if (this.#length < 8) continue;
      const lengths = [0, 2, 4, 6].map((offset) =>
        this.#buffer.readUInt16BE(offset),
      );
      const frameLength = 8 + lengths.reduce((sum, length) => sum + length, 0);
      if (
        lengths.some((length) => length === 0) ||
        frameLength > MAX_FRAME_BYTES
      )
        throw pipeError();
      if (this.#length < frameLength) continue;
      const [requestLength, accountLength, botLength] = lengths;
      const botStart = 8 + requestLength + accountLength;
      const valueStart = botStart + botLength;
      const requestId = this.#buffer.toString("ascii", 8, 8 + requestLength);
      const accountId = this.#buffer.toString(
        "ascii",
        8 + requestLength,
        botStart,
      );
      const botId = this.#buffer.toString("ascii", botStart, valueStart);
      if (
        !/^req_[a-f0-9-]{36}$/.test(requestId) ||
        !/^[\w.:-]{1,128}$/.test(accountId) ||
        !/^[1-9]\d{0,15}$/.test(botId)
      ) {
        throw pipeError();
      }
      if (this.#frames.has(requestId)) throw pipeError();

      const deliver = this.#waiting.get(requestId);
      const overloaded =
        !deliver && this.#frames.size >= MAX_PENDING_CREDENTIALS;
      const rejected = this.#rejected.has(requestId);
      if (overloaded && !rejected) {
        this.#rememberRejection(requestId, "TELEGRAM_CREDENTIAL_BACKPRESSURE");
      }
      // The streams can arrive in either order. Retain only the request ID and
      // rejection code, and wipe the bytes without closing the shared pipe.
      const bytes =
        overloaded || rejected
          ? undefined
          : Buffer.from(this.#buffer.subarray(valueStart, frameLength));
      this.#buffer.fill(0);
      this.#length = 0;
      if (!bytes) continue;
      if (deliver) {
        deliver({ requestId, accountId, botId, bytes });
        continue;
      }
      const timer = setTimeout(() => {
        this.#frames.delete(requestId);
        bytes.fill(0);
        this.#rememberRejection(requestId, "TELEGRAM_CREDENTIAL_EXPIRED");
      }, TIMEOUT_MS);
      this.#frames.set(requestId, {
        envelope: { requestId, accountId, botId, bytes },
        timer,
      });
    }
  }
}

type PendingEvent = {
  accountId: string;
  finish: (acknowledged: boolean) => void;
};

type TelegramPollEvent = Pick<
  ChannelAdapterEvent,
  "event_id" | "occurred_at" | "account_id"
> & {
  channel: "TELEGRAM";
  event_type: "TELEGRAM_POLL_CHECKPOINT";
  payload: TelegramPollCheckpoint;
};

export function createTelegramTransport(
  write: (event: ChannelAdapterEvent | TelegramPollEvent) => Promise<void>,
  socket?: Socket,
  makeApi = createTelegramApi,
) {
  const credentials = socket ? new TelegramCredentials(socket) : undefined;
  const adapters = new Map<string, TelegramAdapter>();
  const events = new Map<string, PendingEvent>();

  function cancelEvents(accountId?: string) {
    for (const event of events.values()) {
      if (accountId === undefined || accountId === event.accountId)
        event.finish(false);
    }
  }

  async function publish(event: ChannelAdapterEvent | TelegramPollEvent) {
    if (event.channel !== "TELEGRAM") return;
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (acknowledged: boolean) => {
        if (settled) return;
        settled = true;
        events.delete(event.event_id);
        clearTimeout(timer);
        if (acknowledged) resolve();
        else reject(new Error("Telegram update was not acknowledged."));
      };
      const timer = setTimeout(() => finish(false), 15_000);
      events.set(event.event_id, { accountId: event.account_id, finish });
      void write(event).catch(() => finish(false));
    });
  }

  return {
    resolve(accountId: string, channel: string | undefined) {
      if (channel === "TELEGRAM") return adapters.get(accountId);
      return undefined;
    },
    async dispatch(
      request: RpcRequest,
      next: (request: RpcRequest) => Promise<unknown>,
    ) {
      if (request.channel !== "TELEGRAM" || !request.accountId)
        return next(request);
      const accountId = request.accountId;
      if (request.op === "ACK_TELEGRAM_EVENT") {
        const key = request.payload.event_id;
        const event = typeof key === "string" ? events.get(key) : undefined;
        if (!event || event.accountId !== accountId)
          return { acknowledged: false };
        event.finish(true);
        return { acknowledged: true };
      }
      if (request.op === "DISCONNECT") cancelEvents(accountId);
      if (request.op === "SEND_MESSAGE" && !adapters.has(accountId))
        throw new RpcFailure("NOT_CONNECTED");
      if (
        request.op === "LIST_GROUPS" ||
        request.op === "SEND_MESSAGE" ||
        request.op === "HEALTH"
      ) {
        const result = (await next(request)) as Awaited<
          ReturnType<TelegramAdapter["listGroups" | "send" | "health"]>
        >;
        if (result.ok) return result.data;
        throw new RpcFailure(
          result.error.code,
          result.error.retry.disposition === "SAFE",
        );
      }
      if (request.op === "GET_CONNECTION_STATE") {
        const snapshot = (await next(request)) as ConnectionSnapshot;
        const health = await adapters
          .get(accountId)
          ?.health({ account_id: accountId, command_id: request.id });
        if (
          snapshot.listening &&
          health?.ok &&
          health.data.status === "DEGRADED"
        ) {
          return {
            ...snapshot,
            state: "DEGRADED",
            listening: false,
            lastError: {
              code: "TELEGRAM_POLL_UNAVAILABLE",
              message: "Telegram polling is unavailable.",
              action: "Check the bot and reconnect.",
              attempt: snapshot.attempt,
              retryable: true,
            },
          };
        }
        return snapshot;
      }
      if (request.op !== "CONNECT" && request.op !== "RECONNECT")
        return next(request);
      if (!credentials) throw pipeError();
      const envelope = await credentials.take(request.id);
      try {
        if (
          envelope.accountId !== accountId ||
          accountId !== `telegram:${envelope.botId}`
        ) {
          throw pipeError();
        }
        const value = envelope.bytes.toString("ascii");
        if (
          !/^[1-9]\d{0,15}:[A-Za-z0-9_-]{30,128}$/.test(value) ||
          !value.startsWith(envelope.botId + ":")
        ) {
          throw pipeError();
        }
        let adapter = adapters.get(accountId);
        if (!adapter) {
          if (adapters.size >= MAX_ACCOUNTS) throw pipeError();
          adapter = new TelegramAdapter(accountId, envelope.botId, (payload) =>
            publish({
              event_id: `telegram-poll:${randomUUID()}`,
              occurred_at:
                new Date().toISOString() as TelegramPollEvent["occurred_at"],
              account_id: accountId,
              channel: "TELEGRAM",
              event_type: "TELEGRAM_POLL_CHECKPOINT",
              payload,
            }),
          );
          adapters.set(accountId, adapter);
        }
        if (request.op === "RECONNECT") cancelEvents(accountId);
        const dispose = adapter.stage(makeApi(value), value);
        envelope.bytes.fill(0);
        try {
          const snapshot = await next(request);
          if (
            typeof snapshot === "object" &&
            snapshot !== null &&
            "connected" in snapshot &&
            !snapshot.connected
          ) {
            await adapter.disconnect({
              account_id: accountId,
              command_id: request.id,
            });
          }
          return snapshot;
        } finally {
          dispose();
        }
      } finally {
        envelope.bytes.fill(0);
      }
    },
    onEvent: publish,
    async close() {
      credentials?.close();
      cancelEvents();
      await Promise.allSettled(
        Array.from(adapters, ([account_id, adapter]) =>
          adapter.disconnect({ command_id: "shutdown", account_id }),
        ),
      );
    },
  };
}

export function openTelegramCredentialPipe(): Socket | undefined {
  try {
    return new Socket({
      fd: TELEGRAM_CREDENTIAL_FD,
      readable: true,
      writable: false,
    });
  } catch {
    return undefined;
  }
}
