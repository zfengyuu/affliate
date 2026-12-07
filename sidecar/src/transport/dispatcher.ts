import type {
  AdapterEventHandler,
  ChannelAdapter,
  SendInput,
  ZaloSourceGrant,
} from "../adapters/types.ts";
import {
  ConnectionLifecycleManager,
  createAdapterLifecycleDriver,
  LifecycleFailure,
  type LifecycleDriver,
  // @ts-expect-error Node source tests and the esbuild bundle resolve this TypeScript module directly.
} from "../lifecycle/manager.ts";
import type { RpcRequest } from "./protocol.ts";

export interface RpcAdapterResolver {
  resolve(
    accountId: string,
    channel: string | undefined,
  ): ChannelAdapter | undefined;
  resolveLifecycleDriver?: (
    accountId: string,
    channel: string | undefined,
    adapter: ChannelAdapter | undefined,
  ) => LifecycleDriver | undefined;
  getEphemeralQr?: (
    input: { account_id: string; command_id: string },
    adapter: ChannelAdapter | undefined,
  ) => Promise<unknown>;
  zaloInitiallyPaused?: boolean;
  processContent?: (input: unknown) => Promise<unknown>;
  convertAffiliate?: (input: unknown) => Promise<unknown> | unknown;
  onChannelEvent?: AdapterEventHandler;
  lifecycleOptions?: { maxAttempts?: number; retryDelayMs?: number };
}

const ZALO_PERSONAL = "ZALO_PERSONAL";

type ZaloAdapter = ChannelAdapter & {
  engageKillSwitch?: () => void;
  releaseKillSwitch?: () => void;
  setExpectedUserId?: (userId: string) => void;
  setAuthorizedSourceGroups?: (grants: readonly ZaloSourceGrant[]) => void;
};

type ZaloSourceSnapshot = { revision: number; grants: ZaloSourceGrant[] };

function sourceSnapshot(payload: Record<string, unknown>): ZaloSourceSnapshot {
  const revision = payload.source_revision;
  if (
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 1
  ) {
    throw new Error("INVALID_SOURCE_REVISION");
  }
  const grants = payload.source_grants;
  if (!Array.isArray(grants) || grants.length > 5000) {
    throw new Error("INVALID_SOURCE_GROUPS");
  }
  const normalized = grants.map((grant: unknown) => {
    if (!grant || typeof grant !== "object")
      throw new Error("INVALID_SOURCE_GROUPS");
    const { group_id, expires_at } = grant as Partial<ZaloSourceGrant>;
    if (
      typeof group_id !== "string" ||
      group_id.length === 0 ||
      group_id.length > 512 ||
      group_id.trim() !== group_id ||
      typeof expires_at !== "string" ||
      expires_at.length > 64 ||
      !Number.isFinite(Date.parse(expires_at))
    ) {
      throw new Error("INVALID_SOURCE_GROUPS");
    }
    return { group_id, expires_at };
  });
  return { revision, grants: normalized };
}

function zaloAuthorization(value: unknown): SendInput["zalo_authorization"] {
  if (!value || typeof value !== "object") return undefined;
  const { expected_user_id, not_after_ms } = value as Partial<
    NonNullable<SendInput["zalo_authorization"]>
  >;
  if (typeof expected_user_id !== "string" || typeof not_after_ms !== "number")
    return undefined;
  return { expected_user_id, not_after_ms };
}

function requiredString(
  payload: Record<string, unknown>,
  field: string,
): string {
  const value = payload[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`INVALID_PAYLOAD:${field}`);
  }
  return value;
}

function requiredAccount(request: RpcRequest): string {
  if (!request.accountId) throw new Error("INVALID_ACCOUNT_ID");
  return request.accountId;
}

function requiredChannel(request: RpcRequest): string {
  if (!request.channel || request.channel.trim() !== request.channel)
    throw new Error("INVALID_CHANNEL");
  return request.channel;
}

/**
 * Maps the transport envelope to provider-neutral adapter calls. Provider-specific SDK objects
 * never enter the IPC layer; dispatch itself performs no network access.
 */
export function createRpcDispatcher(
  resolver: RpcAdapterResolver,
): (request: RpcRequest) => Promise<unknown> {
  const adapters = new Map<string, ChannelAdapter>();
  const zaloAdapters = new Map<string, ZaloAdapter>();
  const zaloSourceSnapshots = new Map<string, ZaloSourceSnapshot>();
  const applyZaloSourceSnapshot = (
    accountId: string,
    payload: Record<string, unknown>,
  ) => {
    const next = sourceSnapshot(payload);
    if (next.revision <= (zaloSourceSnapshots.get(accountId)?.revision ?? 0))
      return false;
    zaloSourceSnapshots.set(accountId, next);
    zaloAdapters.get(accountId)?.setAuthorizedSourceGroups?.(next.grants);
    return true;
  };
  let zaloPaused = resolver.zaloInitiallyPaused === true;
  let stopZalo = Promise.resolve();
  let pauseGeneration = 0;
  const resolveAdapter = (
    accountId: string,
    channel: string | undefined,
  ): ChannelAdapter | undefined => {
    if (!channel) return undefined;
    const key = JSON.stringify([accountId, channel]);
    const existing = adapters.get(key);
    if (existing) return existing;
    const resolved = resolver.resolve(accountId, channel);
    if (!resolved) return undefined;
    if (resolved.accountId !== accountId || resolved.channel !== channel) {
      throw new LifecycleFailure(
        "ACCOUNT_SCOPE_MISMATCH",
        "The adapter is assigned to another account or channel.",
        "Check the connector configuration.",
      );
    }
    adapters.set(key, resolved);
    if (channel === ZALO_PERSONAL) {
      const zalo = resolved as ZaloAdapter;
      zaloAdapters.set(accountId, zalo);
      const snapshot = zaloSourceSnapshots.get(accountId);
      if (snapshot) zalo.setAuthorizedSourceGroups?.(snapshot.grants);
      if (zaloPaused) zalo.engageKillSwitch?.();
    }
    return resolved;
  };
  const defaultDriver = createAdapterLifecycleDriver(resolveAdapter);
  const resolveDriver = (accountId: string, channel: string | undefined) => {
    const customDriver = resolver.resolveLifecycleDriver?.(
      accountId,
      channel,
      resolveAdapter(accountId, channel),
    );
    return customDriver ?? defaultDriver(accountId, channel);
  };
  const lifecycle = new ConnectionLifecycleManager({
    resolveDriver,
    onEvent: resolver.onChannelEvent,
    ...resolver.lifecycleOptions,
  });
  return async (request) => {
    if (request.op === "HEALTH" && !request.accountId) {
      return { status: "ok", checkedAt: new Date().toISOString() };
    }
    if (request.op === "CONVERT_AFFILIATE") {
      if (request.accountId !== undefined || request.channel !== undefined) {
        throw new Error("INVALID_ACCOUNT_SCOPE");
      }
      if (!resolver.convertAffiliate)
        throw new Error("UNSUPPORTED_OPERATION:CONVERT_AFFILIATE");
      return resolver.convertAffiliate(request.payload);
    }

    if (request.op === "ZALO_KILL_SWITCH") {
      if (request.accountId !== undefined || request.channel !== undefined) {
        throw new Error("INVALID_ACCOUNT_SCOPE");
      }
      const engaged = request.payload.engaged;
      if (typeof engaged !== "boolean")
        throw new Error("INVALID_PAYLOAD:engaged");

      const generation = ++pauseGeneration;
      if (engaged) {
        // Latch and invalidate pending logins synchronously, before waiting for teardown.
        zaloPaused = true;
        stopZalo = Promise.all(
          [...zaloAdapters].map(async ([accountId, adapter]) => {
            try {
              adapter.engageKillSwitch?.();
            } finally {
              await lifecycle.disconnect(accountId, ZALO_PERSONAL, request.id);
            }
          }),
        ).then(() => undefined);
        await stopZalo;
      } else {
        await stopZalo;
        if (generation !== pauseGeneration)
          throw new Error("KILL_SWITCH_CHANGED");
        for (const adapter of zaloAdapters.values())
          adapter.releaseKillSwitch?.();
        zaloPaused = false;
      }
      return { status: "DISCONNECTED", engaged: zaloPaused };
    }

    const accountId = requiredAccount(request);
    const isZalo = request.channel === ZALO_PERSONAL;
    if (isZalo && zaloPaused) {
      if (request.op === "GET_CONNECTION_STATE") {
        await stopZalo;
        return lifecycle.getConnectionState(accountId, ZALO_PERSONAL);
      }
      if (
        !["DISCONNECT", "HEALTH", "ZALO_SOURCE_GRANTS"].includes(request.op)
      ) {
        throw new Error("KILL_SWITCH_ACTIVE");
      }
    }
    if (request.op === "ZALO_SOURCE_GRANTS") {
      if (!isZalo) throw new Error("INVALID_CHANNEL");
      const updated = applyZaloSourceSnapshot(accountId, request.payload);
      return {
        updated,
        source_revision: zaloSourceSnapshots.get(accountId)?.revision,
      };
    }
    if (request.op === "CONNECT" || request.op === "RECONNECT") {
      const channel = requiredChannel(request);
      if (isZalo) {
        const adapter = resolveAdapter(accountId, channel) as
          ZaloAdapter | undefined;
        if (adapter?.setExpectedUserId) {
          adapter.setExpectedUserId(
            requiredString(request.payload, "expected_user_id"),
          );
        }
      }
      return request.op === "CONNECT"
        ? lifecycle.connect(accountId, channel, request.id)
        : lifecycle.reconnect(accountId, channel, request.id);
    }
    if (request.op === "START_LISTENING") {
      const channel = requiredChannel(request);
      if (isZalo) applyZaloSourceSnapshot(accountId, request.payload);
      return lifecycle.startListening(accountId, channel, request.id);
    }
    if (request.op === "GET_CONNECTION_STATE") {
      return lifecycle.getConnectionState(accountId, requiredChannel(request));
    }
    if (request.op === "DISCONNECT") {
      return lifecycle.disconnect(
        accountId,
        requiredChannel(request),
        request.id,
      );
    }
    if (request.op === "GET_EPHEMERAL_QR") {
      if (!resolver.getEphemeralQr)
        throw new Error("UNSUPPORTED_OPERATION:GET_EPHEMERAL_QR");
      return resolver.getEphemeralQr(
        { account_id: accountId, command_id: request.id },
        resolveAdapter(accountId, requiredChannel(request)),
      );
    }
    if (request.op === "PROCESS_CONTENT") {
      requiredChannel(request);
      if (!resolver.processContent)
        throw new Error("UNSUPPORTED_OPERATION:PROCESS_CONTENT");
      return resolver.processContent(request.payload.content);
    }

    const channel = requiredChannel(request);
    lifecycle.assertAccountChannel(accountId, channel);
    const adapter = resolveAdapter(accountId, channel);
    if (!adapter) throw new Error("CONNECTOR_UNAVAILABLE");
    const base = { account_id: accountId, command_id: request.id };

    switch (request.op) {
      case "LIST_GROUPS":
        return adapter.listGroups(base);
      case "SEND_MESSAGE": {
        const input: SendInput = {
          ...base,
          group_id: requiredString(request.payload, "group_id"),
          thread_id: requiredString(request.payload, "thread_id"),
          text: requiredString(request.payload, "text"),
          idempotency_key: requiredString(request.payload, "idempotency_key"),
        };
        if (request.channel === "TELEGRAM") {
          const expiry = request.payload.consent_expires_at_ms;
          if (expiry === null || typeof expiry === "number")
            input.consent_expires_at_ms = expiry;
          const dispatchBefore = request.payload.dispatch_before_ms;
          if (typeof dispatchBefore === "number")
            input.dispatch_before_ms = dispatchBefore;
        } else if (isZalo) {
          input.zalo_authorization = zaloAuthorization(
            request.payload.zalo_authorization,
          );
        }
        return adapter.send(input);
      }
      case "HEALTH":
        return adapter.health(base);
      default:
        throw new Error("UNSUPPORTED_OPERATION");
    }
  };
}
