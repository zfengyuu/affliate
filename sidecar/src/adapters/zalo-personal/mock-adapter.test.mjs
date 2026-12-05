import assert from "node:assert/strict";
import test from "node:test";
import { createRpcDispatcher } from "../../transport/dispatcher.ts";
import { ZaloPersonalMockAdapter } from "./mock-adapter.ts";

const account = "fixture-account";
const otherAccount = "other-account";
const timestamp = "2026-01-01T00:00:00.000Z";
const ignoredField = "synthetic-session-marker";
const groups = [
  {
    account_id: account,
    group_id: "source",
    name: "Source",
    is_direct: false,
    session: ignoredField,
  },
  {
    account_id: account,
    group_id: "destination",
    name: "Destination",
    is_direct: false,
  },
  { account_id: account, group_id: "both", name: "Both", is_direct: false },
  {
    account_id: account,
    group_id: "unapproved",
    name: "Unapproved",
    is_direct: false,
  },
  { account_id: account, group_id: "direct", name: "Direct", is_direct: true },
  {
    account_id: otherAccount,
    group_id: "other-only",
    name: "Other",
    is_direct: false,
  },
  {
    account_id: otherAccount,
    group_id: "source",
    name: "Other source",
    is_direct: false,
  },
];

function makeAdapter(overrides = {}) {
  return new ZaloPersonalMockAdapter({
    accountId: account,
    experimentalEnabled: true,
    groups,
    sourceGroupIds: ["source", "both", "direct", "other-only"],
    destinationGroupIds: ["destination", "both", "direct", "other-only"],
    ...overrides,
  });
}

function command(commandId, accountId = account) {
  return { command_id: commandId, account_id: accountId };
}

function message(groupId = "source", accountId = account) {
  return {
    account_id: accountId,
    group_id: groupId,
    message_id: "message-1",
    sender_id: "fixture-sender",
    text: "Offline fixture",
    sent_at: timestamp,
    is_from_self: false,
    session: ignoredField,
  };
}

function outbound(groupId = "destination", commandId = "send") {
  return {
    ...command(commandId),
    group_id: groupId,
    thread_id: `thread:ZALO_PERSONAL:${account}:${groupId}`,
    text: "Offline reply",
    idempotency_key: "fixture-request",
  };
}

function expectFailure(ack, code, commandId) {
  assert.equal(ack.ok, false);
  assert.equal(ack.command_id, commandId);
  assert.equal(ack.error.code, code);
  assert.deepEqual(ack.error.retry, { disposition: "NEVER" });
}

test("defaults off and requires a boolean opt-in on the fixture adapter", async () => {
  for (const experimentalEnabled of [undefined, false, "true"]) {
    const adapter = makeAdapter({ experimentalEnabled });
    expectFailure(
      await adapter.connect(command("connect")),
      "FEATURE_DISABLED",
      "connect",
    );
    expectFailure(
      await adapter.listGroups(command("list")),
      "FEATURE_DISABLED",
      "list",
    );
    expectFailure(
      await adapter.subscribe(command("sub"), assert.fail),
      "FEATURE_DISABLED",
      "sub",
    );
    expectFailure(await adapter.send(outbound()), "FEATURE_DISABLED", "send");
    assert.equal(await adapter.emitFixtureMessage(message()), false);
    assert.equal(
      (await adapter.health(command("health"))).data.status,
      "DISCONNECTED",
    );
  }
});

test("matches the owning account and returns only explicitly authorized group data", async () => {
  const adapter = makeAdapter();
  expectFailure(
    await adapter.connect(command("wrong", otherAccount)),
    "ACCOUNT_MISMATCH",
    "wrong",
  );
  assert.equal(
    (await adapter.connect(command("connect"))).data.status,
    "ONLINE",
  );
  expectFailure(
    await adapter.listGroups(command("wrong", otherAccount)),
    "ACCOUNT_MISMATCH",
    "wrong",
  );
  expectFailure(
    await adapter.health(command("wrong", otherAccount)),
    "ACCOUNT_MISMATCH",
    "wrong",
  );
  expectFailure(
    await adapter.disconnect(command("wrong", otherAccount)),
    "ACCOUNT_MISMATCH",
    "wrong",
  );

  const listed = await adapter.listGroups(command("list"));
  assert.deepEqual(
    listed.data.groups.map(({ group_id }) => group_id),
    ["source", "destination", "both"],
  );
  assert.equal(listed.data.groups[0].name, "Source");
  assert.equal(Object.hasOwn(listed.data.groups[0], "session"), false);
  assert.equal((await adapter.health(command("health"))).data.status, "ONLINE");
});

test("separates source and destination grants and denies missing, mixed, or invalid selections", async () => {
  const adapter = makeAdapter();
  await adapter.connect(command("connect"));
  for (const groupIds of [
    [],
    null,
    "source",
    ["source", "unapproved"],
    ["destination"],
    ["direct"],
    ["other-only"],
    ["missing"],
  ]) {
    expectFailure(
      await adapter.subscribe(
        { ...command("sub"), group_ids: groupIds },
        assert.fail,
      ),
      "GROUP_NOT_AUTHORIZED",
      "sub",
    );
  }
  for (const id of [
    "source",
    "unapproved",
    "direct",
    "other-only",
    "missing",
  ]) {
    expectFailure(
      await adapter.send(outbound(id)),
      "GROUP_NOT_AUTHORIZED",
      "send",
    );
  }

  const noGrants = makeAdapter({
    sourceGroupIds: undefined,
    destinationGroupIds: undefined,
  });
  await noGrants.connect(command("connect"));
  assert.deepEqual(
    (await noGrants.listGroups(command("list"))).data.groups,
    [],
  );
  expectFailure(
    await noGrants.subscribe(command("sub"), assert.fail),
    "GROUP_NOT_AUTHORIZED",
    "sub",
  );
  expectFailure(
    await noGrants.send(outbound()),
    "GROUP_NOT_AUTHORIZED",
    "send",
  );
});

test("only emits normalized source events, with stable IDs and no session output", async (t) => {
  const loggers = ["log", "debug", "info", "warn", "error"].map((name) =>
    t.mock.method(console, name, () => {}),
  );
  const adapter = makeAdapter();
  await adapter.connect(command("connect"));
  const events = [];
  const sub = await adapter.subscribe(command("sub"), (event) =>
    events.push(event),
  );
  assert.equal(sub.ok, true);
  for (const input of [
    message("destination"),
    message("unapproved"),
    message("source", otherAccount),
  ]) {
    assert.equal(await adapter.emitFixtureMessage(input), false);
  }
  assert.equal(await adapter.emitFixtureMessage(message()), true);
  assert.equal(await adapter.emitFixtureMessage(message()), true);
  assert.equal(await adapter.emitFixtureMessage(message("both")), true);

  assert.deepEqual(events[0], events[1]);
  assert.notEqual(events[0].event_id, events[2].event_id);
  assert.equal(events[0].channel, "ZALO_PERSONAL");
  assert.equal(events[0].account_id, account);
  assert.equal(events[0].thread_id, `thread:ZALO_PERSONAL:${account}:source`);
  assert.equal(
    JSON.stringify({ sub, events, adapter }).includes(ignoredField),
    false,
  );
  for (const logger of loggers) assert.equal(logger.mock.callCount(), 0);
});

test("gives one send receipt per idempotency key and rejects cross-group reuse", async () => {
  const adapter = makeAdapter();
  await adapter.connect(command("connect"));
  expectFailure(
    await adapter.send({ ...outbound(), account_id: otherAccount }),
    "ACCOUNT_MISMATCH",
    "send",
  );
  expectFailure(
    await adapter.send({
      ...outbound(),
      thread_id: outbound("both").thread_id,
    }),
    "INVALID_MESSAGE",
    "send",
  );
  expectFailure(
    await adapter.send({ ...outbound(), text: " " }),
    "INVALID_MESSAGE",
    "send",
  );
  expectFailure(
    await adapter.send({ ...outbound(), idempotency_key: "" }),
    "INVALID_MESSAGE",
    "send",
  );

  const sent = await adapter.send(outbound());
  const retried = await adapter.send(outbound("destination", "retry"));
  assert.equal(sent.data.message_id, `zalo-personal-mock-message:${account}:1`);
  assert.equal(retried.command_id, "retry");
  assert.deepEqual(retried.data, sent.data);
  assert.equal(Object.hasOwn(sent.data, "text"), false);
  expectFailure(
    await adapter.send(outbound("both")),
    "IDEMPOTENCY_CONFLICT",
    "send",
  );
});

test("deduplicates listener start and supports stop, disconnect and restart", async () => {
  const adapter = makeAdapter();
  await adapter.connect(command("connect"));
  let delivered = 0;
  const [start, duplicate] = await Promise.all([
    adapter.subscribe(command("start"), () => {
      delivered += 1;
    }),
    adapter.subscribe(
      { ...command("duplicate"), group_ids: ["both", "source"] },
      assert.fail,
    ),
  ]);
  assert.deepEqual(duplicate.data, start.data);
  expectFailure(
    await adapter.subscribe(
      { ...command("different"), group_ids: ["both"] },
      assert.fail,
    ),
    "LISTENER_ALREADY_RUNNING",
    "different",
  );
  assert.equal(adapter.stopListening(command("wrong", otherAccount)), false);
  assert.equal(await adapter.emitFixtureMessage(message()), true);
  assert.equal(delivered, 1);
  assert.equal(adapter.stopListening(command("stop")), true);
  assert.equal(adapter.stopListening(command("stop-again")), true);
  assert.equal(await adapter.emitFixtureMessage(message()), false);

  const restarted = await adapter.subscribe(command("restart"), () => {
    delivered += 1;
  });
  assert.notEqual(restarted.data.subscription_id, start.data.subscription_id);
  assert.equal(await adapter.emitFixtureMessage(message()), true);
  await adapter.disconnect(command("disconnect"));
  assert.equal(await adapter.emitFixtureMessage(message()), false);
  expectFailure(
    await adapter.subscribe(command("sub"), assert.fail),
    "DISCONNECTED",
    "sub",
  );
  expectFailure(await adapter.send(outbound()), "DISCONNECTED", "send");

  await adapter.connect(command("reconnect"));
  assert.equal(await adapter.emitFixtureMessage(message()), false);
  await adapter.subscribe(command("resubscribe"), () => {
    delivered += 1;
  });
  assert.equal(await adapter.emitFixtureMessage(message()), true);
  assert.equal(delivered, 3);
});

test("kill switch stops new deliveries even while an earlier handler is in flight", async () => {
  const adapter = makeAdapter();
  await adapter.connect(command("connect"));
  let finish;
  const inFlight = new Promise((resolve) => {
    finish = resolve;
  });
  let delivered = 0;
  await adapter.subscribe(command("listen"), () => {
    delivered += 1;
    return inFlight;
  });
  const firstDelivery = adapter.emitFixtureMessage(message());
  try {
    adapter.engageKillSwitch();
    adapter.engageKillSwitch();
    assert.equal(await adapter.emitFixtureMessage(message()), false);
    assert.equal(delivered, 1);
    await adapter.disconnect(command("disconnect"));
    expectFailure(
      await adapter.connect(command("reconnect")),
      "KILL_SWITCH_ACTIVE",
      "reconnect",
    );
    expectFailure(
      await adapter.listGroups(command("list")),
      "KILL_SWITCH_ACTIVE",
      "list",
    );
    expectFailure(
      await adapter.subscribe(command("sub"), assert.fail),
      "KILL_SWITCH_ACTIVE",
      "sub",
    );
    expectFailure(await adapter.send(outbound()), "KILL_SWITCH_ACTIVE", "send");
    assert.equal(
      (await adapter.health(command("health"))).data.status,
      "DISCONNECTED",
    );
  } finally {
    finish();
  }
  assert.equal(await firstDelivery, true);
});

test("only an offline resolver can provide the fixture adapter to the dispatcher", async () => {
  const adapter = makeAdapter();
  const events = [];
  const request = (op, id) => ({
    op,
    id,
    accountId: account,
    channel: "ZALO_PERSONAL",
    payload:
      op === "START_LISTENING" ? { source_revision: 1, source_grants: [] } : {},
  });
  const unregistered = createRpcDispatcher({ resolve: () => undefined });
  await assert.rejects(
    unregistered(request("LIST_GROUPS", "unregistered")),
    /CONNECTOR_UNAVAILABLE/,
  );

  const dispatcher = createRpcDispatcher({
    resolve: (id, channel) =>
      id === account && channel === "ZALO_PERSONAL" ? adapter : undefined,
    onChannelEvent: (event) => events.push(event),
  });
  assert.equal(
    (await dispatcher(request("CONNECT", "connect"))).state,
    "CONNECTED",
  );
  assert.equal(
    (await dispatcher(request("START_LISTENING", "start"))).state,
    "LISTENING",
  );
  assert.equal(
    (await dispatcher(request("START_LISTENING", "duplicate"))).state,
    "LISTENING",
  );
  assert.equal(await adapter.emitFixtureMessage(message()), true);
  assert.equal(await adapter.emitFixtureMessage(message("destination")), false);
  assert.equal(events.length, 1);

  assert.equal(
    (await dispatcher(request("DISCONNECT", "disconnect"))).state,
    "DISCONNECTED",
  );
  assert.equal(await adapter.emitFixtureMessage(message()), false);
  assert.equal(
    (await dispatcher(request("CONNECT", "restart"))).state,
    "CONNECTED",
  );
  assert.equal(
    (await dispatcher(request("START_LISTENING", "second-start"))).state,
    "LISTENING",
  );
  assert.equal(await adapter.emitFixtureMessage(message()), true);
  assert.equal(events.length, 2);
});
