import type { IsoUtcTimestamp } from '@bonbon/contracts/src/common.js';
import type { ChannelAdapter } from './types.ts';

const fixtureTimestamp = '2026-11-18T12:00:00.000Z' as IsoUtcTimestamp;

/** Compile-time fixture: every command must implement the correlated ACK shape. */
export const adapterContractFixture: ChannelAdapter = {
  accountId: 'account-01',
  channel: 'MOCK',
  async connect(input) {
    return {
      command_id: input.command_id,
      command: 'connect',
      acknowledged_at: fixtureTimestamp,
      ok: true,
      data: { status: 'ONLINE', connected_at: fixtureTimestamp },
    };
  },
  async disconnect(input) {
    return {
      command_id: input.command_id,
      command: 'disconnect',
      acknowledged_at: fixtureTimestamp,
      ok: true,
      data: { status: 'DISCONNECTED', disconnected_at: fixtureTimestamp },
    };
  },
  async listGroups(input) {
    return {
      command_id: input.command_id,
      command: 'listGroups',
      acknowledged_at: fixtureTimestamp,
      ok: true,
      data: { groups: [{ group_id: 'group-01', name: 'Test group', is_direct: false }], listed_at: fixtureTimestamp },
    };
  },
  async subscribe(input) {
    return {
      command_id: input.command_id,
      command: 'subscribe',
      acknowledged_at: fixtureTimestamp,
      ok: true,
      data: { subscription_id: 'subscription-01', subscribed_at: fixtureTimestamp },
    };
  },
  async send(input) {
    return {
      command_id: input.command_id,
      command: 'send',
      acknowledged_at: fixtureTimestamp,
      ok: true,
      data: { message_id: 'message-01', thread_id: input.thread_id, sent_at: fixtureTimestamp },
    };
  },
  async health(input) {
    return {
      command_id: input.command_id,
      command: 'health',
      acknowledged_at: fixtureTimestamp,
      ok: true,
      data: { status: 'ONLINE', checked_at: fixtureTimestamp },
    };
  },
};
