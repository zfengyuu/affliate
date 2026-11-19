import assert from 'node:assert/strict';
import test from 'node:test';
import { ConnectionLifecycleManager, LifecycleFailure } from './manager.ts';

const immediateSleep = async () => undefined;

function fixtureDriver(overrides = {}) {
  const calls = { connect: 0, listen: 0, disconnect: 0 };
  const driver = {
    async connect() {
      calls.connect += 1;
      return { kind: 'CONNECTED' };
    },
    async startListening() {
      calls.listen += 1;
    },
    async disconnect() {
      calls.disconnect += 1;
    },
    ...overrides,
  };
  return { driver, calls };
}

test('connect and listen are separate states; concurrent listen requests start only one listener', async () => {
  const { driver, calls } = fixtureDriver();
  const manager = new ConnectionLifecycleManager({
    resolveDriver: () => driver,
    sleep: immediateSleep,
  });

  const connected = await manager.connect('account-1', 'MOCK', 'connect-1');
  assert.equal(connected.state, 'CONNECTED');
  assert.equal(connected.connected, true);
  assert.equal(connected.listening, false);

  const [first, second] = await Promise.all([
    manager.startListening('account-1', 'MOCK', 'listen-1'),
    manager.startListening('account-1', 'MOCK', 'listen-2'),
  ]);
  assert.equal(first.state, 'LISTENING');
  assert.equal(first.connected, true);
  assert.equal(first.listening, true);
  assert.equal(second.state, 'LISTENING');
  assert.equal(calls.connect, 1);
  assert.equal(calls.listen, 1);
});

test('expired QR becomes actionable DEGRADED state and reconnect recovers', async () => {
  let connectAttempts = 0;
  const { driver } = fixtureDriver({
    async connect() {
      connectAttempts += 1;
      if (connectAttempts === 1) {
        return {
          kind: 'QR_WAIT',
          expiresAt: new Date(Date.now() - 1_000).toISOString(),
          waitForApproval: async () => undefined,
        };
      }
      return { kind: 'CONNECTED' };
    },
  });
  const manager = new ConnectionLifecycleManager({
    resolveDriver: () => driver,
    sleep: immediateSleep,
  });

  const expired = await manager.connect('account-qr', 'MOCK', 'connect-qr');
  assert.equal(expired.state, 'DEGRADED');
  assert.equal(expired.lastError.code, 'QR_EXPIRED');
  assert.match(expired.lastError.action, /fresh QR/i);
  assert.equal(expired.connected, false);

  const reconnected = await manager.reconnect('account-qr', 'MOCK', 'reconnect-qr');
  assert.equal(reconnected.state, 'CONNECTED');
  assert.equal(reconnected.connected, true);
  assert.equal(reconnected.lastError, null);
  assert.equal(connectAttempts, 2);
});

test('connection retry count is bounded and surfaced with next action', async () => {
  const { driver, calls } = fixtureDriver({
    async connect() {
      calls.connect += 1;
      throw new LifecycleFailure('TEMPORARY', 'Unavailable.', 'Check the connection and retry.', { retryable: true });
    },
  });
  const manager = new ConnectionLifecycleManager({
    resolveDriver: () => driver,
    maxAttempts: 3,
    retryDelayMs: 0,
    sleep: immediateSleep,
  });

  const result = await manager.connect('account-retry', 'MOCK', 'connect-retry');
  assert.equal(result.state, 'DEGRADED');
  assert.equal(result.attempt, 3);
  assert.equal(result.retryLimit, 3);
  assert.equal(result.lastError.code, 'TEMPORARY');
  assert.equal(result.lastError.retryable, true);
  assert.equal(result.lastError.action, 'Check the connection and retry.');
  assert.equal(calls.connect, 3);
});

test('explicit disconnect waits for and terminates the listener', async () => {
  const { driver, calls } = fixtureDriver();
  const manager = new ConnectionLifecycleManager({ resolveDriver: () => driver, sleep: immediateSleep });
  await manager.connect('account-stop', 'MOCK', 'connect-stop');
  await manager.startListening('account-stop', 'MOCK', 'listen-stop');

  const disconnected = await manager.disconnect('account-stop', 'MOCK', 'disconnect-stop');
  assert.equal(disconnected.state, 'DISCONNECTED');
  assert.equal(disconnected.connected, false);
  assert.equal(disconnected.listening, false);
  assert.equal(calls.disconnect, 1);
});

test('shutdown reaches STOPPED only after the listener disconnect succeeds', async () => {
  const { driver, calls } = fixtureDriver();
  const manager = new ConnectionLifecycleManager({ resolveDriver: () => driver, sleep: immediateSleep });
  await manager.connect('account-shutdown', 'MOCK', 'connect-shutdown');
  await manager.startListening('account-shutdown', 'MOCK', 'listen-shutdown');

  await manager.stopAll('stop-shutdown');
  const stopped = manager.getConnectionState('account-shutdown', 'MOCK');
  assert.equal(stopped.state, 'STOPPED');
  assert.equal(stopped.connected, false);
  assert.equal(stopped.listening, false);
  assert.equal(calls.disconnect, 1);
  assert.equal((await manager.connect('account-shutdown', 'MOCK', 'reconnect-stopped')).state, 'STOPPED');
});

test('failed disconnect does not claim the listener has stopped', async () => {
  const { driver } = fixtureDriver({
    async disconnect() {
      throw new LifecycleFailure('DISCONNECT_FAILED', 'Failure details stay internal.', 'Retry disconnect.');
    },
  });
  const manager = new ConnectionLifecycleManager({ resolveDriver: () => driver, sleep: immediateSleep });
  await manager.connect('account-disconnect-error', 'MOCK', 'connect-disconnect-error');
  await manager.startListening('account-disconnect-error', 'MOCK', 'listen-disconnect-error');

  const failed = await manager.disconnect('account-disconnect-error', 'MOCK', 'disconnect-error');
  assert.equal(failed.state, 'DEGRADED');
  assert.equal(failed.connected, true);
  assert.equal(failed.listening, true);
  assert.equal(failed.lastError.code, 'DISCONNECT_FAILED');
  assert.notEqual(failed.lastError.message, 'Failure details stay internal.');
  assert.match(failed.lastError.action, /listener may still be active/i);
});

test('unknown connector yields a user-visible actionable failure without retrying', async () => {
  const manager = new ConnectionLifecycleManager({ resolveDriver: () => undefined, sleep: immediateSleep });
  const result = await manager.connect('account-unsupported', 'ZALO_PERSONAL', 'connect-unsupported');
  assert.equal(result.state, 'DEGRADED');
  assert.equal(result.attempt, 1);
  assert.equal(result.lastError.code, 'CONNECTOR_UNAVAILABLE');
  assert.match(result.lastError.action, /MOCK/);
});
