import readline from 'node:readline';

const mode = process.argv[2] ?? 'normal';
let first = true;
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

input.on('line', (line) => {
  if (mode === 'malformed' && first) {
    first = false;
    process.stdout.write('{malformed-json\n');
    process.exit(0);
  }

  let request;
  try {
    request = JSON.parse(line);
  } catch {
    process.exit(2);
  }

  if (request.payload?.crash === true) process.exit(17);
  const result = { operation: request.op, payload: request.payload, pid: process.pid };
  if (mode === 'zalo-grants-ack' && request.op === 'ZALO_SOURCE_GRANTS') {
    result.updated = true;
    if (!request.payload.omitFixtureAck) {
      result.source_revision = request.payload.source_revision;
    }
  }
  const respond = () => process.stdout.write(`${JSON.stringify({
      v: 1,
      requestId: request.id,
      ok: true,
      result,
    })}\n`);
  if (Number.isFinite(request.payload?.delayMs)) setTimeout(respond, request.payload.delayMs);
  else respond();
});
