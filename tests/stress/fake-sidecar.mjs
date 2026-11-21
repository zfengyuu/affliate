import readline from 'node:readline';

const pendingUntilHealth = [];
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

function respond(request) {
  process.stdout.write(`${JSON.stringify({
    v: 1,
    requestId: request.id,
    ok: true,
    result: { operation: request.op, payload: request.payload },
  })}\n`);
}

input.on('line', (line) => {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    process.exit(2);
  }

  if (request.payload?.crash === true) process.exit(17);
  if (request.op === 'SEND_MESSAGE' && request.payload?.holdUntilHealth === true) {
    pendingUntilHealth.push(request);
    return;
  }
  if (request.op === 'HEALTH') {
    for (const parked of pendingUntilHealth.splice(0)) respond(parked);
  }
  respond(request);
});
