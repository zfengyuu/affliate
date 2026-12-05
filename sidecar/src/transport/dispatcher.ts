import type {
  AdapterEventHandler,
  ChannelAdapter,
  SendInput,
} from "../adapters/types.ts";
import {
  ConnectionLifecycleManager,
  createAdapterLifecycleDriver,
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
  ) => LifecycleDriver | undefined;
  getEphemeralQr?: (input: {
    account_id: string;
    command_id: string;
  }) => Promise<unknown>;
  processContent?: (input: unknown) => Promise<unknown>;
  convertAffiliate?: (input: unknown) => Promise<unknown> | unknown;
  onChannelEvent?: AdapterEventHandler;
  lifecycleOptions?: { maxAttempts?: number; retryDelayMs?: number };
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
  const resolveAdapter = (
    accountId: string,
    channel: string | undefined,
  ): ChannelAdapter | undefined => {
    if (!channel) return undefined;
    const key = JSON.stringify([accountId, channel]);
    const existing = adapters.get(key);
    if (existing) return existing;
    const resolved = resolver.resolve(accountId, channel);
    if (resolved) adapters.set(key, resolved);
    return resolved;
  };
  const resolveDriver =
    resolver.resolveLifecycleDriver ??
    createAdapterLifecycleDriver(resolveAdapter);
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

    const accountId = requiredAccount(request);
    if (request.op === "CONNECT") {
      return lifecycle.connect(accountId, requiredChannel(request), request.id);
    }
    if (request.op === "START_LISTENING") {
      const adapter = resolveAdapter(accountId, requiredChannel(request));
      const configurable = adapter as
        | (ChannelAdapter & {
            setAuthorizedSourceGroups?: (groupIds: readonly string[]) => void;
          })
        | undefined;
      if (configurable?.setAuthorizedSourceGroups) {
        const sourceGroupIds = request.payload.source_group_ids;
        if (
          !Array.isArray(sourceGroupIds) ||
          sourceGroupIds.length > 5_000 ||
          !sourceGroupIds.every(
            (groupId) =>
              typeof groupId === "string" &&
              groupId.length > 0 &&
              groupId.length <= 512 &&
              groupId.trim() === groupId,
          )
        ) {
          throw new Error("INVALID_SOURCE_GROUPS");
        }
        configurable.setAuthorizedSourceGroups(sourceGroupIds);
      }
      return lifecycle.startListening(
        accountId,
        requiredChannel(request),
        request.id,
      );
    }
    if (request.op === "GET_CONNECTION_STATE") {
      return lifecycle.getConnectionState(accountId, requiredChannel(request));
    }
    if (request.op === "RECONNECT") {
      return lifecycle.reconnect(
        accountId,
        requiredChannel(request),
        request.id,
      );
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
      return resolver.getEphemeralQr({
        account_id: accountId,
        command_id: request.id,
      });
    }
    if (request.op === "ZALO_KILL_SWITCH") {
      if (requiredChannel(request) !== "ZALO_PERSONAL") {
        throw new Error("INVALID_CHANNEL");
      }
      const engaged = request.payload.engaged;
      if (typeof engaged !== "boolean") {
        throw new Error("INVALID_PAYLOAD:engaged");
      }
      const adapter = resolveAdapter(accountId, "ZALO_PERSONAL") as
        | (ChannelAdapter & {
            engageKillSwitch?: () => void;
            releaseKillSwitch?: () => void;
          })
        | undefined;
      if (engaged) {
        // Stop the lifecycle first so its published state cannot remain LISTENING.
        await lifecycle.disconnect(accountId, "ZALO_PERSONAL", request.id);
        adapter?.engageKillSwitch?.();
      } else {
        // Releasing the latch does not reconnect or restart a listener.
        adapter?.releaseKillSwitch?.();
      }
      return { status: "DISCONNECTED", engaged };
    }
    if (request.op === "PROCESS_CONTENT") {
      requiredChannel(request);
      if (!resolver.processContent)
        throw new Error("UNSUPPORTED_OPERATION:PROCESS_CONTENT");
      return resolver.processContent(request.payload.content);
    }

    const adapter = resolveAdapter(accountId, request.channel);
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
        return adapter.send(input);
      }
      case "HEALTH":
        return adapter.health(base);
      default:
        throw new Error("UNSUPPORTED_OPERATION");
    }
  };
}
