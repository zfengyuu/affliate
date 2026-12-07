import type { ChannelAdapter, AdapterEventHandler } from "../adapters/types.ts";

export const CONNECTION_STATES = [
  "DISCONNECTED",
  "CONNECTING",
  "QR_WAIT",
  "CONNECTED",
  "LISTENING",
  "DEGRADED",
  "RECONNECTING",
  "STOPPED",
] as const;

export type ConnectionState = (typeof CONNECTION_STATES)[number];

export interface LifecycleError {
  code: string;
  message: string;
  action: string;
  attempt: number;
  retryable: boolean;
}

export interface ConnectionSnapshot {
  schemaVersion: 1;
  accountId: string;
  channel: string;
  state: ConnectionState;
  connected: boolean;
  listening: boolean;
  attempt: number;
  retryLimit: number;
  qrExpiresAt: string | null;
  lastError: LifecycleError | null;
  updatedAt: string;
}

export interface QrConnectAttempt {
  kind: "QR_WAIT";
  expiresAt: string;
  waitForApproval(signal: AbortSignal): Promise<void>;
}

export interface ConnectedAttempt {
  kind: "CONNECTED";
}

export type ConnectAttempt = QrConnectAttempt | ConnectedAttempt;

export interface LifecycleDriver {
  /** Connect and resolve QR approval when required. Respect the abort signal. */
  connect(input: {
    accountId: string;
    channel: string;
    commandId: string;
    attempt: number;
    signal: AbortSignal;
  }): Promise<ConnectAttempt>;
  /** Starts one event listener. Disconnect must stop this listener before it resolves. */
  startListening(input: {
    accountId: string;
    channel: string;
    commandId: string;
    onEvent: AdapterEventHandler;
    signal: AbortSignal;
  }): Promise<void>;
  /** Must terminate every listener and release the connection before resolving. */
  disconnect(input: {
    accountId: string;
    channel: string;
    commandId: string;
    signal: AbortSignal;
  }): Promise<void>;
}

export interface LifecycleManagerOptions {
  resolveDriver(
    accountId: string,
    channel: string | undefined,
  ): LifecycleDriver | undefined;
  onEvent?: AdapterEventHandler;
  maxAttempts?: number;
  retryDelayMs?: number;
  sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}

export class LifecycleFailure extends Error {
  readonly code: string;
  readonly action: string;
  readonly retryable: boolean;
  readonly retryAfterMs: number;

  constructor(
    code: string,
    message: string,
    action: string,
    options: { retryable?: boolean; retryAfterMs?: number } = {},
  ) {
    super(message);
    this.name = "LifecycleFailure";
    this.code = code;
    this.action = action;
    this.retryable = options.retryable ?? false;
    this.retryAfterMs = options.retryAfterMs ?? 0;
  }
}

interface Runtime {
  accountId: string;
  channel: string;
  state: ConnectionState;
  connected: boolean;
  listening: boolean;
  listenRequested: boolean;
  attempt: number;
  qrExpiresAt: string | null;
  lastError: LifecycleError | null;
  updatedAt: string;
  driver?: LifecycleDriver;
  generation: number;
  controller?: AbortController;
  connectPromise?: Promise<ConnectionSnapshot>;
  listenPromise?: Promise<ConnectionSnapshot>;
  disconnectPromise?: Promise<ConnectionSnapshot>;
  reconnectPromise?: Promise<ConnectionSnapshot>;
}

const transitions: Record<ConnectionState, ReadonlySet<ConnectionState>> = {
  DISCONNECTED: new Set(["CONNECTING", "RECONNECTING", "STOPPED"]),
  CONNECTING: new Set([
    "QR_WAIT",
    "CONNECTED",
    "DEGRADED",
    "RECONNECTING",
    "DISCONNECTED",
    "STOPPED",
  ]),
  QR_WAIT: new Set([
    "CONNECTED",
    "DEGRADED",
    "RECONNECTING",
    "DISCONNECTED",
    "STOPPED",
  ]),
  CONNECTED: new Set([
    "LISTENING",
    "DEGRADED",
    "RECONNECTING",
    "DISCONNECTED",
    "STOPPED",
  ]),
  LISTENING: new Set(["DEGRADED", "RECONNECTING", "DISCONNECTED", "STOPPED"]),
  DEGRADED: new Set(["CONNECTING", "RECONNECTING", "DISCONNECTED", "STOPPED"]),
  RECONNECTING: new Set([
    "QR_WAIT",
    "CONNECTED",
    "LISTENING",
    "DEGRADED",
    "DISCONNECTED",
    "STOPPED",
  ]),
  STOPPED: new Set(),
};

function defaultSleep(
  milliseconds: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted)
    return Promise.reject(
      new LifecycleFailure("CANCELLED", "Operation cancelled.", "Try again."),
    );
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, milliseconds);
    const abort = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(
        new LifecycleFailure("CANCELLED", "Operation cancelled.", "Try again."),
      );
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}

function isAdapterAckFailure(value: unknown): value is {
  ok: false;
  error: {
    code: string;
    message: string;
    retry: { disposition: string; after_ms?: number };
  };
} {
  if (typeof value !== "object" || value === null) return false;
  const ack = value as { ok?: unknown; error?: unknown };
  if (ack.ok !== false || typeof ack.error !== "object" || ack.error === null)
    return false;
  const error = ack.error as {
    code?: unknown;
    message?: unknown;
    retry?: unknown;
  };
  return (
    typeof error.code === "string" &&
    typeof error.message === "string" &&
    typeof error.retry === "object" &&
    error.retry !== null
  );
}

function failureFrom(value: unknown): LifecycleFailure {
  if (value instanceof LifecycleFailure) return value;
  if (isAdapterAckFailure(value)) {
    const retry = value.error.retry;
    const retryable =
      retry.disposition === "SAFE" || retry.disposition === "AFTER_DELAY";
    const code = /^[A-Z0-9_:-]{1,64}$/.test(value.error.code)
      ? value.error.code
      : "CONNECTOR_ERROR";
    const message =
      code === "QR_EXPIRED"
        ? "The pairing QR code expired."
        : retryable
          ? "The connector could not complete the operation."
          : "The connector rejected the operation.";
    return new LifecycleFailure(
      code,
      message,
      retryable
        ? "Check the connection and retry."
        : "Check the account and connection settings.",
      { retryable, retryAfterMs: retry.after_ms },
    );
  }
  if (value instanceof Error && value.name === "AbortError") {
    return new LifecycleFailure(
      "CANCELLED",
      "Operation cancelled.",
      "Try again.",
    );
  }
  return new LifecycleFailure(
    "CONNECTOR_ERROR",
    "The connector could not complete the operation.",
    "Check the account connection and try again.",
    { retryable: true },
  );
}

function derivedCommandId(
  commandId: string,
  action: string,
  attempt?: number,
): string {
  const suffix = attempt === undefined ? action : `${action}.${attempt}`;
  return `${commandId}.${suffix}`.slice(0, 128);
}

function adapterDriver(
  adapter: ChannelAdapter,
  accountId: string,
): LifecycleDriver {
  return {
    async connect(input) {
      const ack = await adapter.connect({
        account_id: accountId,
        command_id: input.commandId,
      });
      if (!ack.ok) throw ack;
      return { kind: "CONNECTED" };
    },
    async startListening(input) {
      const ack = await adapter.subscribe(
        { account_id: accountId, command_id: input.commandId },
        input.onEvent,
      );
      if (!ack.ok) throw ack;
    },
    async disconnect(input) {
      const ack = await adapter.disconnect({
        account_id: accountId,
        command_id: input.commandId,
      });
      if (!ack.ok) throw ack;
    },
  };
}

/**
 * Owns one connection and at most one listener per account. State changes are serialized by
 * the per-account in-flight promises, and an explicit disconnect invalidates pending work.
 */
export class ConnectionLifecycleManager {
  readonly #resolveDriver: LifecycleManagerOptions["resolveDriver"];
  readonly #onEvent: AdapterEventHandler;
  readonly #maxAttempts: number;
  readonly #retryDelayMs: number;
  readonly #sleep: NonNullable<LifecycleManagerOptions["sleep"]>;
  readonly #runtimes = new Map<string, Runtime>();
  readonly #driverAccounts = new WeakMap<LifecycleDriver, string>();
  #stopped = false;

  constructor(options: LifecycleManagerOptions) {
    this.#resolveDriver = options.resolveDriver;
    this.#onEvent = options.onEvent ?? (async () => undefined);
    this.#maxAttempts = options.maxAttempts ?? 3;
    this.#retryDelayMs = options.retryDelayMs ?? 100;
    this.#sleep = options.sleep ?? defaultSleep;
    if (
      !Number.isInteger(this.#maxAttempts) ||
      this.#maxAttempts < 1 ||
      this.#maxAttempts > 5
    ) {
      throw new RangeError("maxAttempts must be between 1 and 5.");
    }
    if (
      !Number.isFinite(this.#retryDelayMs) ||
      this.#retryDelayMs < 0 ||
      this.#retryDelayMs > 5_000
    ) {
      throw new RangeError("retryDelayMs must be between 0 and 5000.");
    }
  }

  async connect(
    accountId: string,
    channel: string,
    commandId: string,
  ): Promise<ConnectionSnapshot> {
    const runtime = this.#runtime(accountId, channel);
    if (runtime.state === "STOPPED" || this.#stopped)
      return this.#snapshot(runtime);
    this.#runtimes.set(accountId, runtime);
    if (runtime.disconnectPromise) {
      await runtime.disconnectPromise;
      return this.connect(accountId, channel, commandId);
    }
    if (runtime.reconnectPromise) {
      await runtime.reconnectPromise;
      return this.connect(accountId, channel, commandId);
    }
    // QR approval continues in the background after CONNECT has returned its QR_WAIT snapshot.
    if (runtime.state === "QR_WAIT") return this.#snapshot(runtime);
    if (runtime.connected) return this.#snapshot(runtime);
    if (runtime.connectPromise) return runtime.connectPromise;
    return this.#connect(runtime, commandId, false, false);
  }

  async startListening(
    accountId: string,
    channel: string,
    commandId: string,
  ): Promise<ConnectionSnapshot> {
    const runtime = this.#runtime(accountId, channel);
    if (runtime.state === "STOPPED" || this.#stopped)
      return this.#snapshot(runtime);
    if (runtime.disconnectPromise) {
      await runtime.disconnectPromise;
      return this.startListening(accountId, channel, commandId);
    }
    if (runtime.reconnectPromise) {
      await runtime.reconnectPromise;
      return this.startListening(accountId, channel, commandId);
    }
    if (runtime.listening) return this.#snapshot(runtime);
    if (runtime.listenPromise) return runtime.listenPromise;
    if (!runtime.connected || runtime.state !== "CONNECTED") {
      if (!runtime.lastError) {
        runtime.lastError = this.#error(
          new LifecycleFailure(
            "NOT_CONNECTED",
            "The account is not connected yet.",
            "Connect the account before starting its listener.",
          ),
          0,
        );
        runtime.updatedAt = new Date().toISOString();
      }
      return this.#snapshot(runtime);
    }
    const generation = runtime.generation;
    const controller = new AbortController();
    runtime.controller = controller;
    const promise = (async () => {
      try {
        const driver = this.#driver(runtime);
        await this.#subscribe(
          runtime,
          driver,
          derivedCommandId(commandId, "listen"),
          controller.signal,
        );
        if (generation !== runtime.generation || controller.signal.aborted)
          return this.#snapshot(runtime);
        runtime.connected = true;
        runtime.listening = true;
        runtime.listenRequested = true;
        runtime.lastError = null;
        this.#transition(runtime, "LISTENING");
      } catch (error) {
        if (generation !== runtime.generation || controller.signal.aborted)
          return this.#snapshot(runtime);
        const failure = failureFrom(error);
        runtime.lastError = this.#error(
          failure,
          1,
          "Reconnect the account to clear any previous listener, then start it again.",
        );
        runtime.listening = false;
        this.#transition(runtime, "DEGRADED");
      }
      return this.#snapshot(runtime);
    })().finally(() => {
      if (runtime.listenPromise === promise) runtime.listenPromise = undefined;
      if (runtime.controller === controller) runtime.controller = undefined;
    });
    runtime.listenPromise = promise;
    return promise;
  }

  async reconnect(
    accountId: string,
    channel: string,
    commandId: string,
  ): Promise<ConnectionSnapshot> {
    const runtime = this.#runtime(accountId, channel);
    if (runtime.state === "STOPPED" || this.#stopped)
      return this.#snapshot(runtime);
    this.#runtimes.set(accountId, runtime);
    if (runtime.disconnectPromise) {
      await runtime.disconnectPromise;
      return this.reconnect(accountId, channel, commandId);
    }
    if (runtime.reconnectPromise) return runtime.reconnectPromise;
    const restoreListener =
      runtime.listenRequested ||
      runtime.listening ||
      runtime.listenPromise !== undefined;
    const operation = (async () => {
      const generation = ++runtime.generation;
      runtime.controller?.abort();
      await Promise.allSettled(
        [runtime.connectPromise, runtime.listenPromise].filter(
          Boolean,
        ) as Promise<unknown>[],
      );
      const controller = new AbortController();
      runtime.controller = controller;
      try {
        const driver = this.#driver(runtime);
        await driver.disconnect({
          accountId,
          channel,
          commandId: derivedCommandId(commandId, "reconnect-disconnect"),
          signal: controller.signal,
        });
        runtime.connected = false;
        runtime.listening = false;
      } catch (error) {
        const failure = failureFrom(error);
        runtime.lastError = this.#error(failure, 1);
        this.#transition(runtime, "DEGRADED");
        return this.#snapshot(runtime);
      } finally {
        if (runtime.controller === controller) runtime.controller = undefined;
      }
      if (generation !== runtime.generation) return this.#snapshot(runtime);
      const connected = await this.#connect(
        runtime,
        commandId,
        true,
        restoreListener,
      );
      return connected;
    })().finally(() => {
      runtime.reconnectPromise = undefined;
    });
    runtime.reconnectPromise = operation;
    return operation;
  }

  async disconnect(
    accountId: string,
    channel: string,
    commandId: string,
  ): Promise<ConnectionSnapshot> {
    const runtime = this.#runtime(accountId, channel);
    if (runtime.state === "STOPPED") return this.#snapshot(runtime);
    if (runtime.disconnectPromise) return runtime.disconnectPromise;
    const operation = (async () => {
      runtime.generation += 1;
      runtime.controller?.abort();
      await Promise.allSettled(
        [
          runtime.connectPromise,
          runtime.listenPromise,
          runtime.reconnectPromise,
        ].filter(Boolean) as Promise<unknown>[],
      );
      const controller = new AbortController();
      runtime.controller = controller;
      try {
        const driver = runtime.driver;
        if (driver) {
          await driver.disconnect({
            accountId,
            channel,
            commandId: derivedCommandId(commandId, "disconnect"),
            signal: controller.signal,
          });
        }
        runtime.connected = false;
        runtime.listening = false;
        runtime.listenRequested = false;
        runtime.qrExpiresAt = null;
        runtime.lastError = null;
        this.#transition(runtime, "DISCONNECTED");
      } catch (error) {
        const failure = failureFrom(error);
        runtime.lastError = this.#error(
          failure,
          1,
          "Retry disconnect; the listener may still be active.",
        );
        this.#transition(runtime, "DEGRADED");
      } finally {
        if (runtime.controller === controller) runtime.controller = undefined;
      }
      return this.#snapshot(runtime);
    })().finally(() => {
      runtime.disconnectPromise = undefined;
    });
    runtime.disconnectPromise = operation;
    return operation;
  }

  getConnectionState(accountId: string, channel: string): ConnectionSnapshot {
    return this.#snapshot(this.#runtime(accountId, channel));
  }

  assertAccountChannel(accountId: string, channel: string): void {
    this.#findRuntime(accountId, channel);
  }

  async stopAll(commandId = "lifecycle-stop"): Promise<void> {
    this.#stopped = true;
    await Promise.all(
      [...this.#runtimes.values()].map(async (runtime) => {
        const result = await this.disconnect(
          runtime.accountId,
          runtime.channel,
          commandId,
        );
        if (
          result.state !== "DISCONNECTED" ||
          result.connected ||
          result.listening
        )
          return;
        runtime.connected = false;
        runtime.listening = false;
        runtime.listenRequested = false;
        if (runtime.state !== "STOPPED") this.#transition(runtime, "STOPPED");
      }),
    );
  }

  #connect(
    runtime: Runtime,
    commandId: string,
    reconnecting: boolean,
    restoreListener: boolean,
  ): Promise<ConnectionSnapshot> {
    const generation = ++runtime.generation;
    const controller = new AbortController();
    runtime.controller = controller;
    let resolveQrWait!: (snapshot: ConnectionSnapshot) => void;
    let qrWaitReturned = false;
    const qrWaitSnapshot = new Promise<ConnectionSnapshot>((resolve) => {
      resolveQrWait = resolve;
    });
    const operation = (async () => {
      const state: ConnectionState = reconnecting
        ? "RECONNECTING"
        : "CONNECTING";
      this.#transition(runtime, state);
      runtime.lastError = null;
      runtime.qrExpiresAt = null;
      for (let attempt = 1; attempt <= this.#maxAttempts; attempt += 1) {
        if (generation !== runtime.generation || controller.signal.aborted)
          return this.#snapshot(runtime);
        runtime.attempt = attempt;
        try {
          const driver = this.#driver(runtime);
          const result = await driver.connect({
            accountId: runtime.accountId,
            channel: runtime.channel,
            commandId: derivedCommandId(commandId, "connect", attempt),
            attempt,
            signal: controller.signal,
          });
          if (generation !== runtime.generation || controller.signal.aborted)
            return this.#snapshot(runtime);
          if (result.kind === "QR_WAIT") {
            runtime.qrExpiresAt = result.expiresAt;
            this.#transition(runtime, "QR_WAIT");
            if (!qrWaitReturned) {
              qrWaitReturned = true;
              resolveQrWait(this.#snapshot(runtime));
            }
            await this.#waitForQr(result, controller.signal);
            if (generation !== runtime.generation || controller.signal.aborted)
              return this.#snapshot(runtime);
          }
          runtime.connected = true;
          runtime.lastError = null;
          this.#transition(runtime, "CONNECTED");
          if (restoreListener) {
            await this.#subscribe(
              runtime,
              driver,
              derivedCommandId(commandId, "listen", attempt),
              controller.signal,
            );
            if (generation !== runtime.generation || controller.signal.aborted)
              return this.#snapshot(runtime);
            runtime.listening = true;
            runtime.listenRequested = true;
            this.#transition(runtime, "LISTENING");
          }
          return this.#snapshot(runtime);
        } catch (error) {
          if (generation !== runtime.generation || controller.signal.aborted)
            return this.#snapshot(runtime);
          const failure = failureFrom(error);
          if (runtime.connected) {
            try {
              await this.#driver(runtime).disconnect({
                accountId: runtime.accountId,
                channel: runtime.channel,
                commandId: derivedCommandId(commandId, "cleanup", attempt),
                signal: controller.signal,
              });
              runtime.connected = false;
              runtime.listening = false;
            } catch (cleanupError) {
              const cleanupFailure = failureFrom(cleanupError);
              runtime.lastError = this.#error(
                cleanupFailure,
                attempt,
                "Retry disconnect; the listener may still be active.",
              );
              this.#transition(runtime, "DEGRADED");
              return this.#snapshot(runtime);
            }
          }
          const canRetry =
            failure.retryable &&
            attempt < this.#maxAttempts &&
            failure.code !== "QR_EXPIRED";
          if (canRetry) {
            const delay = Math.min(
              5_000,
              Math.max(this.#retryDelayMs * attempt, failure.retryAfterMs),
            );
            this.#transition(runtime, "RECONNECTING");
            try {
              await this.#sleep(delay, controller.signal);
            } catch {
              return this.#snapshot(runtime);
            }
            continue;
          }
          runtime.connected = false;
          runtime.listening = false;
          runtime.lastError = this.#error(
            failure,
            attempt,
            failure.code === "QR_EXPIRED"
              ? "Request a fresh QR code and scan it before it expires."
              : undefined,
          );
          this.#transition(runtime, "DEGRADED");
          return this.#snapshot(runtime);
        }
      }
      return this.#snapshot(runtime);
    })().finally(() => {
      if (runtime.connectPromise === operation)
        runtime.connectPromise = undefined;
      if (runtime.controller === controller) runtime.controller = undefined;
    });
    runtime.connectPromise = operation;
    return Promise.race([operation, qrWaitSnapshot]);
  }

  async #subscribe(
    runtime: Runtime,
    driver: LifecycleDriver,
    commandId: string,
    signal: AbortSignal,
  ): Promise<void> {
    const { accountId, channel, generation } = runtime;
    let failed = false;
    try {
      await driver.startListening({
        accountId,
        channel,
        commandId,
        signal,
        onEvent: (event) => {
          if (event.account_id !== accountId || event.channel !== channel) {
            throw new LifecycleFailure(
              "ACCOUNT_SCOPE_MISMATCH",
              "The event belongs to another account or channel.",
              "Check the connector configuration.",
            );
          }
          if (failed || signal.aborted || runtime.generation !== generation) {
            throw new LifecycleFailure(
              "CANCELLED",
              "The listener is no longer current.",
              "Use the current listener.",
            );
          }
          return this.#onEvent(event);
        },
      });
    } catch (error) {
      failed = true;
      throw error;
    }
  }

  async #waitForQr(
    attempt: QrConnectAttempt,
    signal: AbortSignal,
  ): Promise<void> {
    const expiresAt = Date.parse(attempt.expiresAt);
    const remaining = expiresAt - Date.now();
    if (!Number.isFinite(expiresAt) || remaining <= 0) {
      throw new LifecycleFailure(
        "QR_EXPIRED",
        "The pairing QR code expired.",
        "Request a fresh QR code and scan it before it expires.",
      );
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new LifecycleFailure(
              "QR_EXPIRED",
              "The pairing QR code expired.",
              "Request a fresh QR code and scan it before it expires.",
            ),
          ),
        remaining,
      );
      abort = () =>
        reject(
          new LifecycleFailure(
            "CANCELLED",
            "Operation cancelled.",
            "Try again.",
          ),
        );
      signal.addEventListener("abort", abort, { once: true });
    });
    try {
      await Promise.race([attempt.waitForApproval(signal), timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (abort) signal.removeEventListener("abort", abort);
    }
  }

  #findRuntime(accountId: string, channel: string): Runtime | undefined {
    const existing = this.#runtimes.get(accountId);
    if (!existing || existing.channel === channel) return existing;
    // An unavailable or foreign adapter can leave an error snapshot without binding a channel.
    if (
      existing.driver ||
      existing.connectPromise ||
      existing.reconnectPromise ||
      existing.disconnectPromise
    ) {
      throw new LifecycleFailure(
        "CHANNEL_MISMATCH",
        "The account is already registered to another channel.",
        "Use the channel saved for this account.",
      );
    }
    return undefined;
  }

  #runtime(accountId: string, channel: string): Runtime {
    return (
      this.#findRuntime(accountId, channel) ?? {
        accountId,
        channel,
        state: this.#stopped ? "STOPPED" : "DISCONNECTED",
        connected: false,
        listening: false,
        listenRequested: false,
        attempt: 0,
        qrExpiresAt: null,
        lastError: null,
        updatedAt: new Date().toISOString(),
        generation: 0,
      }
    );
  }

  #driver(runtime: Runtime): LifecycleDriver {
    if (runtime.driver) return runtime.driver;
    const resolved = this.#resolveDriver(runtime.accountId, runtime.channel);
    if (!resolved) {
      throw new LifecycleFailure(
        "CONNECTOR_UNAVAILABLE",
        "This channel connector is not available in this build.",
        "Choose MOCK or install a supported connector.",
      );
    }
    const owner = this.#driverAccounts.get(resolved);
    if (owner !== undefined && owner !== runtime.accountId) {
      throw new LifecycleFailure(
        "ACCOUNT_SCOPE_MISMATCH",
        "The connector is assigned to another account.",
        "Check the connector configuration.",
      );
    }
    this.#driverAccounts.set(resolved, runtime.accountId);
    runtime.driver = resolved;
    return resolved;
  }

  #transition(runtime: Runtime, next: ConnectionState): void {
    if (runtime.state !== next && !transitions[runtime.state].has(next)) {
      throw new Error(`INVALID_LIFECYCLE_TRANSITION:${runtime.state}->${next}`);
    }
    runtime.state = next;
    runtime.updatedAt = new Date().toISOString();
  }

  #error(
    failure: LifecycleFailure,
    attempt: number,
    action = failure.action,
  ): LifecycleError {
    const code = /^[A-Z0-9_:-]{1,64}$/.test(failure.code)
      ? failure.code
      : "CONNECTOR_ERROR";
    const message =
      code === "QR_EXPIRED"
        ? "The pairing QR code expired."
        : code === "CONNECTOR_UNAVAILABLE"
          ? "This channel connector is not available in this build."
          : code === "NOT_CONNECTED"
            ? "The account is not connected yet."
            : failure.retryable
              ? "The connector could not complete the operation."
              : "The connector rejected the operation.";
    const safeAction =
      action !== failure.action
        ? action
        : code === "QR_EXPIRED"
          ? "Request a fresh QR code and scan it before it expires."
          : code === "CONNECTOR_UNAVAILABLE"
            ? "Choose MOCK or install a supported connector."
            : code === "NOT_CONNECTED"
              ? "Connect the account before starting its listener."
              : failure.retryable
                ? "Check the connection and retry."
                : "Review the account settings, then try again.";
    return {
      code,
      message,
      action: safeAction,
      attempt,
      retryable: failure.retryable,
    };
  }

  #snapshot(runtime: Runtime): ConnectionSnapshot {
    return {
      schemaVersion: 1,
      accountId: runtime.accountId,
      channel: runtime.channel,
      state: runtime.state,
      connected: runtime.connected,
      listening: runtime.listening,
      attempt: runtime.attempt,
      retryLimit: this.#maxAttempts,
      qrExpiresAt: runtime.qrExpiresAt,
      lastError: runtime.lastError ? { ...runtime.lastError } : null,
      updatedAt: runtime.updatedAt,
    };
  }
}

export function createAdapterLifecycleDriver(
  resolveAdapter: (
    accountId: string,
    channel: string,
  ) => ChannelAdapter | undefined,
): (
  accountId: string,
  channel: string | undefined,
) => LifecycleDriver | undefined {
  return (accountId, channel) => {
    if (!channel) return undefined;
    const adapter = resolveAdapter(accountId, channel);
    return adapter ? adapterDriver(adapter, accountId) : undefined;
  };
}
