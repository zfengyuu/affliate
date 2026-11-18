import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { IpcProtocolError, encodeResponse, parseRequestFrame } from './protocol.js';
import { serveStdioTransport } from './stdio.ts';

const request = (id, payload = {}) => ({
  v: 1,
  id,
  op: 'SEND_MESSAGE',
  accountId: 'acc_mock_1',
  channel: 'MOCK',
  sentAt: new Date().toISOString(),
  payload,
});

async function runServer(inputText, options = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  let outputText = '';
  output.setEncoding('utf8');
  output.on('data', (chunk) => { outputText += chunk; });
  const server = serveStdioTransport({
    input,
    output,
    handleRequest: (item) => ({ accepted: item.payload.accepted }),
    ...options,
  });
  input.end(inputText);
  await server;
  return outputText.split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

test('parses versioned RPC requests and enforces the byte cap', () => {
  const value = request('req_test_1');
  assert.equal(parseRequestFrame(JSON.stringify(value)).op, 'SEND_MESSAGE');
  assert.throws(() => parseRequestFrame(JSON.stringify(value), 8), (error) => {
    assert.ok(error instanceof IpcProtocolError);
    assert.equal(error.code, 'FRAME_TOO_LARGE');
    return true;
  });
  assert.throws(() => parseRequestFrame('{"v":1'), (error) => error.code === 'MALFORMED_JSON');
});

test('rejects secret fields in outbound responses without echoing values', () => {
  assert.throws(() => encodeResponse({
    v: 1,
    requestId: 'req_test_2',
    ok: true,
    result: { access_token: 'never-echo-this' },
  }), (error) => error.code === 'SECRET_FIELD');
});

test('handles 50 requests while bounded input backpressure drains safely', async () => {
  const frames = Array.from({ length: 50 }, (_, index) => JSON.stringify(request(`req_${index}`, { accepted: index })));
  const responses = await runServer(`${frames.join('\n')}\n`, {
    maxPending: 8,
    maxConcurrent: 2,
    handleRequest: async (item) => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return { accepted: item.payload.accepted };
    },
  });
  assert.equal(responses.length, 50);
  assert.deepEqual(new Set(responses.map((item) => item.requestId)).size, 50);
  assert.ok(responses.every((item) => item.ok));
  assert.deepEqual(responses.map((item) => item.result.accepted).sort((a, b) => a - b), Array.from({ length: 50 }, (_, i) => i));
});

test('accepts a chunk larger than the per-frame cap when each JSONL frame is within the cap', async () => {
  const frames = Array.from({ length: 6 }, (_, index) => JSON.stringify(request(`cap_${index}`, { accepted: 'x'.repeat(80) })));
  assert.ok(Buffer.byteLength(frames[0]) < 256);
  assert.ok(Buffer.byteLength(frames.join('\n')) > 256);
  const responses = await runServer(`${frames.join('\n')}\n`, { maxFrameBytes: 256, maxPending: 8, maxConcurrent: 2 });
  assert.equal(responses.length, frames.length);
  assert.ok(responses.every((response) => response.ok));
});

test('rejects a single streaming frame that exceeds the configured byte cap', async () => {
  const oversized = JSON.stringify(request('too_big', { accepted: 'x'.repeat(300) }));
  await assert.rejects(runServer(`${oversized}\n`, { maxFrameBytes: 256 }), (error) => error.code === 'FRAME_TOO_LARGE');
});

test('rejects replayed request ids and keeps the first ACK correlated', async () => {
  const duplicate = JSON.stringify(request('req_repeat', { accepted: true }));
  const responses = await runServer(`${duplicate}\n${duplicate}\n`);
  assert.equal(responses.length, 1);
  assert.equal(responses[0].requestId, 'req_repeat');
  assert.equal(responses[0].error.code, 'REPLAY_DETECTED');
});

test('fails closed on malformed JSON input', async () => {
  await assert.rejects(runServer('{"v":1,"id":"broken"\n'), (error) => error.code === 'MALFORMED_JSON');
});

test('returns a safe error when handler output contains a prohibited field', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';
  output.setEncoding('utf8');
  output.on('data', (chunk) => { text += chunk; });
  const server = serveStdioTransport({ input, output, handleRequest: () => ({ token: 'secret-value' }) });
  input.end(`${JSON.stringify(request('req_secret'))}\n`);
  await server;
  const [response] = text.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(response.error.code, 'SECURITY_VIOLATION');
  assert.equal(text.includes('secret-value'), false);
});
