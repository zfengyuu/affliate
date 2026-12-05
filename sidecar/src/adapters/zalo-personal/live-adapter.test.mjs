import assert from "node:assert/strict";
import test from "node:test";
import { ZaloPersonalAdapter } from "./live-adapter.ts";

test("keeps the live adapter disabled without constructing the Zalo client", async () => {
  let clientCreations = 0;
  const adapter = new ZaloPersonalAdapter({
    accountId: "local-zalo-test",
    enabled: false,
    createClient() {
      clientCreations += 1;
      throw new Error("The disabled connector must not create a client.");
    },
  });

  await assert.rejects(adapter.beginLogin(new AbortController().signal), {
    code: "FEATURE_DISABLED",
  });
  assert.equal(clientCreations, 0);

  adapter.engageKillSwitch();
  await assert.rejects(adapter.beginLogin(new AbortController().signal), {
    code: "KILL_SWITCH_ACTIVE",
  });
  await adapter.disconnect({
    account_id: "local-zalo-test",
    command_id: "disconnect-test",
  });
  await assert.rejects(adapter.beginLogin(new AbortController().signal), {
    code: "KILL_SWITCH_ACTIVE",
  });

  adapter.releaseKillSwitch();
  await assert.rejects(adapter.beginLogin(new AbortController().signal), {
    code: "FEATURE_DISABLED",
  });
  assert.equal(clientCreations, 0);
});

const request = { account_id: "local-zalo-test", command_id: "fixture" };
const expectedUserId = "123456789";
const abortSignal = () => new AbortController().signal;

function localHarness() {
  const attempts = [];
  const calls = { stopped: 0, starts: 0, lookup: 0, sends: 0 };
  const handlers = new Set();
  const api = (userId) => ({
    async sendMessage() {
      calls.sends += 1;
      return { message: { msgId: 1 } };
    },
    getOwnId() {
      calls.lookup += 1;
      return userId;
    },
    listener: {
      on(_event, handler) {
        handlers.add(handler);
      },
      off(_event, handler) {
        handlers.delete(handler);
      },
      start() {
        calls.starts += 1;
      },
      stop() {
        calls.stopped += 1;
      },
    },
  });
  const adapter = new ZaloPersonalAdapter({
    accountId: request.account_id,
    enabled: true,
    createClient: () => ({
      loginQR(_options, onEvent) {
        return new Promise((resolve) => attempts.push({ resolve, onEvent }));
      },
    }),
  });
  return { adapter, api, attempts, calls, handlers };
}

function fixtureGroupMessage() {
  return {
    type: 1,
    threadId: "fixture-group",
    isSelf: false,
    data: {
      content: "Fixture only",
      msgId: "1",
      uidFrom: "2",
      ts: "2026-12-05",
    },
  };
}

test("requires a preconfigured identity and never attaches a mismatched fake login", async () => {
  const { adapter, api, attempts, calls } = localHarness();
  await assert.rejects(adapter.beginLogin(abortSignal()), {
    code: "ZALO_IDENTITY_REQUIRED",
  });
  assert.equal(attempts.length, 0);
  assert.throws(() => adapter.setExpectedUserId("invalid number"));
  adapter.setExpectedUserId(expectedUserId);
  assert.throws(
    () => adapter.setExpectedUserId("234"),
    /ZALO_IDENTITY_MISMATCH/,
  );

  const login = await adapter.beginLogin(abortSignal());
  const approval = login.waitForApproval(abortSignal());
  attempts[0].resolve(api("234"));
  await assert.rejects(approval, { code: "ZALO_IDENTITY_MISMATCH" });
  assert.equal(calls.lookup, 1);
  assert.equal(calls.stopped, 1);
  assert.equal((await adapter.health(request)).data.status, "DISCONNECTED");

  const next = await adapter.beginLogin(abortSignal());
  const retry = next.waitForApproval(abortSignal());
  attempts[1].resolve(api(expectedUserId));
  await retry;
  assert.equal((await adapter.health(request)).data.status, "ONLINE");
  assert.equal((await adapter.beginLogin(abortSignal())).kind, "CONNECTED");
  await adapter.disconnect(request);
});

test("SDK expiry invalidates the attempt before abort and discards late success", async () => {
  const { adapter, api, attempts, calls } = localHarness();
  adapter.setExpectedUserId(expectedUserId);
  const login = await adapter.beginLogin(abortSignal());
  const approval = login.waitForApproval(abortSignal());
  let aborts = 0;
  attempts[0].onEvent({
    type: 1,
    data: null,
    actions: {
      abort: () => {
        aborts += 1;
        attempts[0].resolve(api(expectedUserId));
      },
    },
  });
  await assert.rejects(approval, { code: "QR_EXPIRED" });
  assert.equal(aborts, 1);
  assert.equal(calls.lookup, 0);
  assert.equal(calls.stopped, 1);
  assert.equal((await adapter.health(request)).data.status, "DISCONNECTED");

  const retry = await adapter.beginLogin(abortSignal());
  const next = retry.waitForApproval(abortSignal());
  attempts[1].resolve(api(expectedUserId));
  await next;
  assert.equal((await adapter.health(request)).data.status, "ONLINE");
  await adapter.disconnect(request);
});

test("local deadline expires without a provider callback and prevents a late session", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const { adapter, attempts, api, calls } = localHarness();
  adapter.setExpectedUserId(expectedUserId);
  const attempt = await adapter.beginLogin(abortSignal());
  const approval = attempt.waitForApproval(abortSignal());
  t.mock.timers.tick(100_001);
  await assert.rejects(approval, { code: "QR_EXPIRED" });
  attempts[0].resolve(api(expectedUserId));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.stopped, 1);
  assert.equal(calls.lookup, 0);
  assert.equal((await adapter.health(request)).data.status, "DISCONNECTED");
});

test("pause invalidates pending login even if a matching session arrives after release", async () => {
  const { adapter, attempts, api, calls } = localHarness();
  adapter.setExpectedUserId(expectedUserId);
  const attempt = await adapter.beginLogin(abortSignal());
  const approval = attempt.waitForApproval(abortSignal());
  adapter.engageKillSwitch();
  await assert.rejects(approval, { code: "CANCELLED" });
  await assert.rejects(adapter.beginLogin(abortSignal()), {
    code: "KILL_SWITCH_ACTIVE",
  });
  adapter.releaseKillSwitch();

  const retry = await adapter.beginLogin(abortSignal());
  const next = retry.waitForApproval(abortSignal());
  attempts[0].resolve(api(expectedUserId));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.stopped, 1);
  assert.equal((await adapter.health(request)).data.status, "DISCONNECTED");
  attempts[1].resolve(api(expectedUserId));
  await next;
  assert.equal((await adapter.health(request)).data.status, "ONLINE");
  await adapter.disconnect(request);
});

test("listener drops a revoked grant immediately and checks the deadline on each event", async (t) => {
  const now = new Date("2026-12-05T00:00:00Z");
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
  const { adapter, attempts, api, handlers } = localHarness();
  adapter.setExpectedUserId(expectedUserId);
  const attempt = await adapter.beginLogin(abortSignal());
  const approval = attempt.waitForApproval(abortSignal());
  attempts[0].resolve(api(expectedUserId));
  await approval;

  const grant = {
    group_id: "fixture-group",
    expires_at: new Date(+now + 2000).toISOString(),
  };
  adapter.setAuthorizedSourceGroups([grant]);
  const events = [];
  assert.equal(
    (await adapter.subscribe(request, (event) => events.push(event))).ok,
    true,
  );
  const [emit] = handlers;
  emit(fixtureGroupMessage());
  adapter.setAuthorizedSourceGroups([]);
  emit(fixtureGroupMessage());
  assert.equal(events.length, 1);

  adapter.setAuthorizedSourceGroups([grant]);
  emit(fixtureGroupMessage());
  t.mock.timers.tick(2001);
  emit(fixtureGroupMessage());
  assert.equal(events.length, 2);
  await adapter.disconnect(request);
});

test("Zalo send checks the current admission deadline and identity before calling a fake SDK", async (t) => {
  t.mock.timers.enable({
    apis: ["Date", "setTimeout"],
    now: 1_800_000_000_000,
  });
  const { adapter, api, attempts, calls } = localHarness();
  adapter.setExpectedUserId(expectedUserId);
  const login = await adapter.beginLogin(abortSignal());
  const approval = login.waitForApproval(abortSignal());
  attempts[0].resolve(api(expectedUserId));
  await approval;
  const send = {
    ...request,
    group_id: "fixture-group",
    thread_id: "fixture-thread",
    text: "Local fixture",
    idempotency_key: "fixture-send",
  };
  async function reject(input) {
    const ack = await adapter.send(input);
    assert.equal(ack.ok, false);
    assert.equal(ack.error.code, "ZALO_SEND_NOT_AUTHORIZED");
  }
  await reject(send);
  const auth = {
    expected_user_id: expectedUserId,
    not_after_ms: Date.now() + 750,
  };
  await reject({
    ...send,
    zalo_authorization: { ...auth, expected_user_id: "99999" },
  });
  await reject({
    ...send,
    zalo_authorization: { ...auth, not_after_ms: Date.now() + 10_000 },
  });
  const queued = { ...send, zalo_authorization: auth };
  t.mock.timers.tick(750);
  await reject(queued);
  assert.equal(calls.sends, 0);
  const current = {
    ...send,
    zalo_authorization: { ...auth, not_after_ms: Date.now() + 250 },
  };
  assert.equal((await adapter.send(current)).ok, true);
  assert.equal(calls.sends, 1);
  t.mock.timers.tick(250);
  await reject(current);
  assert.equal(calls.sends, 1);
  await adapter.disconnect(request);
});
