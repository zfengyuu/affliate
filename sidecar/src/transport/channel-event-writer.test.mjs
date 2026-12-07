import assert from "node:assert/strict";
import { test } from "node:test";
import { createChannelEventWriter } from "./channel-event-writer.ts";

test("Telegram message and membership events wait for durable ACK while Zalo uses the flat writer", async () => {
  let releaseTelegram;
  let telegramCalls = 0;
  let flatCalls = 0;
  const telegramEvents = [];
  const telegramWriter = (event) => {
    telegramCalls += 1;
    telegramEvents.push(event);
    return new Promise((resolve) => {
      releaseTelegram = resolve;
    });
  };
  const flatWriter = async () => {
    flatCalls += 1;
  };
  const write = createChannelEventWriter(telegramWriter, flatWriter);
  for (const [index, event] of [
    {
      channel: "TELEGRAM",
      event_id: "telegram-message",
      event_type: "MESSAGE_RECEIVED",
    },
    {
      channel: "TELEGRAM",
      event_id: "telegram-membership",
      event_type: "GROUP_REMOVED",
    },
  ].entries()) {
    let acknowledged = false;
    const pending = write(event).then(() => {
      acknowledged = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(telegramCalls, index + 1);
    assert.equal(telegramEvents[index].event_type, event.event_type);
    assert.equal(acknowledged, false);
    assert.equal(flatCalls, 0);

    releaseTelegram();
    await pending;
    assert.equal(acknowledged, true);
  }

  await write({
    channel: "ZALO_PERSONAL",
    event_id: "zalo-event",
    event_type: "MESSAGE_RECEIVED",
  });
  assert.equal(telegramCalls, 2);
  assert.equal(flatCalls, 1);
});
