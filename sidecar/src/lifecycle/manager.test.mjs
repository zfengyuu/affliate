import assert from "node:assert/strict";
import test from "node:test";
import { ConnectionLifecycleManager, LifecycleFailure } from "./manager.ts";

const immediateSleep = async () => undefined;

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function fixtureDriver(overrides = {}) {
  const calls = { connect: 0, listen: 0, disconnect: 0 };
  const driver = {
    async connect() {
      calls.connect += 1;
      return { kind: "CONNECTED" };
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

test("connect and listen are separate states; concurrent listen requests start only one listener", async () => {
  const { driver, calls } = fixtureDriver();
  const manager = new ConnectionLifecycleManager({
    resolveDriver: () => driver,
    sleep: immediateSleep,
  });

  const connected = await manager.connect("account-1", "MOCK", "connect-1");
  assert.equal(connected.state, "CONNECTED");
  assert.equal(connected.connected, true);
  assert.equal(connected.listening, false);

  const [first, second] = await Promise.all([
    manager.startListening("account-1", "MOCK", "listen-1"),
    manager.startListening("account-1", "MOCK", "listen-2"),
  ]);
  assert.equal(first.state, "LISTENING");
  assert.equal(first.connected, true);
  assert.equal(first.listening, true);
  assert.equal(second.state, "LISTENING");
  assert.equal(calls.connect, 1);
  assert.equal(calls.listen, 1);
});

test(
  "fake Zalo listeners run independently and reject foreign and retired events",
  { timeout: 2_000 },
  async () => {
    const aStarted = deferred();
    const allowA = deferred();
    const received = [];
    const channel = "ZALO_PERSONAL";
    const a = "zalo-a";
    const b = "zalo-b";
    const fixtures = new Map(
      [a, b].map((accountId) => {
        const listeners = [];
        let active = false;
        const fixture = fixtureDriver({
          async startListening(input) {
            assert.equal(input.accountId, accountId);
            assert.equal(
              active,
              false,
              "the previous listener must have stopped",
            );
            active = true;
            listeners.push(input.onEvent);
            if (accountId === a && listeners.length === 1) {
              aStarted.resolve();
              await allowA.promise;
            }
          },
          async disconnect(input) {
            assert.equal(input.accountId, accountId);
            fixture.calls.disconnect += 1;
            active = false;
          },
        });
        return [accountId, { ...fixture, listeners }];
      }),
    );
    const manager = new ConnectionLifecycleManager({
      resolveDriver: (accountId) => fixtures.get(accountId)?.driver,
      onEvent: (event) => {
        received.push(event.account_id);
      },
    });

    await Promise.all([
      manager.connect(a, channel, "connect-a"),
      manager.connect(b, channel, "connect-b"),
    ]);
    const initial = manager.startListening(a, channel, "start-a");
    await aStarted.promise;
    const duplicate = manager.startListening(a, channel, "start-a-again");
    assert.equal(
      (await manager.startListening(b, channel, "start-b")).state,
      "LISTENING",
    );
    allowA.resolve();
    assert.equal((await initial).state, "LISTENING");
    assert.equal((await duplicate).state, "LISTENING");
    const fixtureA = fixtures.get(a);
    const fixtureB = fixtures.get(b);
    const originalA = fixtureA.listeners[0];
    const originalB = fixtureB.listeners[0];
    assert.equal(fixtureA.listeners.length, 1);
    assert.throws(() => originalA({ account_id: b, channel }), {
      code: "ACCOUNT_SCOPE_MISMATCH",
    });
    assert.throws(() => originalA({ account_id: a, channel: "MOCK" }), {
      code: "ACCOUNT_SCOPE_MISMATCH",
    });
    originalA({ account_id: a, channel });

    const restarted = await Promise.all([
      manager.reconnect(a, channel, "restart-a"),
      manager.reconnect(a, channel, "restart-a-again"),
    ]);
    assert.deepEqual(
      restarted.map(({ state }) => state),
      ["LISTENING", "LISTENING"],
    );
    assert.equal(fixtureA.listeners.length, 2);
    assert.equal(fixtureB.listeners.length, 1);
    assert.throws(() => originalA({ account_id: a, channel }), {
      code: "CANCELLED",
    });
    fixtureA.listeners[1]({ account_id: a, channel });
    await Promise.all([
      manager.disconnect(a, channel, "stop-a"),
      manager.disconnect(a, channel, "stop-a-again"),
    ]);
    assert.equal(
      fixtureA.calls.disconnect,
      2,
      "one disconnect for restart and one for stop",
    );
    assert.equal(fixtureB.calls.disconnect, 0);
    assert.equal(manager.getConnectionState(a, channel).state, "DISCONNECTED");
    assert.equal(manager.getConnectionState(b, channel).state, "LISTENING");
    assert.throws(() => fixtureA.listeners[1]({ account_id: a, channel }), {
      code: "CANCELLED",
    });
    originalB({ account_id: b, channel });
    assert.deepEqual(received, [a, a, b]);
    await manager.stopAll();
  },
);

test("a lifecycle driver that is already bound cannot be reused by another account", async () => {
  const { driver, calls } = fixtureDriver();
  const manager = new ConnectionLifecycleManager({
    resolveDriver: () => driver,
  });
  assert.equal(
    (await manager.connect("account-a", "MOCK", "connect-a")).state,
    "CONNECTED",
  );
  const foreign = await manager.connect("account-b", "MOCK", "connect-b");
  assert.equal(foreign.lastError.code, "ACCOUNT_SCOPE_MISMATCH");
  assert.equal(calls.connect, 1);
  assert.equal(
    manager.getConnectionState("account-a", "MOCK").state,
    "CONNECTED",
  );
});

test("only a resolved driver binds the account to a channel", async () => {
  const { driver } = fixtureDriver();
  const manager = new ConnectionLifecycleManager({
    resolveDriver: (_accountId, channel) =>
      channel === "MOCK" ? driver : undefined,
  });
  const accountId = "account-a";
  assert.equal(
    manager.getConnectionState(accountId, "ZALO_PERSONAL").state,
    "DISCONNECTED",
  );
  assert.equal(
    (await manager.startListening(accountId, "ZALO_PERSONAL", "listen-wrong"))
      .lastError.code,
    "NOT_CONNECTED",
  );
  const failed = await manager.connect(
    accountId,
    "ZALO_PERSONAL",
    "connect-wrong",
  );
  assert.equal(failed.lastError.code, "CONNECTOR_UNAVAILABLE");
  assert.equal(
    manager.getConnectionState(accountId, "ZALO_PERSONAL").lastError.code,
    "CONNECTOR_UNAVAILABLE",
  );
  assert.equal(
    (await manager.connect(accountId, "MOCK", "connect-right")).state,
    "CONNECTED",
  );
  assert.throws(() => manager.getConnectionState(accountId, "ZALO_PERSONAL"), {
    code: "CHANNEL_MISMATCH",
  });
});

test("expired QR becomes actionable DEGRADED state and reconnect recovers", async () => {
  let connectAttempts = 0;
  const { driver } = fixtureDriver({
    async connect() {
      connectAttempts += 1;
      if (connectAttempts === 1) {
        return {
          kind: "QR_WAIT",
          expiresAt: new Date(Date.now() - 1_000).toISOString(),
          waitForApproval: async () => undefined,
        };
      }
      return { kind: "CONNECTED" };
    },
  });
  const manager = new ConnectionLifecycleManager({
    resolveDriver: () => driver,
    sleep: immediateSleep,
  });

  const pairing = await manager.connect("account-qr", "MOCK", "connect-qr");
  assert.equal(pairing.state, "QR_WAIT");
  await new Promise((resolve) => setImmediate(resolve));
  const expired = manager.getConnectionState("account-qr", "MOCK");
  assert.equal(expired.state, "DEGRADED");
  assert.equal(expired.lastError.code, "QR_EXPIRED");
  assert.match(expired.lastError.action, /fresh QR/i);
  assert.equal(expired.connected, false);

  const reconnected = await manager.reconnect(
    "account-qr",
    "MOCK",
    "reconnect-qr",
  );
  assert.equal(reconnected.state, "CONNECTED");
  assert.equal(reconnected.connected, true);
  assert.equal(reconnected.lastError, null);
  assert.equal(connectAttempts, 2);
});

test("connection retry count is bounded and surfaced with next action", async () => {
  const { driver, calls } = fixtureDriver({
    async connect() {
      calls.connect += 1;
      throw new LifecycleFailure(
        "TEMPORARY",
        "Unavailable.",
        "Check the connection and retry.",
        { retryable: true },
      );
    },
  });
  const manager = new ConnectionLifecycleManager({
    resolveDriver: () => driver,
    maxAttempts: 3,
    retryDelayMs: 0,
    sleep: immediateSleep,
  });

  const result = await manager.connect(
    "account-retry",
    "MOCK",
    "connect-retry",
  );
  assert.equal(result.state, "DEGRADED");
  assert.equal(result.attempt, 3);
  assert.equal(result.retryLimit, 3);
  assert.equal(result.lastError.code, "TEMPORARY");
  assert.equal(result.lastError.retryable, true);
  assert.equal(result.lastError.action, "Check the connection and retry.");
  assert.equal(calls.connect, 3);
});

test("explicit disconnect waits for and terminates the listener", async () => {
  const { driver, calls } = fixtureDriver();
  const manager = new ConnectionLifecycleManager({
    resolveDriver: () => driver,
    sleep: immediateSleep,
  });
  await manager.connect("account-stop", "MOCK", "connect-stop");
  await manager.startListening("account-stop", "MOCK", "listen-stop");

  const disconnected = await manager.disconnect(
    "account-stop",
    "MOCK",
    "disconnect-stop",
  );
  assert.equal(disconnected.state, "DISCONNECTED");
  assert.equal(disconnected.connected, false);
  assert.equal(disconnected.listening, false);
  assert.equal(calls.disconnect, 1);
});

test("startListening waits for an in-flight reconnect before attaching", async () => {
  const disconnectEntered = deferred();
  const releaseDisconnect = deferred();
  const { driver, calls } = fixtureDriver({
    async disconnect() {
      calls.disconnect += 1;
      disconnectEntered.resolve();
      await releaseDisconnect.promise;
    },
  });
  const manager = new ConnectionLifecycleManager({
    resolveDriver: () => driver,
    sleep: immediateSleep,
  });
  await manager.connect("account-reconnect-race", "MOCK", "connect-race");

  const reconnecting = manager.reconnect(
    "account-reconnect-race",
    "MOCK",
    "reconnect-race",
  );
  await disconnectEntered.promise;
  const listening = manager.startListening(
    "account-reconnect-race",
    "MOCK",
    "listen-during-reconnect",
  );
  assert.equal(
    calls.listen,
    0,
    "listener must not start while reconnect is disconnecting",
  );

  releaseDisconnect.resolve();
  const [reconnected, listeningResult] = await Promise.all([
    reconnecting,
    listening,
  ]);
  assert.equal(reconnected.state, "CONNECTED");
  assert.equal(listeningResult.state, "LISTENING");
  assert.equal(listeningResult.connected, true);
  assert.equal(listeningResult.listening, true);
  assert.equal(calls.connect, 2);
  assert.equal(calls.listen, 1);
  assert.equal(calls.disconnect, 1);
});

test("reconnect restores a listener whose initial subscription is still in flight", async () => {
  const listenEntered = deferred();
  const releaseFirstListen = deferred();
  let activeListeners = 0;
  const { driver, calls } = fixtureDriver({
    async startListening() {
      calls.listen += 1;
      if (calls.listen === 1) {
        listenEntered.resolve();
        await releaseFirstListen.promise;
      }
      activeListeners += 1;
    },
    async disconnect() {
      calls.disconnect += 1;
      activeListeners = 0;
    },
  });
  const manager = new ConnectionLifecycleManager({
    resolveDriver: () => driver,
    sleep: immediateSleep,
  });
  await manager.connect(
    "account-pending-listen",
    "MOCK",
    "connect-pending-listen",
  );
  const initialListen = manager.startListening(
    "account-pending-listen",
    "MOCK",
    "listen-pending",
  );
  await listenEntered.promise;

  const reconnecting = manager.reconnect(
    "account-pending-listen",
    "MOCK",
    "reconnect-pending",
  );
  releaseFirstListen.resolve();
  await initialListen;
  const result = await reconnecting;

  assert.equal(result.state, "LISTENING");
  assert.equal(result.connected, true);
  assert.equal(result.listening, true);
  assert.equal(
    calls.listen,
    2,
    "reconnect should restore the pending listener request",
  );
  assert.equal(activeListeners, 1);
});

test("shutdown reaches STOPPED only after the listener disconnect succeeds", async () => {
  const { driver, calls } = fixtureDriver();
  const manager = new ConnectionLifecycleManager({
    resolveDriver: () => driver,
    sleep: immediateSleep,
  });
  await manager.connect("account-shutdown", "MOCK", "connect-shutdown");
  await manager.startListening("account-shutdown", "MOCK", "listen-shutdown");

  await manager.stopAll("stop-shutdown");
  const stopped = manager.getConnectionState("account-shutdown", "MOCK");
  assert.equal(stopped.state, "STOPPED");
  assert.equal(stopped.connected, false);
  assert.equal(stopped.listening, false);
  assert.equal(calls.disconnect, 1);
  assert.equal(
    (await manager.connect("account-shutdown", "MOCK", "reconnect-stopped"))
      .state,
    "STOPPED",
  );
});

test("failed disconnect does not claim the listener has stopped", async () => {
  const { driver } = fixtureDriver({
    async disconnect() {
      throw new LifecycleFailure(
        "DISCONNECT_FAILED",
        "Failure details stay internal.",
        "Retry disconnect.",
      );
    },
  });
  const manager = new ConnectionLifecycleManager({
    resolveDriver: () => driver,
    sleep: immediateSleep,
  });
  await manager.connect(
    "account-disconnect-error",
    "MOCK",
    "connect-disconnect-error",
  );
  await manager.startListening(
    "account-disconnect-error",
    "MOCK",
    "listen-disconnect-error",
  );

  const failed = await manager.disconnect(
    "account-disconnect-error",
    "MOCK",
    "disconnect-error",
  );
  assert.equal(failed.state, "DEGRADED");
  assert.equal(failed.connected, true);
  assert.equal(failed.listening, true);
  assert.equal(failed.lastError.code, "DISCONNECT_FAILED");
  assert.notEqual(failed.lastError.message, "Failure details stay internal.");
  assert.match(failed.lastError.action, /listener may still be active/i);
});

test("unknown connector yields a user-visible actionable failure without retrying", async () => {
  const manager = new ConnectionLifecycleManager({
    resolveDriver: () => undefined,
    sleep: immediateSleep,
  });
  const result = await manager.connect(
    "account-unsupported",
    "ZALO_PERSONAL",
    "connect-unsupported",
  );
  assert.equal(result.state, "DEGRADED");
  assert.equal(result.attempt, 1);
  assert.equal(result.lastError.code, "CONNECTOR_UNAVAILABLE");
  assert.match(result.lastError.action, /MOCK/);
});
