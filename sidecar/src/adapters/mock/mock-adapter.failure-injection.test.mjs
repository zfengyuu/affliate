import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { MockChannelAdapter } from './mock-adapter.ts';

const groups = JSON.parse(await readFile(new URL('../../../../tests/fixtures/chat/groups.json', import.meta.url), 'utf8'));
const messages = JSON.parse(await readFile(new URL('../../../../tests/fixtures/chat/messages.json', import.meta.url), 'utf8'));
const injection = JSON.parse(await readFile(new URL('../../../../tests/fixtures/chat/failure-injection.json', import.meta.url), 'utf8'));

function createAdapter(options = {}) {
  return new MockChannelAdapter({ account_id: 'mock-account-1', groups, messages, ...options });
}

async function connect(adapter) {
  const result = await adapter.connect({ account_id: 'mock-account-1', command_id: 'connect' });
  assert.equal(result.ok, true);
}

function send(adapter, commandId, idempotencyKey = 'send-key') {
  return adapter.send({
    account_id: 'mock-account-1',
    command_id: commandId,
    group_id: 'mock-group-deals',
    thread_id: 'thread:MOCK:mock-account-1:deals-thread',
    text: 'Failure injection message',
    idempotency_key: idempotencyKey,
  });
}

test('failure injection: definite failure occurs before accepting a message', async () => {
  const scenario = injection.scenarios.find(({ name }) => name === 'definite-send-failure');
  const adapter = createAdapter({ send_faults: [scenario.fault] });
  await connect(adapter);

  const result = await send(adapter, 'send-fail');
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.retry.disposition, scenario.expected_disposition);
  assert.equal(adapter.sentMessages.length, scenario.expected_outbound_count);
});

test('failure injection: ambiguous result records one accepted message and same-key retry deduplicates', async () => {
  const scenario = injection.scenarios.find(({ name }) => name === 'ambiguous-send-result');
  const adapter = createAdapter({ send_faults: [scenario.fault] });
  await connect(adapter);

  const uncertain = await send(adapter, 'send-unknown');
  assert.equal(uncertain.ok, false);
  if (!uncertain.ok) assert.equal(uncertain.error.retry.disposition, scenario.expected_disposition);
  assert.equal(adapter.sentMessages.length, scenario.expected_outbound_count);

  const reconciled = await send(adapter, 'send-reconcile');
  assert.equal(reconciled.ok, true);
  if (uncertain.ok === false && reconciled.ok) {
    assert.equal(reconciled.data.message_id, adapter.sentMessages[0].message_id);
  }
  assert.equal(adapter.sentMessages.length, 1);
});

test('failure injection: disconnect before dispatch returns a definite failure', async () => {
  const scenario = injection.scenarios.find(({ name }) => name === 'disconnect-before-send');
  const adapter = createAdapter();

  const result = await send(adapter, 'send-offline');
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.retry.disposition, scenario.expected_disposition);
  assert.equal(adapter.sentMessages.length, scenario.expected_outbound_count);
});

test('failure injection: disconnect during in-flight ACK produces an ambiguous outcome', async () => {
  const scenario = injection.scenarios.find(({ name }) => name === 'disconnect-while-send-ack-is-in-flight');
  let releaseAck;
  let signalAccepted;
  const ackGate = new Promise((resolve) => {
    releaseAck = resolve;
  });
  const accepted = new Promise((resolve) => {
    signalAccepted = resolve;
  });
  const adapter = createAdapter({
    before_send_ack: async () => {
      signalAccepted();
      await ackGate;
    },
  });
  await connect(adapter);

  const sending = send(adapter, 'send-race');
  await accepted;
  assert.equal(adapter.sentMessages.length, scenario.expected_outbound_count);
  await adapter.disconnect({ account_id: 'mock-account-1', command_id: 'disconnect-race' });
  releaseAck();

  const result = await sending;
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.retry.disposition, scenario.expected_disposition);
  assert.equal(adapter.sentMessages.length, 1);
});

test('offline guarantee: mock adapter contains no network primitives or client imports', async () => {
  const source = await readFile(new URL('./mock-adapter.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\bfetch\s*\(|new\s+WebSocket|XMLHttpRequest/);
  assert.doesNotMatch(source, /from\s+['"]node:(?:http|https|net|tls)['"]|from\s+['"](?:axios|got|undici|superagent)['"]/);
});
