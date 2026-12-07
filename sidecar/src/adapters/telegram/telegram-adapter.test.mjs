import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import { Api } from "grammy";
import { TelegramAdapter } from "./telegram-adapter.ts";
import {
  createTelegramTransport,
  TelegramCredentials,
} from "./telegram-transport.ts";
import { createRpcDispatcher } from "../../transport/dispatcher.ts";
import { createChannelEventWriter } from "../../transport/channel-event-writer.ts";
import { encodeEvent } from "../../transport/protocol.ts";
import { serveStdioTransport } from "../../transport/stdio.ts";

const bot = { id: 42, is_bot: true, first_name: "Fixture" };
const group = { id: -101, type: "supergroup", title: "Example group" };
const member = { user: bot, status: "member" };
const left = { user: bot, status: "left" };
const account = "telegram:42";
const synthetic = "42:" + "A".repeat(40);
const input = { account_id: account, command_id: "example" };
const sendPayload = () => ({
  group_id: "-101",
  thread_id: "-101",
  text: "Fixture",
  idempotency_key: "job1",
  consent_expires_at_ms: null,
  dispatch_before_ms: Date.now() + 10_000,
});
const sendInput = () => ({ ...input, ...sendPayload() });
const frameId = "req_12345678-1234-1234-1234-123456789abc";

function mockApi(handler, identity = bot) {
  const api = new Api(synthetic);
  api.config.use(async (_next, method, payload, signal) => {
    if (method === "getMe") return { ok: true, result: identity };
    if (method === "getWebhookInfo") return { ok: true, result: { url: "" } };
    return handler(method, payload, signal);
  });
  return api;
}

function pendingPoll(signal) {
  return new Promise((_resolve, reject) => {
    signal.addEventListener(
      "abort",
      () => reject(new Error("Fixture stopped")),
      {
        once: true,
      },
    );
  });
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function membershipUpdate(updateId, oldMember, newMember) {
  return {
    update_id: updateId,
    my_chat_member: {
      chat: group,
      date: Math.floor(Date.now() / 1000),
      from: bot,
      old_chat_member: oldMember,
      new_chat_member: newMember,
    },
  };
}

function pipeFrame({
  requestId = frameId,
  scope = account,
  id = "42",
  value = synthetic,
} = {}) {
  const parts = [requestId, scope, id, value].map((item) => Buffer.from(item));
  const lengths = Buffer.alloc(8);
  parts.forEach(({ length }, index) =>
    lengths.writeUInt16BE(length, 2 * index),
  );
  return Buffer.concat([lengths, ...parts]);
}

test("private frames are correlated to request and account and public frames reject bot token fields", async () => {
  const stream = new PassThrough();
  const credentials = new TelegramCredentials(stream);
  const bytes = pipeFrame();
  const result = credentials.take(frameId);
  stream.write(Buffer.from(bytes.subarray(0, 5)));
  stream.write(Buffer.from(bytes.subarray(5)));
  const frame = await result;
  assert.equal(frame.accountId, account);
  assert.equal(frame.botId, "42");
  assert.ok(frame.bytes.equals(Buffer.from(synthetic)));
  frame.bytes.fill(0);
  credentials.close();

  assert.throws(() => encodeEvent({ payload: { bot_token: synthetic } }), {
    code: "SECRET_FIELD",
  });

  const wrongScope = new PassThrough();
  const transport = createTelegramTransport(
    async () => {},
    wrongScope,
    () => assert.fail("unexpected credential use"),
  );
  try {
    const connect = transport.dispatch(
      {
        id: frameId,
        accountId: account,
        channel: "TELEGRAM",
        op: "CONNECT",
        payload: {},
      },
      async () => assert.fail("unexpected dispatch"),
    );
    wrongScope.write(pipeFrame({ scope: "telegram:43" }));
    await assert.rejects(connect, { code: "TELEGRAM_SETUP_REQUIRED" });
  } finally {
    await transport.close();
  }
});

test(
  "a private frame that expires behind the IPC queue produces a retryable response",
  { timeout: 6_000 },
  async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const credentials = new PassThrough();
    const busy = deferred();
    const release = deferred();
    const responses = new Map();
    let apiCalls = 0;
    const transport = createTelegramTransport(
      async () => assert.fail("no provider event expected"),
      credentials,
      () => {
        apiCalls += 1;
        return mockApi(() => assert.fail("unexpected provider operation"));
      },
    );
    const dispatch = createRpcDispatcher({ resolve: transport.resolve });
    const server = serveStdioTransport({
      input: stdin,
      output: stdout,
      maxConcurrent: 1,
      async handleRequest(request) {
        if (request.id === "ipc-blocker") {
          busy.resolve();
          await release.promise;
          return {};
        }
        return transport.dispatch(request, dispatch);
      },
    });
    stdout.on("data", (line) => {
      const response = JSON.parse(line);
      responses.get(response.requestId)?.resolve(response);
    });
    function request(id, op) {
      const response = deferred();
      responses.set(id, response);
      stdin.write(
        JSON.stringify({
          v: 1,
          id,
          op,
          accountId: account,
          channel: "TELEGRAM",
          sentAt: new Date().toISOString(),
          payload: {},
        }) + "\n",
      );
      return response.promise;
    }
    try {
      const blocker = request("ipc-blocker", "GET_CONNECTION_STATE");
      await busy.promise;
      credentials.write(pipeFrame());
      const queued = request(frameId, "CONNECT");
      await wait(2_050);
      release.resolve();
      await blocker;
      const expired = await queued;
      assert.equal(expired.ok, false);
      assert.equal(expired.error.code, "TELEGRAM_CREDENTIAL_EXPIRED");
      assert.equal(expired.error.retryable, true);
      assert.equal(apiCalls, 0);

      const retryId = "req_22345678-1234-1234-1234-123456789abc";
      credentials.write(pipeFrame({ requestId: retryId }));
      const retry = await request(retryId, "CONNECT");
      assert.equal(retry.ok, true);
      assert.equal(retry.result.state, "CONNECTED");
      assert.equal(apiCalls, 1);
    } finally {
      release.resolve();
      stdin.end();
      await server;
      await transport.close();
    }
  },
);

function queueFixtureId(n) {
  return `req_12345678-1234-1234-1234-${String(n).padStart(12, "0")}`;
}

test("a public request waiting for its private frame gets a retryable expiry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stream = new PassThrough();
  const credentials = new TelegramCredentials(stream);
  const expired = { code: "TELEGRAM_CREDENTIAL_EXPIRED", retryable: true };
  try {
    const first = assert.rejects(credentials.take(frameId), expired);
    t.mock.timers.tick(2_000);
    await first;

    stream.write(pipeFrame());
    await assert.rejects(credentials.take(frameId), expired);
    assert.equal(stream.destroyed, false);

    const retryId = queueFixtureId(1);
    const retry = credentials.take(retryId);
    stream.write(pipeFrame({ requestId: retryId }));
    const envelope = await retry;
    assert.equal(envelope.requestId, retryId);
    envelope.bytes.fill(0);

    const closed = assert.rejects(credentials.take(queueFixtureId(2)), {
      code: "TELEGRAM_SETUP_REQUIRED",
      retryable: false,
    });
    credentials.close();
    await closed;
  } finally {
    credentials.close();
  }
});

test("private queue overload rejects only the new fake account request", async () => {
  const stream = new PassThrough();
  const profiles = [
    { accountId: account, id: "42", value: synthetic },
    { accountId: "telegram:43", id: "43", value: "43:" + "B".repeat(40) },
  ];
  const polling = new Set();
  const telegram = createTelegramTransport(
    async () => assert.fail("no provider event expected"),
    stream,
    (value) => {
      const profile = profiles.find((item) => item.value === value);
      assert.ok(
        profile,
        "only the two fixture profiles can reach the fake API",
      );
      return mockApi(
        (method, _payload, signal) => {
          assert.equal(method, "getUpdates");
          polling.add(profile.id);
          return pendingPoll(signal).finally(() => polling.delete(profile.id));
        },
        { ...bot, id: Number(profile.id) },
      );
    },
  );
  const dispatch = createRpcDispatcher({ resolve: telegram.resolve });
  const request = (op, id, profile) =>
    telegram.dispatch(
      {
        v: 1,
        id,
        accountId: profile.accountId,
        channel: "TELEGRAM",
        op,
        payload: {},
      },
      dispatch,
    );
  function writeFrame(id, profile) {
    stream.write(
      pipeFrame({
        requestId: id,
        scope: profile.accountId,
        id: profile.id,
        value: profile.value,
      }),
    );
  }

  try {
    const [first, second] = profiles;
    writeFrame(queueFixtureId(0), first);
    assert.equal(
      (await request("CONNECT", queueFixtureId(0), first)).state,
      "CONNECTED",
    );
    assert.equal(
      (await request("START_LISTENING", "start-a", first)).state,
      "LISTENING",
    );
    assert.deepEqual([...polling], [first.id]);

    // Hold the public requests separately so their private frames sit in the bounded queue.
    const queued = Array.from({ length: 16 }, (_, index) => ({
      id: queueFixtureId(index + 1),
      profile: profiles[index % profiles.length],
    }));
    for (const { id, profile } of queued) writeFrame(id, profile);
    const overflow = queueFixtureId(17);
    writeFrame(overflow, second);
    await assert.rejects(request("CONNECT", overflow, second), {
      code: "TELEGRAM_CREDENTIAL_BACKPRESSURE",
      retryable: true,
    });
    assert.equal(stream.destroyed, false);
    assert.equal(telegram.resolve(second.accountId, "TELEGRAM"), undefined);

    for (const { id, profile } of queued) {
      const snapshot = await request("CONNECT", id, profile);
      assert.equal(snapshot.accountId, profile.accountId);
      assert.equal(snapshot.connected, true);
    }
    assert.deepEqual([...polling], [first.id]);
    assert.equal(
      (await request("GET_CONNECTION_STATE", "state-a", first)).state,
      "LISTENING",
    );

    const retry = queueFixtureId(18);
    writeFrame(retry, second);
    assert.equal((await request("CONNECT", retry, second)).state, "CONNECTED");
    assert.deepEqual([...polling], [first.id]);
    assert.equal(stream.destroyed, false);
  } finally {
    await telegram.close();
  }
});

test("a late frame cannot revive a request refused by the private waiter limit", async () => {
  const stream = new PassThrough();
  const credentials = new TelegramCredentials(stream);
  const requestIds = Array.from({ length: 16 }, (_, index) =>
    queueFixtureId(index),
  );
  const waiting = Promise.all(requestIds.map((id) => credentials.take(id)));
  try {
    const overflow = queueFixtureId(16);
    await assert.rejects(credentials.take(overflow), {
      code: "TELEGRAM_CREDENTIAL_BACKPRESSURE",
      retryable: true,
    });
    for (const requestId of requestIds) stream.write(pipeFrame({ requestId }));
    for (const envelope of await waiting) envelope.bytes.fill(0);

    // A late private frame must not occupy a slot now that the waiters drained.
    stream.write(pipeFrame({ requestId: overflow }));
    const freshIds = Array.from({ length: 16 }, (_, index) =>
      queueFixtureId(index + 17),
    );
    for (const requestId of freshIds) stream.write(pipeFrame({ requestId }));
    for (const id of freshIds) {
      const envelope = await credentials.take(id);
      assert.equal(envelope.requestId, id);
      envelope.bytes.fill(0);
    }
    assert.equal(stream.destroyed, false);
  } finally {
    credentials.close();
    await waiting.catch(() => {});
  }
});

test(
  "private frames and listener slots are isolated between two fake Telegram accounts",
  { timeout: 3_000 },
  async () => {
    const stream = new PassThrough();
    const secondAccount = "telegram:43";
    const secondValue = "43:" + "B".repeat(40);
    const otherFrame = "req_22345678-1234-1234-1234-123456789abc";
    const wrongFrame = "req_32345678-1234-1234-1234-123456789abc";
    const active = new Set();
    const telegram = createTelegramTransport(
      async () => assert.fail("no checkpoint or provider event expected"),
      stream,
      (value) => {
        assert.ok(value === synthetic || value === secondValue);
        const id = value === synthetic ? 42 : 43;
        return mockApi(
          (method, _payload, signal) => {
            assert.equal(method, "getUpdates");
            assert.equal(active.has(id), false);
            active.add(id);
            return pendingPoll(signal).finally(() => active.delete(id));
          },
          { ...bot, id },
        );
      },
    );
    const dispatch = createRpcDispatcher({ resolve: telegram.resolve });
    const request = (op, id, accountId) =>
      telegram.dispatch(
        {
          v: 1,
          id,
          accountId,
          channel: "TELEGRAM",
          op,
          payload: {},
        },
        dispatch,
      );
    try {
      const wrong = request("CONNECT", wrongFrame, account);
      stream.write(
        pipeFrame({
          requestId: wrongFrame,
          scope: account,
          id: "43",
          value: secondValue,
        }),
      );
      await assert.rejects(wrong, { code: "TELEGRAM_SETUP_REQUIRED" });
      assert.equal(telegram.resolve(account, "TELEGRAM"), undefined);

      const first = request("CONNECT", frameId, account);
      const second = request("CONNECT", otherFrame, secondAccount);
      stream.write(
        pipeFrame({
          requestId: otherFrame,
          scope: secondAccount,
          id: "43",
          value: secondValue,
        }),
      );
      stream.write(pipeFrame());
      assert.deepEqual(
        (await Promise.all([first, second])).map(({ accountId, state }) => [
          accountId,
          state,
        ]),
        [
          [account, "CONNECTED"],
          [secondAccount, "CONNECTED"],
        ],
      );
      await Promise.all([
        request("START_LISTENING", "listen-a", account),
        request("START_LISTENING", "listen-b", secondAccount),
        request("START_LISTENING", "listen-b-duplicate", secondAccount),
      ]);
      assert.deepEqual([...active].sort(), [42, 43]);
      assert.equal(
        (await request("DISCONNECT", "stop-a", account)).state,
        "DISCONNECTED",
      );
      assert.deepEqual([...active], [43]);
      assert.equal(
        (await request("GET_CONNECTION_STATE", "state-b", secondAccount)).state,
        "LISTENING",
      );
    } finally {
      await telegram.close();
    }
  },
);

test("production resolver and dispatcher expose safe send ACK, rate limit and ambiguous timeout", async () => {
  const stream = new PassThrough();
  let calls = 0;
  let polls = 0;
  const listening = deferred();
  const telegram = createTelegramTransport(
    async (event) => {
      assert.equal(event.event_type, "TELEGRAM_POLL_CHECKPOINT");
      const ack = await request(
        "ACK_TELEGRAM_EVENT",
        { event_id: event.event_id },
        event.event_id,
      );
      assert.equal(ack.acknowledged, true);
    },
    stream,
    () =>
      mockApi((method, payload, signal) => {
        if (method === "getUpdates") {
          if (++polls === 1) return { ok: true, result: [] };
          listening.resolve();
          return pendingPoll(signal);
        }
        if (method === "getChatMember") {
          assert.equal(payload.chat_id, -101);
          assert.equal(payload.user_id, 42);
          return { ok: true, result: member };
        }
        assert.equal(method, "sendMessage");
        assert.equal(payload.chat_id, -101);
        calls += 1;
        if (calls === 1)
          return { ok: true, result: { message_id: 77, chat: group } };
        if (calls === 2)
          return {
            ok: false,
            error_code: 429,
            description: "Fixture",
            parameters: { retry_after: 3 },
          };
        throw new Error("Fixture URL with secret " + synthetic);
      }),
  );
  const dispatch = createRpcDispatcher({
    resolve: telegram.resolve,
    onChannelEvent: telegram.onEvent,
  });
  const request = (op, payload = {}, id = "fixture-command") =>
    telegram.dispatch(
      {
        v: 1,
        id,
        accountId: account,
        channel: "TELEGRAM",
        op,
        payload,
        sentAt: new Date().toISOString(),
      },
      dispatch,
    );
  try {
    const payload = sendPayload();
    await assert.rejects(request("SEND_MESSAGE", payload), {
      code: "NOT_CONNECTED",
    });
    const connect = request("CONNECT", {}, frameId);
    stream.write(pipeFrame());
    assert.equal((await connect).state, "CONNECTED");
    await assert.rejects(request("SEND_MESSAGE", payload), {
      code: "TELEGRAM_POLL_NOT_READY",
    });
    assert.equal(calls, 0);
    assert.equal((await request("START_LISTENING")).state, "LISTENING");
    await listening.promise;
    assert.equal((await request("SEND_MESSAGE", payload)).message_id, "77");
    await assert.rejects(request("SEND_MESSAGE", payload), {
      code: "PROVIDER_429_NOT_SENT",
      retryable: false,
    });
    await assert.rejects(
      request("SEND_MESSAGE", payload),
      (error) =>
        error.code === "SEND_TIMEOUT_UNKNOWN" &&
        !String(error).includes(synthetic) &&
        !error.retryable,
    );
    assert.equal(calls, 3);
  } finally {
    await telegram.close();
  }
});

test("packaged Telegram writer waits for durable ACK before message and membership cursors advance", async () => {
  const stream = new PassThrough();
  const offsets = [];
  const queuedEvents = [];
  const eventWaiters = [];
  const reachedFinalOffset = deferred();
  let rpcSequence = 0;
  let request;
  const nextEvent = () => {
    const event = queuedEvents.shift();
    if (event) return Promise.resolve(event);
    return new Promise((resolve) => eventWaiters.push(resolve));
  };
  const telegram = createTelegramTransport(
    async (event) => {
      if (event.event_type === "TELEGRAM_POLL_CHECKPOINT") {
        const ack = await request("ACK_TELEGRAM_EVENT", {
          event_id: event.event_id,
        });
        assert.equal(ack.acknowledged, true);
        return;
      }
      const waiter = eventWaiters.shift();
      if (waiter) waiter(event);
      else queuedEvents.push(event);
    },
    stream,
    () =>
      mockApi((method, { offset }, signal) => {
        assert.equal(method, "getUpdates");
        offsets.push(offset);
        if (offset === undefined) {
          return {
            ok: true,
            result: [
              {
                update_id: 50,
                message: {
                  chat: group,
                  from: { id: 80, is_bot: false },
                  date: Math.floor(Date.now() / 1000),
                  message_id: 5,
                  text: "Fixture message",
                },
              },
            ],
          };
        }
        if (offset === 51)
          return { ok: true, result: [membershipUpdate(51, member, left)] };
        if (offset === 52) {
          reachedFinalOffset.resolve();
          return pendingPoll(signal);
        }
        assert.fail(`Unexpected Telegram offset: ${String(offset)}`);
      }),
  );
  const flatEvents = [];
  const onChannelEvent = createChannelEventWriter(
    telegram.onEvent,
    async (event) => {
      flatEvents.push(event);
    },
  );
  const dispatcher = createRpcDispatcher({
    resolve: telegram.resolve,
    onChannelEvent,
  });
  request = (op, payload = {}, id = `packaged-${++rpcSequence}`) =>
    telegram.dispatch(
      {
        v: 1,
        id,
        accountId: account,
        channel: "TELEGRAM",
        op,
        payload,
        sentAt: new Date().toISOString(),
      },
      dispatcher,
    );

  try {
    stream.write(pipeFrame());
    assert.equal((await request("CONNECT", {}, frameId)).state, "CONNECTED");
    assert.equal((await request("START_LISTENING")).state, "LISTENING");

    const groupUpsert = await nextEvent();
    assert.equal(groupUpsert.event_type, "GROUP_UPSERTED");
    assert.deepEqual(offsets, [undefined]);
    assert.equal(
      (await request("ACK_TELEGRAM_EVENT", { event_id: groupUpsert.event_id }))
        .acknowledged,
      true,
    );

    const message = await nextEvent();
    assert.equal(message.event_type, "MESSAGE_RECEIVED");
    assert.deepEqual(offsets, [undefined]);
    assert.equal(
      (await request("ACK_TELEGRAM_EVENT", { event_id: message.event_id }))
        .acknowledged,
      true,
    );

    const removal = await nextEvent();
    assert.equal(removal.event_type, "GROUP_REMOVED");
    assert.deepEqual(offsets, [undefined, 51]);
    assert.equal(
      (await request("ACK_TELEGRAM_EVENT", { event_id: removal.event_id }))
        .acknowledged,
      true,
    );
    await reachedFinalOffset.promise;
    assert.deepEqual(offsets, [undefined, 51, 52]);
    assert.deepEqual(flatEvents, []);
  } finally {
    await telegram.close();
  }
});

test("failed durable ACK retries the same update and cancellation stops a pending poll", async () => {
  const adapter = new TelegramAdapter(account, "42", async () => {});
  const offsets = [];
  const receivedIds = [];
  const publicEvents = [];
  let canceled = false;
  const date = Math.floor(Date.now() / 1000);
  const incoming = {
    update_id: 50,
    message: {
      chat: { ...group, title: `Example ${synthetic}` },
      message_id: 22,
      text: `Fixture ${synthetic} ${encodeURIComponent(synthetic)}`,
      date,
      from: { id: 80, is_bot: false },
    },
  };
  let nextPoll;
  const advanced = new Promise((resolve) => {
    nextPoll = resolve;
  });
  adapter.stage(
    mockApi((method, { offset }, signal) => {
      assert.equal(method, "getUpdates");
      offsets.push(offset);
      if (offset === undefined) return { ok: true, result: [incoming] };
      nextPoll();
      return new Promise((_resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => {
            canceled = true;
            reject(new Error("Fixture poll cancelled"));
          },
          { once: true },
        );
      });
    }),
    synthetic,
  );
  try {
    assert.equal((await adapter.connect(input)).ok, true);
    assert.equal(
      (
        await adapter.subscribe(input, async (event) => {
          publicEvents.push(event);
          if (event.event_type !== "MESSAGE_RECEIVED") return;
          receivedIds.push(event.event_id);
          if (receivedIds.length === 1)
            throw new Error("Fixture database rollback");
        })
      ).ok,
      true,
    );
    await Promise.race([
      advanced,
      wait(2200, undefined, { ref: false }).then(() =>
        assert.fail("offset did not advance"),
      ),
    ]);
    assert.deepEqual(offsets, [undefined, undefined, 51]);
    assert.deepEqual(receivedIds, [receivedIds[0], receivedIds[0]]);
    assert.equal(publicEvents[0].payload.name, "Example [redacted]");
    assert.equal(publicEvents[1].payload.text, "Fixture [redacted] [redacted]");
    for (const event of publicEvents) {
      const frame = encodeEvent(event);
      assert.ok(!frame.includes(synthetic));
      assert.ok(!frame.includes(encodeURIComponent(synthetic)));
    }
  } finally {
    await adapter.disconnect(input);
  }
  assert.equal(canceled, true);
  assert.equal((await adapter.health(input)).data.status, "DISCONNECTED");
});

test("membership removal is an independent event and bot messages are discarded", async () => {
  const adapter = new TelegramAdapter(account, "42", async () => {});
  const events = [];
  let firstPoll = true;
  let completed;
  const processed = new Promise((resolve) => {
    completed = resolve;
  });
  const member = { user: bot, status: "member" };
  const date = Math.floor(Date.now() / 1000);
  adapter.stage(
    mockApi((_method, _payload, signal) => {
      if (firstPoll) {
        firstPoll = false;
        return {
          ok: true,
          result: [
            {
              update_id: 1,
              my_chat_member: {
                chat: group,
                date,
                from: bot,
                old_chat_member: { ...member, status: "left" },
                new_chat_member: member,
              },
            },
            {
              update_id: 2,
              message: {
                chat: group,
                date,
                from: bot,
                message_id: 1,
                text: "Fixture",
              },
            },
            {
              update_id: 3,
              my_chat_member: {
                chat: group,
                date,
                from: bot,
                old_chat_member: member,
                new_chat_member: { ...member, status: "left" },
              },
            },
          ],
        };
      }
      completed();
      return new Promise((_resolve, reject) =>
        signal.addEventListener(
          "abort",
          () => reject(new Error("Fixture stopped")),
          { once: true },
        ),
      );
    }),
    synthetic,
  );
  try {
    assert.equal((await adapter.connect(input)).ok, true);
    await adapter.subscribe(input, async (event) => {
      events.push(event.event_type);
    });
    await Promise.race([
      processed,
      wait(1000, undefined, { ref: false }).then(() =>
        assert.fail("poll did not finish"),
      ),
    ]);
    assert.deepEqual(events, ["GROUP_UPSERTED", "GROUP_REMOVED"]);
    assert.deepEqual((await adapter.listGroups(input)).data.groups, []);
  } finally {
    await adapter.disconnect(input);
  }
});

test("listener ACK is account-scoped and reconnect aborts the previous client before polling again", async () => {
  const stream = new PassThrough();
  let current = 0;
  let oldPollCancelled = false;
  let consume;
  let notify;
  const nextPoll = new Promise((resolve) => {
    consume = resolve;
  });
  const update = new Promise((resolve) => {
    notify = resolve;
  });
  const telegram = createTelegramTransport(
    async (event) => {
      if (event.event_type === "TELEGRAM_POLL_CHECKPOINT") {
        const ack = await request(
          "ACK_TELEGRAM_EVENT",
          event.event_id,
          account,
          { event_id: event.event_id },
        );
        assert.equal(ack.acknowledged, true);
        return;
      }
      notify(event);
    },
    stream,
    () => {
      const generation = ++current;
      return mockApi((_method, { offset }, signal) => {
        if (generation === 1 && offset === undefined) {
          return {
            ok: true,
            result: [
              {
                update_id: 12,
                message: {
                  chat: group,
                  from: bot,
                  date: 100,
                  message_id: 3,
                  text: "Fixture",
                },
              },
            ],
          };
        }
        if (generation === 1) consume();
        return new Promise((_resolve, reject) =>
          signal.addEventListener(
            "abort",
            () => {
              if (generation === 1) oldPollCancelled = true;
              reject(new Error("Fixture stopped"));
            },
            { once: true },
          ),
        );
      });
    },
  );
  const dispatch = createRpcDispatcher({
    resolve: telegram.resolve,
    onChannelEvent: telegram.onEvent,
  });
  const request = (op, id, accountId = account, payload = {}) =>
    telegram.dispatch(
      {
        v: 1,
        id,
        accountId,
        channel: "TELEGRAM",
        op,
        payload,
        sentAt: new Date().toISOString(),
      },
      dispatch,
    );
  try {
    stream.write(pipeFrame());
    assert.equal((await request("CONNECT", frameId)).state, "CONNECTED");
    assert.equal(
      (await request("START_LISTENING", "listen")).state,
      "LISTENING",
    );
    const event = await update;
    assert.equal(
      (
        await request("ACK_TELEGRAM_EVENT", "wrong", "telegram:43", {
          event_id: event.event_id,
        })
      ).acknowledged,
      false,
    );
    assert.equal(
      (
        await request("ACK_TELEGRAM_EVENT", "right", account, {
          event_id: event.event_id,
        })
      ).acknowledged,
      true,
    );
    await nextPoll;
    const freshId = "req_22345678-1234-1234-1234-123456789abc";
    stream.write(pipeFrame({ requestId: freshId }));
    assert.equal((await request("RECONNECT", freshId)).state, "LISTENING");
    assert.equal(current, 2);
    assert.equal(oldPollCancelled, true);
  } finally {
    await telegram.close();
  }
});

test("send waits for removal and rejoin to be durably processed, then requires current membership", async () => {
  const adapter = new TelegramAdapter(account, "42", async () => {});
  const firstPoll = deferred();
  const removal = deferred();
  const removalAck = deferred();
  const continuing = deferred();
  const conflict = deferred();
  const startedLookup = deferred();
  const lookup = deferred();
  let holdLookup = false;
  let polls = 0;
  let sends = 0;
  let currentMember = left;
  const events = [];
  adapter.stage(
    mockApi(async (method) => {
      if (method === "getUpdates") {
        if (++polls === 1) return firstPoll.promise;
        continuing.resolve();
        return conflict.promise;
      }
      if (method === "getChatMember") {
        if (holdLookup) {
          startedLookup.resolve();
          return lookup.promise;
        }
        return { ok: true, result: currentMember };
      }
      assert.equal(method, "sendMessage");
      sends += 1;
      return { ok: true, result: { message_id: 77, chat: group } };
    }),
    synthetic,
  );
  try {
    assert.equal((await adapter.connect(input)).ok, true);
    await adapter.subscribe(input, async (event) => {
      events.push(event.event_type);
      if (event.event_type === "GROUP_REMOVED") {
        removal.resolve();
        await removalAck.promise;
      }
    });
    assert.equal(
      (await adapter.send(sendInput())).error.code,
      "TELEGRAM_POLL_NOT_READY",
    );
    firstPoll.resolve({
      ok: true,
      result: [
        membershipUpdate(50, member, left),
        membershipUpdate(51, left, member),
      ],
    });
    await removal.promise;
    assert.equal(
      (await adapter.send(sendInput())).error.code,
      "TELEGRAM_POLL_NOT_READY",
    );
    assert.equal(sends, 0);
    removalAck.resolve();
    await continuing.promise;
    assert.deepEqual(events, ["GROUP_REMOVED", "GROUP_UPSERTED"]);
    assert.equal(
      (await adapter.send(sendInput())).error.code,
      "TELEGRAM_MEMBERSHIP_REQUIRED",
    );
    assert.equal(sends, 0);
    currentMember = member;
    assert.equal((await adapter.send(sendInput())).data.message_id, "77");
    holdLookup = true;
    const inFlight = adapter.send(sendInput());
    await startedLookup.promise;
    conflict.resolve({
      ok: false,
      error_code: 409,
      description: "Fixture conflict",
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal((await adapter.health(input)).data.status, "DEGRADED");
    lookup.resolve({ ok: true, result: member });
    assert.equal((await inFlight).error.code, "TELEGRAM_POLL_NOT_READY");
    assert.equal(
      (await adapter.send(sendInput())).error.code,
      "TELEGRAM_POLL_NOT_READY",
    );
    assert.equal(sends, 1);
  } finally {
    firstPoll.resolve({ ok: true, result: [] });
    removalAck.resolve();
    lookup.resolve({ ok: true, result: member });
    conflict.resolve({
      ok: false,
      error_code: 409,
      description: "Fixture conflict",
    });
    await adapter.disconnect(input);
  }
});

for (const emptyPoll of [true, false]) {
  test(`a week-idle lower update ID is acknowledged safely (${emptyPoll ? "empty poll" : "suspended poller"})`, async (t) => {
    const start = Date.UTC(2026, 10, 1);
    const nextEpoch = start + 7 * 24 * 3600 * 1000;
    t.mock.timers.enable({ apis: ["Date"], now: start });
    const adapter = new TelegramAdapter(account, "42", async () => {});
    const offsets = [];
    const processed = deferred();
    let durableAcks = 0;
    adapter.stage(
      mockApi((method, { offset }, signal) => {
        assert.equal(method, "getUpdates");
        offsets.push(offset);
        if (offsets.length === 1)
          return { ok: true, result: [membershipUpdate(9000, left, member)] };
        if (emptyPoll && offsets.length === 2) {
          t.mock.timers.setTime(nextEpoch);
          return { ok: true, result: [] };
        }
        if (durableAcks === 1 && offset === undefined)
          return { ok: true, result: [membershipUpdate(103, member, left)] };
        // If a stale large offset discarded the lower ID, the expected ACK is absent.

        processed.resolve();
        return pendingPoll(signal);
      }),
      synthetic,
    );
    try {
      assert.equal((await adapter.connect(input)).ok, true);
      await adapter.subscribe(input, async () => {
        durableAcks += 1;
        if (!emptyPoll && durableAcks === 1) t.mock.timers.setTime(nextEpoch);
      });
      await Promise.race([
        processed.promise,
        wait(1000, undefined, { ref: false }).then(() =>
          assert.fail("lower ID was skipped"),
        ),
      ]);
      assert.deepEqual(
        offsets,
        emptyPoll
          ? [undefined, 9001, undefined, 104]
          : [undefined, undefined, 104],
      );
      assert.equal(durableAcks, 2);
    } finally {
      await adapter.disconnect(input);
    }
  });
}

for (const [field, code] of [
  ["consent_expires_at_ms", "TELEGRAM_CONSENT_REQUIRED"],
  ["dispatch_before_ms", "TELEGRAM_POLL_NOT_READY"],
]) {
  test(`${field} expiring during membership preflight prevents sendMessage`, async (t) => {
    const start = Date.UTC(2026, 10, 1);
    t.mock.timers.enable({ apis: ["Date"], now: start });
    const initialCheckpoint = deferred();
    const allowCheckpoint = deferred();
    const nextPoll = deferred();
    const lookupStarted = deferred();
    const lookup = deferred();
    const phases = [];
    const adapter = new TelegramAdapter(account, "42", async ({ phase }) => {
      phases.push(phase);
      if (phase === "CHECK") {
        initialCheckpoint.resolve();
        await allowCheckpoint.promise;
      }
    });
    let polls = 0;
    let sends = 0;
    const received = [];
    adapter.stage(
      mockApi((method, _payload, signal) => {
        if (method === "getUpdates") {
          if (++polls === 1)
            return { ok: true, result: [membershipUpdate(45, left, member)] };
          nextPoll.resolve();
          return pendingPoll(signal);
        }
        if (method === "getChatMember") {
          lookupStarted.resolve();
          return lookup.promise;
        }
        assert.equal(method, "sendMessage");
        sends += 1;
        return { ok: true, result: { message_id: 77, chat: group } };
      }),
      synthetic,
    );
    const deadline = start + 500;
    try {
      assert.equal((await adapter.connect(input)).ok, true);
      await adapter.subscribe(input, async (event) => {
        received.push(event.event_type);
      });
      await initialCheckpoint.promise;
      assert.deepEqual(received, []);
      assert.equal(
        (await adapter.send(sendInput())).error.code,
        "TELEGRAM_POLL_NOT_READY",
      );
      allowCheckpoint.resolve();
      await nextPoll.promise;
      assert.deepEqual(phases, ["CHECK", "RECORD"]);
      assert.deepEqual(received, ["GROUP_UPSERTED"]);
      const attempt = adapter.send({
        ...sendInput(),
        [field]: deadline,
      });
      await lookupStarted.promise;
      t.mock.timers.setTime(deadline);
      lookup.resolve({ ok: true, result: member });
      assert.equal((await attempt).error.code, code);
      assert.equal(sends, 0);
    } finally {
      allowCheckpoint.resolve();
      lookup.resolve({ ok: true, result: member });
      await adapter.disconnect(input);
    }
  });
}
