import {
  LoginQRCallbackEventType,
  ThreadType,
  Zalo,
  type API,
  type LoginQRCallbackEvent,
  type Message,
} from "zca-js";
import {
  createStableEventId,
  createStableThreadId,
  type AdapterCommand,
  type AdapterCommandAck,
  type ChannelAdapterEvent,
  type NormalizedChannelGroup,
  // @ts-expect-error Node source tests resolve workspace TypeScript directly.
} from "../../../../packages/contracts/src/channels.ts";
import type { IsoUtcTimestamp } from "@bonbon/contracts/src/common.js";
import type { ChannelStatus } from "@bonbon/contracts/src/enums.js";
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
  ZaloSourceGrant,
} from "../types.ts";
import {
  LifecycleFailure,
  type ConnectAttempt,
  type LifecycleDriver,
  // @ts-expect-error Node source tests resolve the TypeScript lifecycle module directly.
} from "../../lifecycle/manager.ts";

const CHANNEL = "ZALO_PERSONAL" as const;
const QR_LIFETIME_MS = 100_000;
const MAX_GROUP_ID_CHARS = 512;
const MAX_IDEMPOTENCY_KEY_CHARS = 128;
const MAX_DISPATCH_WINDOW_MS = 1_000;
const MAX_INBOUND_TEXT_BYTES = 32 * 1024;

const ERROR_MESSAGES = {
  ACCOUNT_MISMATCH: "The account does not match this adapter.",
  FEATURE_DISABLED: "The experimental Zalo personal connector is disabled.",
  KILL_SWITCH_ACTIVE: "The Zalo personal connector has been stopped.",
  DISCONNECTED: "Connect the Zalo account first.",
  QR_NOT_READY: "A temporary pairing code is not ready.",
  GROUP_NOT_FOUND: "The destination group was not found for this account.",
  NOT_CONNECTED: "The Zalo account is not connected.",
  LISTENER_ALREADY_RUNNING: "Stop the current listener before replacing it.",
  INVALID_MESSAGE: "The outbound message is invalid.",
  ZALO_SEND_NOT_AUTHORIZED:
    "The Zalo dispatch authorization is missing, expired, or belongs to another identity.",
  SEND_OUTCOME_UNKNOWN:
    "The provider outcome is unknown; do not retry automatically.",
} as const;
type ErrorCode = keyof typeof ERROR_MESSAGES;

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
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
  code: ErrorCode,
  disposition: "NEVER" | "UNKNOWN_OUTCOME" = "NEVER",
): AdapterCommandAck<C, never> {
  return {
    command,
    command_id: input.command_id,
    acknowledged_at: utcNow(),
    ok: false,
    error: {
      code,
      message: ERROR_MESSAGES[code],
      retry: { disposition },
    },
  };
}

type PendingLogin = {
  qrReady: Deferred<void>;
  approval: Deferred<void>;
  qrImage?: string;
  expiresAt: number;
  timer?: ReturnType<typeof setTimeout>;
  abortQr?: () => unknown;
  removeAbortListener?: () => void;
  cancelled: boolean;
};

type SentRecord =
  | { groupId: string; state: "sent"; result: SendResult }
  | { groupId: string; state: "unknown" };

export interface ZaloPersonalAdapterOptions {
  accountId: string;
  enabled: boolean;
  killSwitchEngaged?: boolean;
  /** Test seam. Production callers use the real zca-js client created here. */
  createClient?: () => Pick<Zalo, "loginQR">;
}

/**
 * Live zca-js adapter. Constructing it is offline; network access starts only after an
 * explicit CONNECT and only when the opt-in feature flag is enabled.
 * Session cookies remain in the sidecar process memory and are never persisted or logged.
 */
export class ZaloPersonalAdapter implements ChannelAdapter {
  readonly channel = CHANNEL;
  readonly #accountId: string;
  readonly #enabled: boolean;
  readonly #createClient: () => Pick<Zalo, "loginQR">;
  readonly #sentByKey = new Map<string, SentRecord>();
  #api?: API;
  #expectedUserId?: string;
  #pending?: PendingLogin;
  #eventHandler?: AdapterEventHandler;
  #messageHandler?: (message: Message) => void;
  #listening = false;
  #killed = false;
  #subscriptionSequence = 0;
  #sourceGrants = new Map<string, number>();

  constructor(options: ZaloPersonalAdapterOptions) {
    this.#accountId = options.accountId;
    this.#enabled = options.enabled;
    this.#killed = options.killSwitchEngaged === true;
    this.#createClient =
      options.createClient ?? (() => new Zalo({ logging: false }));
  }

  get accountId(): string {
    return this.#accountId;
  }

  #gate(accountId: string, requireConnection = false): ErrorCode | undefined {
    if (accountId !== this.#accountId) return "ACCOUNT_MISMATCH";
    if (this.#killed) return "KILL_SWITCH_ACTIVE";
    if (!this.#enabled) return "FEATURE_DISABLED";
    if (requireConnection && !this.#api) return "DISCONNECTED";
  }

  #threadId(groupId: string): string {
    return createStableThreadId({
      channel: CHANNEL,
      account_id: this.#accountId,
      group_id: groupId,
    });
  }

  setExpectedUserId(userId: string): void {
    if (!/^[0-9]{1,64}$/.test(userId))
      throw new Error("ZALO_IDENTITY_REQUIRED");
    if (this.#expectedUserId && userId !== this.#expectedUserId)
      throw new Error("ZALO_IDENTITY_MISMATCH");
    this.#expectedUserId = userId;
  }

  /** Starts QR login once and returns immediately; the lifecycle manager owns the wait. */
  async beginLogin(signal: AbortSignal): Promise<ConnectAttempt> {
    const blocked = this.#gate(this.#accountId);
    if (blocked) throw this.#loginFailure(blocked);
    if (!this.#expectedUserId)
      throw this.#loginFailure("ZALO_IDENTITY_REQUIRED");
    if (signal.aborted) throw this.#loginFailure("CANCELLED");
    if (this.#api) return { kind: "CONNECTED" };

    const pending =
      this.#pending ?? this.#startQrLogin(this.#expectedUserId, signal);
    return {
      kind: "QR_WAIT",
      expiresAt: new Date(pending.expiresAt).toISOString(),
      waitForApproval: async (waitSignal) => {
        const abort = () => this.#invalidateLogin(pending, "CANCELLED");
        if (waitSignal.aborted || signal.aborted) abort();
        waitSignal.addEventListener("abort", abort, { once: true });
        try {
          await pending.approval.promise;
        } finally {
          waitSignal.removeEventListener("abort", abort);
        }
      },
    };
  }

  #loginFailure(code: string): LifecycleFailure {
    return new LifecycleFailure(
      code,
      "The Zalo personal login did not complete.",
      "Review the test account settings before requesting a fresh pairing code.",
    );
  }

  #invalidateLogin(pending: PendingLogin, code: string): void {
    if (pending.cancelled || this.#pending !== pending) return;
    pending.cancelled = true;
    this.#pending = undefined;
    clearTimeout(pending.timer);
    pending.removeAbortListener?.();
    pending.qrImage = undefined;
    const abortQr = pending.abortQr;
    pending.abortQr = undefined;
    const failure = this.#loginFailure(code);
    pending.qrReady.reject(failure);
    pending.approval.reject(failure);
    try {
      abortQr?.();
    } catch {
      // The attempt was already invalidated. Never surface provider details.
    }
  }

  #startQrLogin(expectedUserId: string, signal: AbortSignal): PendingLogin {
    const pending: PendingLogin = {
      qrReady: deferred<void>(),
      approval: deferred<void>(),
      expiresAt: Date.now() + QR_LIFETIME_MS,
      cancelled: false,
    };
    this.#pending = pending;
    const abort = () => this.#invalidateLogin(pending, "CANCELLED");
    signal.addEventListener("abort", abort, { once: true });
    pending.removeAbortListener = () =>
      signal.removeEventListener("abort", abort);
    void pending.qrReady.promise.catch(() => undefined);
    void pending.approval.promise.catch(() => undefined);
    pending.timer = setTimeout(
      () => this.#invalidateLogin(pending, "QR_EXPIRED"),
      QR_LIFETIME_MS,
    );
    // Node returns a timer object although the shared TypeScript config uses DOM timer types.
    const timer = pending.timer as unknown as { unref?: () => void };
    timer.unref?.();

    void Promise.resolve()
      .then(() => {
        if (pending.cancelled) return;
        return this.#createClient().loginQR(
          {},
          (event: LoginQRCallbackEvent) => {
            if (pending.cancelled) {
              if (event.type === LoginQRCallbackEventType.QRCodeGenerated) {
                try {
                  event.actions.abort();
                } catch {
                  // A stale provider callback cannot restore the local attempt.
                }
              }
              return;
            }
            switch (event.type) {
              case LoginQRCallbackEventType.QRCodeGenerated: {
                pending.abortQr = event.actions.abort;
                if (Date.now() >= pending.expiresAt) {
                  this.#invalidateLogin(pending, "QR_EXPIRED");
                  return;
                }
                const image = event.data.image;
                if (typeof image !== "string" || image.length === 0) {
                  this.#invalidateLogin(pending, "QR_IMAGE_UNAVAILABLE");
                  return;
                }
                pending.qrImage = image.startsWith("data:image/")
                  ? image
                  : `data:image/png;base64,${image}`;
                pending.qrReady.resolve();
                break;
              }
              case LoginQRCallbackEventType.QRCodeExpired:
                pending.abortQr = event.actions.abort;
                this.#invalidateLogin(pending, "QR_EXPIRED");
                break;
              case LoginQRCallbackEventType.QRCodeDeclined:
                pending.abortQr = event.actions.abort;
                this.#invalidateLogin(pending, "QR_DECLINED");
                break;
            }
          },
        );
      })
      .then((api) => {
        if (!api) return;
        const discard = (code: string) => {
          this.#invalidateLogin(pending, code);
          api.listener.stop();
        };
        if (this.#pending !== pending || this.#killed) {
          discard("CANCELLED");
          return;
        }
        if (Date.now() >= pending.expiresAt) {
          discard("QR_EXPIRED");
          return;
        }
        let observedUserId: unknown;
        try {
          observedUserId = api.getOwnId();
        } catch {
          discard("ZALO_IDENTITY_MISMATCH");
          return;
        }
        if (observedUserId !== expectedUserId) {
          discard("ZALO_IDENTITY_MISMATCH");
          return;
        }
        clearTimeout(pending.timer);
        pending.removeAbortListener?.();
        pending.qrImage = undefined;
        pending.abortQr = undefined;
        this.#pending = undefined;
        this.#api = api;
        pending.qrReady.reject(this.#loginFailure("QR_NOT_READY"));
        pending.approval.resolve();
      })
      .catch(() => this.#invalidateLogin(pending, "CONNECTOR_ERROR"));
    return pending;
  }

  async getEphemeralQr(input: AdapterCommandInput): Promise<{
    qr_image: string;
    expires_in_seconds: number;
  }> {
    if (input.account_id !== this.#accountId)
      throw new Error("ACCOUNT_MISMATCH");
    if (this.#killed) throw new Error("KILL_SWITCH_ACTIVE");
    if (!this.#enabled) throw new Error("FEATURE_DISABLED");
    const pending = this.#pending;
    if (!pending) throw new Error("QR_NOT_READY");
    if (!pending.qrImage) await pending.qrReady.promise;
    const remaining = pending.expiresAt - Date.now();
    if (remaining <= 0) {
      this.#invalidateLogin(pending, "QR_EXPIRED");
      throw new Error("QR_EXPIRED");
    }
    const image = pending.qrImage;
    if (this.#pending !== pending || !image) throw new Error("QR_NOT_READY");
    const expiresInSeconds = Math.ceil(remaining / 1000);
    return { qr_image: image, expires_in_seconds: expiresInSeconds };
  }

  async connect(
    input: AdapterCommandInput,
  ): Promise<AdapterCommandAck<"connect", ConnectionResult>> {
    const blocked = this.#gate(input.account_id);
    if (blocked) return failure("connect", input, blocked);
    if (!this.#api) return failure("connect", input, "NOT_CONNECTED");
    return success("connect", input, {
      status: "ONLINE",
      connected_at: utcNow(),
    });
  }

  async disconnect(
    input: AdapterCommandInput,
  ): Promise<AdapterCommandAck<"disconnect", DisconnectionResult>> {
    if (input.account_id !== this.#accountId)
      return failure("disconnect", input, "ACCOUNT_MISMATCH");
    this.#dropConnection();
    return success("disconnect", input, {
      status: "DISCONNECTED",
      disconnected_at: utcNow(),
    });
  }

  engageKillSwitch(): void {
    this.#killed = true;
    this.#dropConnection();
  }

  #dropConnection(): void {
    if (this.#pending) this.#invalidateLogin(this.#pending, "CANCELLED");
    try {
      this.#stopListener();
    } finally {
      this.#api = undefined;
    }
  }

  releaseKillSwitch(): void {
    this.#killed = false;
  }

  async health(
    input: AdapterCommandInput,
  ): Promise<AdapterCommandAck<"health", HealthResult>> {
    if (input.account_id !== this.#accountId)
      return failure("health", input, "ACCOUNT_MISMATCH");
    const status: ChannelStatus = this.#listening
      ? "ONLINE"
      : this.#api
        ? "ONLINE"
        : "DISCONNECTED";
    return success("health", input, { status, checked_at: utcNow() });
  }

  async listGroups(
    input: AdapterCommandInput,
  ): Promise<AdapterCommandAck<"listGroups", ListGroupsResult>> {
    const blocked = this.#gate(input.account_id, true);
    if (blocked) return failure("listGroups", input, blocked);
    try {
      const api = this.#api!;
      const all = await api.getAllGroups();
      const ids = Object.keys(all.gridVerMap ?? {}).filter(Boolean);
      const groupInfo =
        ids.length > 0 ? await api.getGroupInfo(ids) : { gridInfoMap: {} };
      const groups = Object.values(groupInfo.gridInfoMap ?? {})
        .filter((group) => Boolean(group.groupId) && Boolean(group.name))
        .map((group): NormalizedChannelGroup => ({
          group_id: group.groupId,
          name: group.name.slice(0, 200),
          is_direct: false,
          member_count: Number.isFinite(group.totalMember)
            ? group.totalMember
            : undefined,
          updated_at: utcNow(),
        }));
      return success("listGroups", input, { groups, listed_at: utcNow() });
    } catch {
      return failure("listGroups", input, "NOT_CONNECTED");
    }
  }

  async subscribe(
    input: SubscribeInput,
    onEvent: AdapterEventHandler,
  ): Promise<AdapterCommandAck<"subscribe", SubscriptionResult>> {
    const blocked = this.#gate(input.account_id, true);
    if (blocked) return failure("subscribe", input, blocked);
    if (
      ![...this.#sourceGrants.keys()].some((groupId) =>
        this.#sourceAllowed(groupId),
      )
    ) {
      return failure("subscribe", input, "GROUP_NOT_FOUND");
    }
    if (this.#listening) {
      if (this.#eventHandler === onEvent) {
        return success("subscribe", input, {
          subscription_id: `zalo-personal:${encodeURIComponent(this.#accountId)}:${this.#subscriptionSequence}`,
          subscribed_at: utcNow(),
        });
      }
      return failure("subscribe", input, "LISTENER_ALREADY_RUNNING");
    }

    const api = this.#api!;
    this.#eventHandler = onEvent;
    this.#messageHandler = (message) => {
      if (this.#api === api)
        void this.#onMessage(message).catch(() => undefined);
    };
    api.listener.on("message", this.#messageHandler);
    api.listener.start();
    this.#listening = true;
    this.#subscriptionSequence += 1;
    return success("subscribe", input, {
      subscription_id: `zalo-personal:${encodeURIComponent(this.#accountId)}:${this.#subscriptionSequence}`,
      subscribed_at: utcNow(),
    });
  }

  async send(input: SendInput): Promise<AdapterCommandAck<"send", SendResult>> {
    const blocked = this.#gate(input.account_id, true);
    if (blocked) return failure("send", input, blocked);
    if (
      !input.group_id.trim() ||
      input.group_id.length > MAX_GROUP_ID_CHARS ||
      !input.text.trim() ||
      input.text.length > 2_000 ||
      !input.idempotency_key.trim() ||
      input.idempotency_key.length > MAX_IDEMPOTENCY_KEY_CHARS
    ) {
      return failure("send", input, "INVALID_MESSAGE");
    }

    const authorization = input.zalo_authorization;
    const now = Date.now();
    if (
      !authorization ||
      authorization.expected_user_id !== this.#expectedUserId ||
      !Number.isSafeInteger(authorization.not_after_ms) ||
      authorization.not_after_ms <= now ||
      authorization.not_after_ms > now + MAX_DISPATCH_WINDOW_MS
    ) {
      return failure("send", input, "ZALO_SEND_NOT_AUTHORIZED");
    }

    const previous = this.#sentByKey.get(input.idempotency_key);
    if (previous) {
      if (previous.groupId !== input.group_id)
        return failure("send", input, "INVALID_MESSAGE");
      if (previous.state === "unknown")
        return failure(
          "send",
          input,
          "SEND_OUTCOME_UNKNOWN",
          "UNKNOWN_OUTCOME",
        );
      return success("send", input, previous.result);
    }

    if (Date.now() >= authorization.not_after_ms) {
      return failure("send", input, "ZALO_SEND_NOT_AUTHORIZED");
    }
    try {
      const result = await this.#api!.sendMessage(
        input.text,
        input.group_id,
        ThreadType.Group,
      );
      const messageId = String(result.message?.msgId ?? "");
      if (!messageId) {
        this.#sentByKey.set(input.idempotency_key, {
          groupId: input.group_id,
          state: "unknown",
        });
        return failure(
          "send",
          input,
          "SEND_OUTCOME_UNKNOWN",
          "UNKNOWN_OUTCOME",
        );
      }
      const sendResult = {
        message_id: messageId,
        thread_id: input.thread_id || this.#threadId(input.group_id),
        sent_at: utcNow(),
      };
      this.#sentByKey.set(input.idempotency_key, {
        groupId: input.group_id,
        state: "sent",
        result: sendResult,
      });
      return success("send", input, sendResult);
    } catch {
      this.#sentByKey.set(input.idempotency_key, {
        groupId: input.group_id,
        state: "unknown",
      });
      return failure("send", input, "SEND_OUTCOME_UNKNOWN", "UNKNOWN_OUTCOME");
    }
  }

  createLifecycleDriver(): LifecycleDriver {
    return {
      connect: ({ signal }) => this.beginLogin(signal),
      startListening: async ({ accountId, commandId, onEvent }) => {
        const result = await this.subscribe(
          { account_id: accountId, command_id: commandId },
          onEvent,
        );
        if (!result.ok) throw new Error(result.error.code);
      },
      disconnect: async ({ accountId, commandId }) => {
        const result = await this.disconnect({
          account_id: accountId,
          command_id: commandId,
        });
        if (!result.ok) throw new Error(result.error.code);
      },
    };
  }

  /** Replace the account-scoped source grants supplied by Rust. */
  setAuthorizedSourceGroups(grants: readonly ZaloSourceGrant[]): void {
    this.#sourceGrants = new Map(
      grants.map(({ group_id, expires_at }) => [
        group_id,
        Date.parse(expires_at),
      ]),
    );
  }

  #sourceAllowed(groupId: string): boolean {
    return (this.#sourceGrants.get(groupId) ?? 0) > Date.now();
  }

  #stopListener(): void {
    const listener = this.#api?.listener;
    const handler = this.#messageHandler;
    this.#messageHandler = undefined;
    this.#eventHandler = undefined;
    this.#listening = false;
    if (listener && handler) {
      try {
        listener.off("message", handler);
      } finally {
        listener.stop();
      }
    }
  }

  async #onMessage(message: Message): Promise<void> {
    if (
      !this.#api ||
      !this.#listening ||
      this.#killed ||
      message.type !== ThreadType.Group
    )
      return;
    if (typeof message.data.content !== "string") return;
    const groupId = message.threadId;
    if (!this.#sourceAllowed(groupId)) return;
    if (
      new TextEncoder().encode(message.data.content).byteLength >
      MAX_INBOUND_TEXT_BYTES
    )
      return;
    const messageId = String(message.data.msgId || message.data.cliMsgId || "");
    const senderId = String(message.data.uidFrom || message.data.userId || "");
    if (!groupId || !messageId || !senderId) return;

    const timestamp = Number(message.data.ts);
    const timestampMs =
      timestamp < 1_000_000_000_000 ? timestamp * 1_000 : timestamp;
    const occurredAt =
      Number.isFinite(timestampMs) && timestampMs > 0
        ? (new Date(timestampMs).toISOString() as IsoUtcTimestamp)
        : utcNow();
    const threadId = this.#threadId(groupId);
    const event: ChannelAdapterEvent = {
      schema_version: 1,
      event_id: createStableEventId({
        channel: CHANNEL,
        account_id: this.#accountId,
        external_event_id: `${groupId}:${messageId}`,
      }),
      thread_id: threadId,
      channel: CHANNEL,
      account_id: this.#accountId,
      occurred_at: occurredAt,
      event_type: "MESSAGE_RECEIVED",
      payload: {
        message_id: messageId,
        thread_id: threadId,
        group_id: groupId,
        sender_id: senderId,
        sender_name: message.data.dName || undefined,
        text: message.data.content,
        sent_at: occurredAt,
        is_from_self: message.isSelf,
      },
    };
    await this.#eventHandler?.(event);
  }
}
