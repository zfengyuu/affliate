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

  await assert.rejects(
    adapter.beginLogin(new AbortController().signal),
    /FEATURE_DISABLED/,
  );
  assert.equal(clientCreations, 0);

  adapter.engageKillSwitch();
  await assert.rejects(
    adapter.beginLogin(new AbortController().signal),
    /KILL_SWITCH_ACTIVE/,
  );
  await adapter.disconnect({
    account_id: "local-zalo-test",
    command_id: "disconnect-test",
  });
  await assert.rejects(
    adapter.beginLogin(new AbortController().signal),
    /KILL_SWITCH_ACTIVE/,
  );

  adapter.releaseKillSwitch();
  await assert.rejects(
    adapter.beginLogin(new AbortController().signal),
    /FEATURE_DISABLED/,
  );
  assert.equal(clientCreations, 0);
});
