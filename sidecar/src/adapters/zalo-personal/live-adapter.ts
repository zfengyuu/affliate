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
} from "../types.ts";
import type {
  ConnectAttempt,
  LifecycleDriver,
} from "../../lifecycle/manager.js";

const CHANNEL = "ZALO_PERSONAL" as const;
const QR_LIFETIME_MS = 100_000;
const MAX_GROUP_ID_CHARS = 512;
const MAX_IDEMPOTENCY_KEY_CHARS = 128;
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
  qrExpiresAt?: string;
  abortQr?: () => unknown;
  loginPromise?: Promise<API>;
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
  readonly #accountId: string;
  readonly #enabled: boolean;
  readonly #createClient: () => Pick<Zalo, "loginQR">;
  readonly #sentByKey = new Map<string, SentRecord>();
  #api?: API;
  #pending?: PendingLogin;
  #eventHandler?: AdapterEventHandler;
  #messageHandler?: (message: Message) => void;
  #listening = false;
  #killed = false;
  #subscriptionSequence = 0;
  #sourceGroupIds = new Set<string>();

  constructor(options: ZaloPersonalAdapterOptions) {
    this.#accountId = options.accountId;
    this.#enabled = options.enabled;
    this.#killed = options.killSwitchEngaged === true;
    this.#createClient =
      options.createClient ?? (() => new Zalo({ logging: false }));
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

  /** Starts QR login once and returns immediately; the lifecycle manager owns the wait. */
  async beginLogin(signal: AbortSignal): Promise<ConnectAttempt> {
    if (this.#killed) throw new Error("KILL_SWITCH_ACTIVE");
    if (!this.#enabled) throw new Error("FEATURE_DISABLED");
    if (this.#api) return { kind: "CONNECTED" };

    const pending = this.#pending ?? this.#startQrLogin();
    this.#pending = pending;
    if (signal.aborted) {
      pending.abortQr?.();
      throw new Error("CANCELLED");
    }

    const expiresAt = new Date(Date.now() + QR_LIFETIME_MS).toISOString();
    return {
      kind: "QR_WAIT",
      expiresAt,
      waitForApproval: async (waitSignal) => {
        if (waitSignal.aborted) {
          pending.abortQr?.();
          throw new Error("CANCELLED");
        }
        const abort = () => pending.abortQr?.();
        waitSignal.addEventListener("abort", abort, { once: true });
        try {
          await pending.approval.promise;
        } finally {
          waitSignal.removeEventListener("abort", abort);
        }
      },
    };
  }

  #startQrLogin(): PendingLogin {
    const qrReady = deferred<void>();
    const approval = deferred<void>();
    // Avoid unhandled-rejection warnings while the lifecycle manager is still establishing
    // its QR_WAIT snapshot and before its waitForApproval callback is invoked.
    void qrReady.promise.catch(() => undefined);
    void approval.promise.catch(() => undefined);

    const client = this.#createClient();
    const pending: PendingLogin = { qrReady, approval, cancelled: false };
    const loginPromise = client
      .loginQR({}, (event: LoginQRCallbackEvent) => {
        if (pending.cancelled) {
          if (event.type === LoginQRCallbackEventType.QRCodeGenerated)
            event.actions.abort();
          return;
        }
        if (event.type === LoginQRCallbackEventType.QRCodeGenerated) {
          const image = event.data.image;
          if (typeof image !== "string" || image.length === 0) {
            qrReady.reject(new Error("QR_IMAGE_UNAVAILABLE"));
            event.actions.abort();
            return;
          }
          const dataUrl = image.startsWith("data:image/")
            ? image
            : `data:image/png;base64,${image}`;
          pending.qrImage = dataUrl;
          pending.qrExpiresAt = new Date(
            Date.now() + QR_LIFETIME_MS,
          ).toISOString();
          pending.abortQr = event.actions.abort;
          qrReady.resolve();
          return;
        }

        if (event.type === LoginQRCallbackEventType.QRCodeExpired) {
          pending.qrImage = undefined;
          pending.abortQr?.();
          qrReady.reject(new Error("QR_EXPIRED"));
          approval.reject(new Error("QR_EXPIRED"));
          return;
        }

        if (event.type === LoginQRCallbackEventType.QRCodeDeclined) {
          pending.qrImage = undefined;
          pending.abortQr?.();
          const error = new Error("QR_DECLINED");
          qrReady.reject(error);
          approval.reject(error);
        }
      })
      .then((api) => {
        if (pending.cancelled) {
          api.listener.stop();
          throw new Error("CANCELLED");
        }
        this.#api = api;
        pending.qrImage = undefined;
        pending.qrExpiresAt = undefined;
        pending.abortQr = undefined;
        approval.resolve();
        return api;
      })
      .catch((error: unknown) => {
        qrReady.reject(error);
        approval.reject(error);
        if (this.#pending === pending) this.#pending = undefined;
        throw error;
      });
    pending.loginPromise = loginPromise;
    void loginPromise.catch(() => undefined);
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
    const image = pending.qrImage;
    const expiresAt = pending.qrExpiresAt;
    if (!image || !expiresAt) throw new Error("QR_NOT_READY");
    const expiresInSeconds = Math.floor(
      (Date.parse(expiresAt) - Date.now()) / 1000,
    );
    if (expiresInSeconds <= 0) throw new Error("QR_EXPIRED");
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
    this.#stopListener();
    const pending = this.#pending;
    this.#pending = undefined;
    if (pending) {
      pending.cancelled = true;
      pending.qrImage = undefined;
      pending.qrExpiresAt = undefined;
      pending.qrReady.reject(new Error("CANCELLED"));
      pending.approval.reject(new Error("CANCELLED"));
    }
    pending?.abortQr?.();
    if (pending)
      await Promise.race([
        pending.loginPromise?.catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 250)),
      ]);
    this.#api = undefined;
    return success("disconnect", input, {
      status: "DISCONNECTED",
      disconnected_at: utcNow(),
    });
  }

  engageKillSwitch(): void {
    this.#killed = true;
    this.#stopListener();
    this.#pending?.abortQr?.();
    this.#pending = undefined;
    this.#api = undefined;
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
    if (this.#sourceGroupIds.size === 0) {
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

  /** Replaced from Rust's current, account-scoped source-consent snapshot before listening. */
  setAuthorizedSourceGroups(groupIds: readonly string[]): void {
    const valid = new Set<string>();
    for (const groupId of groupIds) {
      if (
        typeof groupId === "string" &&
        groupId.length > 0 &&
        groupId.length <= MAX_GROUP_ID_CHARS &&
        groupId.trim() === groupId
      ) {
        valid.add(groupId);
      }
    }
    this.#sourceGroupIds = valid;
  }

  #stopListener(): void {
    if (this.#api && this.#messageHandler) {
      this.#api.listener.off("message", this.#messageHandler);
      this.#api.listener.stop();
    }
    this.#messageHandler = undefined;
    this.#eventHandler = undefined;
    this.#listening = false;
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
    if (!this.#sourceGroupIds.has(groupId)) return;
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
