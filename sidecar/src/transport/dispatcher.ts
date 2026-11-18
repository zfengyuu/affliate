import type { ChannelAdapter, SendInput } from '../adapters/types.ts';
import type { RpcRequest } from './protocol.ts';

export interface RpcAdapterResolver {
  resolve(accountId: string, channel: string | undefined): ChannelAdapter | undefined;
  getEphemeralQr?: (input: { account_id: string; command_id: string }) => Promise<unknown>;
}

function requiredString(payload: Record<string, unknown>, field: string): string {
  const value = payload[field];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`INVALID_PAYLOAD:${field}`);
  }
  return value;
}

function requiredAccount(request: RpcRequest): string {
  if (!request.accountId) throw new Error('INVALID_ACCOUNT_ID');
  return request.accountId;
}

/**
 * Maps the transport envelope to provider-neutral adapter calls. Provider-specific SDK objects
 * never enter the IPC layer; dispatch itself performs no network access.
 */
export function createRpcDispatcher(resolver: RpcAdapterResolver): (request: RpcRequest) => Promise<unknown> {
  return async (request) => {
    if (request.op === 'HEALTH' && !request.accountId) {
      return { status: 'ok', checkedAt: new Date().toISOString() };
    }

    const accountId = requiredAccount(request);
    if (request.op === 'GET_EPHEMERAL_QR') {
      if (!resolver.getEphemeralQr) throw new Error('UNSUPPORTED_OPERATION:GET_EPHEMERAL_QR');
      return resolver.getEphemeralQr({ account_id: accountId, command_id: request.id });
    }

    const adapter = resolver.resolve(accountId, request.channel);
    if (!adapter) throw new Error('CONNECTOR_UNAVAILABLE');
    const base = { account_id: accountId, command_id: request.id };

    switch (request.op) {
      case 'CONNECT':
        return adapter.connect(base);
      case 'DISCONNECT':
        return adapter.disconnect(base);
      case 'LIST_GROUPS':
        return adapter.listGroups(base);
      case 'SEND_MESSAGE': {
        const input: SendInput = {
          ...base,
          group_id: requiredString(request.payload, 'group_id'),
          thread_id: requiredString(request.payload, 'thread_id'),
          text: requiredString(request.payload, 'text'),
          idempotency_key: requiredString(request.payload, 'idempotency_key'),
        };
        return adapter.send(input);
      }
      case 'HEALTH':
        return adapter.health(base);
      default:
        throw new Error('UNSUPPORTED_OPERATION');
    }
  };
}
