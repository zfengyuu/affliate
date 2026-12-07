import readline from "node:readline";

const mode = process.argv[2] ?? "normal";
let first = true;
const input = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

input.on("line", (line) => {
  if (mode === "malformed" && first) {
    first = false;
    process.stdout.write("{malformed-json\n");
    process.exit(0);
  }

  let request;
  try {
    request = JSON.parse(line);
  } catch {
    process.exit(2);
  }

  if (request.payload?.crash === true) process.exit(17);
  const result = {
    operation: request.op,
    payload: request.payload,
    pid: process.pid,
  };
  if (request.payload?.fixtureEvent) {
    process.stdout.write(
      `${JSON.stringify({
        v: 1,
        eventId: request.payload.fixtureEvent,
      })}\n`,
    );
  }
  if (mode.startsWith("zalo-pause-")) {
    result.startedPaused = process.env.BONBON_ZALO_KILL_SWITCH_ENGAGED === "1";
    if (request.op === "ZALO_KILL_SWITCH") {
      if (mode === "zalo-pause-timeout") return;
      if (mode === "zalo-pause-negative-ack") {
        process.stdout.write(
          `${JSON.stringify({
            v: 1,
            requestId: request.id,
            ok: false,
            error: {
              code: "FIXTURE_ERROR",
              message: "Fixture pause refused",
              retryable: false,
            },
          })}\n`,
        );
        return;
      }
      if (mode === "zalo-pause-ack") result.engaged = request.payload.engaged;
    }
  }
  if (mode === "zalo-grants-ack" && request.op === "ZALO_SOURCE_GRANTS") {
    result.updated = true;
    if (!request.payload.omitFixtureAck) {
      result.source_revision = request.payload.source_revision;
    }
  }
  const respond = () =>
    process.stdout.write(
      `${JSON.stringify({
        v: 1,
        requestId: request.id,
        ok: true,
        result,
      })}\n`,
    );
  if (Number.isFinite(request.payload?.delayMs))
    setTimeout(respond, request.payload.delayMs);
  else respond();
});
