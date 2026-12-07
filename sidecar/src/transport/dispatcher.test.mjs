import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { MockChannelAdapter } from "../adapters/mock/mock-adapter.ts";
import { processMessageContent } from "../../../packages/affiliate-core/src/message-processor.ts";
import { convertAffiliateLink } from "../../../packages/affiliate-core/src/converters/index.ts";
import { createRpcDispatcher } from "./dispatcher.ts";
import { parseRequestFrame } from "./protocol.ts";

const groups = JSON.parse(
  await readFile(
    new URL("../../../tests/fixtures/chat/groups.json", import.meta.url),
    "utf8",
  ),
);
const messages = JSON.parse(
  await readFile(
    new URL("../../../tests/fixtures/chat/messages.json", import.meta.url),
    "utf8",
  ),
);

function envelope(op, id, accountId, payload = {}) {
  return {
    v: 1,
    id,
    op,
    ...(accountId === undefined ? {} : { accountId, channel: "MOCK" }),
    sentAt: new Date().toISOString(),
    payload,
  };
}

test("dispatches IPC requests to provider-neutral adapter methods with correlated command ids", async () => {
  const adapter = new MockChannelAdapter({
    account_id: "mock-account-1",
    groups,
    messages,
  });
  let receivedEvents = 0;
  const dispatcher = createRpcDispatcher({
    resolve: (accountId) =>
      accountId === "mock-account-1" ? adapter : undefined,
    onChannelEvent: async () => {
      receivedEvents += 1;
    },
    lifecycleOptions: { retryDelayMs: 0 },
  });

  const connected = await dispatcher(
    envelope("CONNECT", "cmd-connect", "mock-account-1"),
  );
  assert.equal(connected.state, "CONNECTED");
  assert.equal(connected.connected, true);
  assert.equal(connected.listening, false);

  const [firstListen, secondListen] = await Promise.all([
    dispatcher(envelope("START_LISTENING", "cmd-listen-1", "mock-account-1")),
    dispatcher(envelope("START_LISTENING", "cmd-listen-2", "mock-account-1")),
  ]);
  assert.equal(firstListen.state, "LISTENING");
  assert.equal(firstListen.connected, true);
  assert.equal(firstListen.listening, true);
  assert.equal(secondListen.state, "LISTENING");
  const status = await dispatcher(
    envelope("GET_CONNECTION_STATE", "cmd-state", "mock-account-1"),
  );
  assert.equal(status.state, "LISTENING");
  assert.equal(status.connected, true);
  assert.equal(status.listening, true);

  const listed = await dispatcher(
    envelope("LIST_GROUPS", "cmd-list", "mock-account-1"),
  );
  assert.equal(listed.command_id, "cmd-list");
  assert.equal(listed.data.groups.length, 2);

  const sent = await dispatcher(
    envelope("SEND_MESSAGE", "cmd-send", "mock-account-1", {
      group_id: "mock-group-deals",
      thread_id: "thread:MOCK:mock-account-1:deals-thread",
      text: "IPC dispatch fixture",
      idempotency_key: "test-send-1",
    }),
  );
  assert.equal(sent.command_id, "cmd-send");
  assert.equal(sent.ok, true);

  const health = await dispatcher(
    envelope("HEALTH", "cmd-health", "mock-account-1"),
  );
  assert.equal(health.command_id, "cmd-health");

  const expectedFixtureEvents = messages.filter(
    (message) => message.account_id === "mock-account-1",
  ).length;
  assert.equal(await adapter.emitFixtureMessages(), expectedFixtureEvents);
  assert.equal(receivedEvents, expectedFixtureEvents);
  const disconnected = await dispatcher(
    envelope("DISCONNECT", "cmd-disconnect", "mock-account-1"),
  );
  assert.equal(disconnected.state, "DISCONNECTED");
  assert.equal(disconnected.connected, false);
  assert.equal(disconnected.listening, false);
  assert.equal(await adapter.emitFixtureMessages(), 0);
  assert.equal(receivedEvents, expectedFixtureEvents);
});

test("JSONL protocol accepts lifecycle operations exposed by the Tauri API", () => {
  for (const op of [
    "CONNECT",
    "START_LISTENING",
    "GET_CONNECTION_STATE",
    "RECONNECT",
    "DISCONNECT",
    "ZALO_KILL_SWITCH",
    "ZALO_SOURCE_GRANTS",
    "PROCESS_CONTENT",
    "CONVERT_AFFILIATE",
  ]) {
    const request =
      op === "CONVERT_AFFILIATE" || op === "ZALO_KILL_SWITCH"
        ? envelope(op, `cmd-${op}`, undefined)
        : envelope(op, `cmd-${op}`, "mock-account-1");
    assert.equal(parseRequestFrame(JSON.stringify(request)).op, op);
  }
});

test("does not dispatch account operations through a foreign adapter or channel", async () => {
  const adapter = new MockChannelAdapter({
    account_id: "mock-account-1",
    groups,
    messages,
  });
  const dispatcher = createRpcDispatcher({ resolve: () => adapter });
  const first = await dispatcher(
    envelope("CONNECT", "connect-a", "mock-account-1"),
  );
  assert.equal(first.state, "CONNECTED");
  await assert.rejects(
    dispatcher(envelope("LIST_GROUPS", "list-b", "mock-account-2")),
    { code: "ACCOUNT_SCOPE_MISMATCH" },
  );
  await assert.rejects(
    dispatcher({
      ...envelope("LIST_GROUPS", "list-foreign-channel", "mock-account-1"),
      channel: "ZALO_PERSONAL",
    }),
    { code: "CHANNEL_MISMATCH" },
  );
  const result = await dispatcher(
    envelope("LIST_GROUPS", "list-a", "mock-account-1"),
  );
  assert.equal(result.ok, true);
  assert.equal(result.data.groups.length, 2);
});

test("an unavailable channel request cannot bind the account before a valid connection", async () => {
  const accountId = "mock-account-1";
  const adapter = new MockChannelAdapter({
    account_id: accountId,
    groups,
    messages,
  });
  const dispatcher = createRpcDispatcher({
    resolve: (_accountId, channel) =>
      channel === "MOCK" ? adapter : undefined,
  });
  await assert.rejects(
    dispatcher({
      ...envelope("LIST_GROUPS", "wrong-channel", accountId),
      channel: "ZALO_PERSONAL",
    }),
    /CONNECTOR_UNAVAILABLE/,
  );
  const connected = await dispatcher(
    envelope("CONNECT", "connect-right", accountId),
  );
  assert.equal(connected.state, "CONNECTED");
});

test("a rejected first connection cannot claim an adapter owned by another account", async () => {
  const accountId = "mock-account-1";
  const adapter = new MockChannelAdapter({
    account_id: accountId,
    groups,
    messages,
  });
  const dispatcher = createRpcDispatcher({ resolve: () => adapter });
  const rejected = await dispatcher(
    envelope("CONNECT", "foreign-first", "mock-account-2"),
  );
  assert.equal(rejected.state, "DEGRADED");
  const connected = await dispatcher(
    envelope("CONNECT", "owner-second", accountId),
  );
  assert.equal(connected.state, "CONNECTED", connected.lastError?.code);
});

test("Zalo kill switch disconnects lifecycle state and release does not reconnect", async () => {
  const calls = {
    connect: 0,
    listen: 0,
    disconnect: 0,
    engaged: [],
    sources: [],
  };
  const adapter = {
    accountId: "zalo-test-1",
    channel: "ZALO_PERSONAL",
    engageKillSwitch() {
      calls.engaged.push(true);
    },
    releaseKillSwitch() {
      calls.engaged.push(false);
    },
    setAuthorizedSourceGroups(groups) {
      calls.sources = [...groups];
    },
  };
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
  };
  const dispatcher = createRpcDispatcher({
    resolve: () => adapter,
    resolveLifecycleDriver: () => driver,
  });
  const zaloRequest = (op, id, payload = {}) => ({
    v: 1,
    id,
    op,
    accountId: "zalo-test-1",
    channel: "ZALO_PERSONAL",
    sentAt: new Date().toISOString(),
    payload,
  });

  const globalPause = (engaged) => ({
    v: 1,
    id: "zalo-pause",
    op: "ZALO_KILL_SWITCH",
    payload: { engaged },
  });
  await assert.rejects(
    dispatcher(zaloRequest("ZALO_KILL_SWITCH", "invalid", { engaged: true })),
    /INVALID_ACCOUNT_SCOPE/,
  );
  await dispatcher(zaloRequest("CONNECT", "zalo-connect"));
  await dispatcher(
    zaloRequest("START_LISTENING", "zalo-listen", {
      source_revision: 1,
      source_grants: [
        { group_id: "consented-group", expires_at: "2030-01-01T00:00:00Z" },
      ],
    }),
  );
  await dispatcher(
    zaloRequest("ZALO_SOURCE_GRANTS", "revoked", {
      source_revision: 2,
      source_grants: [],
    }),
  );
  const pendingStop = dispatcher(globalPause(true));
  await assert.rejects(
    dispatcher({
      ...zaloRequest("CONNECT", "late-account"),
      accountId: "created-after-pause",
    }),
    /KILL_SWITCH_ACTIVE/,
  );
  await assert.rejects(
    dispatcher(zaloRequest("GET_EPHEMERAL_QR", "while-paused")),
    /KILL_SWITCH_ACTIVE/,
  );
  await assert.rejects(
    dispatcher(zaloRequest("RECONNECT", "while-paused")),
    /KILL_SWITCH_ACTIVE/,
  );
  const stopped = await pendingStop;
  assert.equal(stopped.status, "DISCONNECTED");
  assert.equal(calls.disconnect, 1);
  assert.deepEqual(calls.engaged, [true]);
  assert.deepEqual(calls.sources, []);
  assert.equal(calls.connect, 1);
  assert.equal(calls.listen, 1);
  const state = await dispatcher(
    zaloRequest("GET_CONNECTION_STATE", "zalo-state"),
  );
  assert.equal(state.state, "DISCONNECTED");
  assert.equal(state.listening, false);

  await dispatcher(globalPause(false));
  assert.deepEqual(calls.engaged, [true, false]);
  assert.equal(calls.connect, 1);
  assert.equal(calls.listen, 1);
});

test("an older START_LISTENING cannot restore revoked Zalo source grants", async () => {
  const applied = [];
  const listenerGroups = [];
  let grants = [];
  const adapter = {
    accountId: "fixture-zalo",
    channel: "ZALO_PERSONAL",
    setAuthorizedSourceGroups(groups) {
      applied.push(groups);
      grants = groups;
    },
  };
  const dispatcher = createRpcDispatcher({
    resolve: () => adapter,
    resolveLifecycleDriver: () => ({
      async connect() {
        return { kind: "CONNECTED" };
      },
      async startListening() {
        listenerGroups.push(grants.map(({ group_id }) => group_id));
      },
    }),
  });
  const request = (op, payload) => ({
    ...envelope(op, "fixture-request", "fixture-zalo", payload),
    channel: "ZALO_PERSONAL",
  });
  const stale = {
    source_revision: 1,
    source_grants: [
      { group_id: "revoked", expires_at: "2030-01-01T00:00:00Z" },
    ],
  };
  // The revocation arrives before the account has even resolved an adapter.
  const revoked = await dispatcher(
    request("ZALO_SOURCE_GRANTS", {
      source_revision: 2,
      source_grants: [],
    }),
  );
  assert.deepEqual(revoked, { updated: true, source_revision: 2 });
  await dispatcher(request("CONNECT", {}));
  await dispatcher(request("START_LISTENING", stale));
  assert.deepEqual(listenerGroups, [[]]);
  assert.deepEqual(applied, [[]]);

  const replayed = await dispatcher(request("ZALO_SOURCE_GRANTS", stale));
  assert.deepEqual(replayed, { updated: false, source_revision: 2 });
  assert.deepEqual(applied, [[]]);
  await assert.rejects(
    dispatcher(request("ZALO_SOURCE_GRANTS", { source_grants: [] })),
    /INVALID_SOURCE_REVISION/,
  );
});

test("a dispatcher starting paused rejects Zalo login without resolving an adapter", async () => {
  const dispatcher = createRpcDispatcher({
    zaloInitiallyPaused: true,
    resolve: () => assert.fail("the resolver should not be invoked"),
  });
  const request = {
    ...envelope("CONNECT", "initially-paused", "new-zalo"),
    channel: "ZALO_PERSONAL",
  };
  await assert.rejects(dispatcher(request), /KILL_SWITCH_ACTIVE/);
  await assert.rejects(
    dispatcher({ ...request, op: "RECONNECT" }),
    /KILL_SWITCH_ACTIVE/,
  );
});

test("JSONL protocol requires scope for connector operations and keeps local conversion accountless", () => {
  const base = {
    v: 1,
    id: "scope-check",
    sentAt: new Date().toISOString(),
    payload: {},
  };
  assert.equal(
    parseRequestFrame(JSON.stringify({ ...base, op: "CONVERT_AFFILIATE" })).op,
    "CONVERT_AFFILIATE",
  );
  assert.equal(
    parseRequestFrame(JSON.stringify({ ...base, op: "HEALTH" })).op,
    "HEALTH",
  );
  assert.throws(
    () => parseRequestFrame(JSON.stringify({ ...base, op: "PROCESS_CONTENT" })),
    /require an account id/,
  );
  assert.throws(
    () =>
      parseRequestFrame(
        JSON.stringify({
          ...base,
          op: "CONVERT_AFFILIATE",
          accountId: "acct",
          channel: "MOCK",
        }),
      ),
    /cannot target an account/,
  );
});

test("CONVERT_AFFILIATE reuses the injected offline converter without an account adapter", async () => {
  const dispatcher = createRpcDispatcher({
    resolve: () => undefined,
    convertAffiliate: (input) => convertAffiliateLink(input),
  });
  const result = await dispatcher(
    envelope("CONVERT_AFFILIATE", "cmd-convert", undefined, {
      mode: "DRAFT_AN_REDIR",
      originalUrl: "https://shopee.vn/product-i.501.601",
      affiliateId: "12345",
      subId: "draft_test_1",
    }),
  );

  assert.equal(result.ok, true);
  assert.equal(result.data.mode, "DRAFT_AN_REDIR");
  assert.equal(
    result.data.generated.canonicalUrl,
    "https://shopee.vn/product-i.501.601",
  );
  assert.match(
    result.data.generated.affiliateUrl,
    /^https:\/\/s\.shopee\.vn\/an_redir\?/,
  );
  assert.match(result.data.generated.affiliateUrl, /sub_id=draft_test_1$/);

  const unwired = createRpcDispatcher({ resolve: () => undefined });
  await assert.rejects(
    unwired(
      envelope("CONVERT_AFFILIATE", "cmd-unwired-convert", undefined, {}),
    ),
    /UNSUPPORTED_OPERATION:CONVERT_AFFILIATE/,
  );
  await assert.rejects(
    dispatcher(
      envelope("CONVERT_AFFILIATE", "cmd-scoped-convert", "mock-account-1", {}),
    ),
    /INVALID_ACCOUNT_SCOPE/,
  );
});

test("PROCESS_CONTENT dispatches through the shared parser and returns safe candidates without an adapter", async () => {
  const dispatcher = createRpcDispatcher({
    resolve: () => undefined,
    processContent: (content) => processMessageContent(content),
  });
  const result = await dispatcher(
    envelope("PROCESS_CONTENT", "cmd-process", "mock-account-1", {
      content: {
        kind: "text",
        text: "Deal: https://shopee.vn/product-i.501.601?token=synthetic-secret",
      },
    }),
  );

  assert.equal(result.status, "READY");
  assert.equal(result.product_candidates.length, 1);
  assert.equal(
    result.product_candidates[0].canonical_url,
    "https://shopee.vn/product-i.501.601",
  );
  assert.equal(JSON.stringify(result).includes("synthetic-secret"), false);
  assert.equal("source_url" in result.product_candidates[0], false);
});

test("PROCESS_CONTENT returns stable diagnostics for unsupported content and stays fail-closed when unwired", async () => {
  const dispatcher = createRpcDispatcher({
    resolve: () => undefined,
    processContent: (content) => processMessageContent(content),
  });
  const result = await dispatcher(
    envelope("PROCESS_CONTENT", "cmd-unsupported", "mock-account-1", {
      content: { kind: "image" },
    }),
  );
  assert.equal(result.status, "UNSUPPORTED");
  assert.equal(result.diagnostics[0].code, "UNSUPPORTED_CONTENT_TYPE");

  const unwired = createRpcDispatcher({ resolve: () => undefined });
  await assert.rejects(
    unwired(
      envelope("PROCESS_CONTENT", "cmd-unwired", "mock-account-1", {
        content: "text",
      }),
    ),
    /UNSUPPORTED_OPERATION:PROCESS_CONTENT/,
  );
});

test("rejects incomplete sends and unknown account routes without leaking payload values", async () => {
  const adapter = new MockChannelAdapter({
    account_id: "mock-account-1",
    groups,
    messages,
  });
  const dispatcher = createRpcDispatcher({
    resolve: (accountId) =>
      accountId === "mock-account-1" ? adapter : undefined,
  });
  await assert.rejects(
    dispatcher(
      envelope("SEND_MESSAGE", "cmd-bad", "mock-account-1", {
        text: "private",
      }),
    ),
    /INVALID_PAYLOAD:group_id/,
  );
  const unavailable = await dispatcher(
    envelope("CONNECT", "cmd-unknown", "other-account"),
  );
  assert.equal(unavailable.state, "DEGRADED");
  assert.equal(unavailable.lastError.code, "CONNECTOR_UNAVAILABLE");
  assert.match(unavailable.lastError.action, /MOCK/);
});

test("keeps ephemeral QR retrieval explicitly injected and fails closed when unavailable", async () => {
  const unavailable = createRpcDispatcher({ resolve: () => undefined });
  await assert.rejects(
    unavailable(envelope("GET_EPHEMERAL_QR", "cmd-qr", "mock-account-1")),
    /UNSUPPORTED_OPERATION/,
  );

  let call;
  const enabled = createRpcDispatcher({
    resolve: () => undefined,
    getEphemeralQr: async (input) => {
      call = input;
      return { qrData: "ephemeral-only" };
    },
  });
  assert.deepEqual(
    await enabled(envelope("GET_EPHEMERAL_QR", "cmd-qr", "mock-account-1")),
    { qrData: "ephemeral-only" },
  );
  assert.deepEqual(call, {
    account_id: "mock-account-1",
    command_id: "cmd-qr",
  });
});
