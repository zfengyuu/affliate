import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { MockChannelAdapter } from '../adapters/mock/mock-adapter.ts';
import { createRpcDispatcher } from './dispatcher.ts';

const groups = JSON.parse(await readFile(new URL('../../../tests/fixtures/chat/groups.json', import.meta.url), 'utf8'));
const messages = JSON.parse(await readFile(new URL('../../../tests/fixtures/chat/messages.json', import.meta.url), 'utf8'));

function envelope(op, id, accountId, payload = {}) {
  return { v: 1, id, op, accountId, channel: 'MOCK', sentAt: new Date().toISOString(), payload };
}

test('dispatches IPC requests to provider-neutral adapter methods with correlated command ids', async () => {
  const adapter = new MockChannelAdapter({ account_id: 'mock-account-1', groups, messages });
  const dispatcher = createRpcDispatcher({ resolve: (accountId) => accountId === 'mock-account-1' ? adapter : undefined });

  const connected = await dispatcher(envelope('CONNECT', 'cmd-connect', 'mock-account-1'));
  assert.equal(connected.command_id, 'cmd-connect');
  assert.equal(connected.ok, true);

  const listed = await dispatcher(envelope('LIST_GROUPS', 'cmd-list', 'mock-account-1'));
  assert.equal(listed.command_id, 'cmd-list');
  assert.equal(listed.data.groups.length, 2);

  const sent = await dispatcher(envelope('SEND_MESSAGE', 'cmd-send', 'mock-account-1', {
    group_id: 'mock-group-deals',
    thread_id: 'thread:MOCK:mock-account-1:deals-thread',
    text: 'IPC dispatch fixture',
    idempotency_key: 'test-send-1',
  }));
  assert.equal(sent.command_id, 'cmd-send');
  assert.equal(sent.ok, true);

  const health = await dispatcher(envelope('HEALTH', 'cmd-health', 'mock-account-1'));
  assert.equal(health.command_id, 'cmd-health');
});

test('rejects incomplete sends and unknown account routes without leaking payload values', async () => {
  const adapter = new MockChannelAdapter({ account_id: 'mock-account-1', groups, messages });
  const dispatcher = createRpcDispatcher({ resolve: (accountId) => accountId === 'mock-account-1' ? adapter : undefined });
  await assert.rejects(dispatcher(envelope('SEND_MESSAGE', 'cmd-bad', 'mock-account-1', { text: 'private' })), /INVALID_PAYLOAD:group_id/);
  await assert.rejects(dispatcher(envelope('CONNECT', 'cmd-unknown', 'other-account')), /CONNECTOR_UNAVAILABLE/);
});

test('keeps ephemeral QR retrieval explicitly injected and fails closed when unavailable', async () => {
  const unavailable = createRpcDispatcher({ resolve: () => undefined });
  await assert.rejects(unavailable(envelope('GET_EPHEMERAL_QR', 'cmd-qr', 'mock-account-1')), /UNSUPPORTED_OPERATION/);

  let call;
  const enabled = createRpcDispatcher({
    resolve: () => undefined,
    getEphemeralQr: async (input) => { call = input; return { qrData: 'ephemeral-only' }; },
  });
  assert.deepEqual(await enabled(envelope('GET_EPHEMERAL_QR', 'cmd-qr', 'mock-account-1')), { qrData: 'ephemeral-only' });
  assert.deepEqual(call, { account_id: 'mock-account-1', command_id: 'cmd-qr' });
});
