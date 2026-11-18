import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { MockChannelAdapter } from './mock-adapter.ts';

const groups = JSON.parse(await readFile(new URL('../../../../tests/fixtures/chat/groups.json', import.meta.url), 'utf8'));
const messages = JSON.parse(await readFile(new URL('../../../../tests/fixtures/chat/messages.json', import.meta.url), 'utf8'));
const injection = JSON.parse(await readFile(new URL('../../../../tests/fixtures/chat/failure-injection.json', import.meta.url), 'utf8'));

function createAdapter(accountId, overrides = {}) {
  return new MockChannelAdapter({ account_id: accountId, groups, messages, ...overrides });
}

test('offline fixture has exactly three groups across two accounts', async () => {
  assert.equal(groups.length, 3);
  assert.equal(new Set(groups.map(({ account_id }) => account_id)).size, 2);

  const first = createAdapter('mock-account-1');
  const second = createAdapter('mock-account-2');
  assert.equal((await first.connect({ account_id: 'mock-account-1', command_id: 'connect-1' })).ok, true);
  assert.equal((await second.connect({ account_id: 'mock-account-2', command_id: 'connect-2' })).ok, true);

  const firstGroups = await first.listGroups({ account_id: 'mock-account-1', command_id: 'groups-1' });
  const secondGroups = await second.listGroups({ account_id: 'mock-account-2', command_id: 'groups-2' });
  assert.equal(firstGroups.ok, true);
  assert.equal(secondGroups.ok, true);
  if (firstGroups.ok && secondGroups.ok) {
    assert.equal(firstGroups.data.groups.length, 2);
    assert.equal(secondGroups.data.groups.length, 1);
    assert.equal(firstGroups.command_id, 'groups-1');
    assert.equal(secondGroups.command_id, 'groups-2');
  }
});

test('subscription delivers normalized fixture events and preserves duplicate event identity', async () => {
  const scenario = injection.scenarios.find(({ name }) => name === 'duplicate-inbound-delivery');
  const adapter = createAdapter('mock-account-1');
  await adapter.connect({ account_id: 'mock-account-1', command_id: 'connect' });
  const received = [];
  const subscribed = await adapter.subscribe(
    { account_id: 'mock-account-1', command_id: 'subscribe', group_ids: ['mock-group-deals'] },
    (event) => received.push(event)
  );
  assert.equal(subscribed.ok, true);

  const fixtureMessage = messages.find(({ message_id }) => message_id === 'fixture-message-001');
  const deliveries = await adapter.emitMessage(fixtureMessage, scenario.deliveries);
  assert.equal(deliveries, scenario.deliveries);
  assert.equal(received.length, scenario.deliveries);
  assert.equal(received[0].event_type, 'MESSAGE_RECEIVED');
  assert.equal(received[0].event_id === received[1].event_id, scenario.expected_same_event_id);
  assert.equal(received[0].thread_id, received[1].thread_id);
  assert.equal(received[0].payload.group_id, 'mock-group-deals');
});

test('send returns an ACK and disconnect stops subscriptions and future sends', async () => {
  const adapter = createAdapter('mock-account-1');
  await adapter.connect({ account_id: 'mock-account-1', command_id: 'connect' });
  const ack = await adapter.send({
    account_id: 'mock-account-1',
    command_id: 'send-1',
    group_id: 'mock-group-deals',
    thread_id: 'thread:MOCK:mock-account-1:deals-thread',
    text: 'Offline mock outbound message',
    idempotency_key: 'send-key-1',
  });
  assert.equal(ack.ok, true);
  assert.equal(ack.command_id, 'send-1');
  assert.equal(adapter.sentMessages.length, 1);

  let deliveredAfterDisconnect = 0;
  await adapter.subscribe({ account_id: 'mock-account-1', command_id: 'subscribe' }, () => {
    deliveredAfterDisconnect += 1;
  });
  await adapter.disconnect({ account_id: 'mock-account-1', command_id: 'disconnect' });
  const fixtureMessage = messages.find(({ message_id }) => message_id === 'fixture-message-001');
  assert.equal(await adapter.emitMessage(fixtureMessage), 0);
  const failedSend = await adapter.send({
    account_id: 'mock-account-1',
    command_id: 'send-disconnected',
    group_id: 'mock-group-deals',
    thread_id: 'thread-01',
    text: 'must not send',
    idempotency_key: 'send-key-disconnected',
  });
  assert.equal(failedSend.ok, false);
  assert.equal(deliveredAfterDisconnect, 0);
  assert.equal(adapter.sentMessages.length, 1);
});
