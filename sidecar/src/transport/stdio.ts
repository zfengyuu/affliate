import {
  DEFAULT_MAX_FRAME_BYTES,
  DEFAULT_MAX_PENDING,
  IpcProtocolError,
  RpcFailure,
  encodeResponse,
  parseRequestFrame,
  type RpcRequest,
  type RpcResponse,
} from './protocol.js';

type StreamListener = (...args: unknown[]) => void;

interface StdioReadable {
  on(event: string, listener: StreamListener): unknown;
  once(event: string, listener: StreamListener): unknown;
  off(event: string, listener: StreamListener): unknown;
  pause(): unknown;
  resume(): unknown;
}

interface StdioWritable {
  write(chunk: string): boolean;
  on(event: string, listener: StreamListener): unknown;
  once(event: string, listener: StreamListener): unknown;
  off(event: string, listener: StreamListener): unknown;
}

export interface StdioTransportOptions {
  input: StdioReadable;
  output: StdioWritable;
  handleRequest: (request: RpcRequest) => Promise<unknown> | unknown;
  maxFrameBytes?: number;
  maxPending?: number;
  maxConcurrent?: number;
  rememberedRequestIds?: number;
}

const safeErrorResponse = (requestId: string, code: string, message: string, retryable = false): RpcResponse => ({
  v: 1,
  requestId,
  ok: false,
  error: { code, message, retryable },
});

export async function serveStdioTransport(options: StdioTransportOptions): Promise<void> {
  const maxFrameBytes = options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
  const maxPending = options.maxPending ?? DEFAULT_MAX_PENDING;
  const maxConcurrent = options.maxConcurrent ?? 8;
  const rememberedRequestIds = options.rememberedRequestIds ?? 4096;
  if (!Number.isInteger(maxPending) || maxPending < 1) throw new RangeError('maxPending must be a positive integer.');
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > maxPending) {
    throw new RangeError('maxConcurrent must be between 1 and maxPending.');
  }

  return new Promise<void>((resolve, reject) => {
    let inputBuffer = new Uint8Array(0);
    const inputChunks: Array<{ bytes: Uint8Array; offset: number }> = [];
    let pausedForBackpressure = false;
    let inputEnded = false;
    let settled = false;
    let fatalError: Error | undefined;
    let active = 0;
    let pending = 0;
    const queue: RpcRequest[] = [];
    const seenRequestIds = new Map<string, true>();
    const inFlightRequestIds = new Set<string>();
    const replayedRequestIds = new Set<string>();

    const finishIfReady = (): void => {
      if (settled || !inputEnded || active !== 0 || queue.length !== 0 || inputChunks.length !== 0) return;
      settled = true;
      cleanup();
      if (fatalError) reject(fatalError);
      else resolve();
    };

    const fail = (error: Error): void => {
      if (!fatalError) fatalError = error;
      inputEnded = true;
      options.input.pause();
      pending -= queue.length;
      queue.length = 0;
      inputChunks.length = 0;
      inputBuffer = new Uint8Array(0);
      finishIfReady();
    };

    const writeResponse = async (response: RpcResponse): Promise<void> => {
      const frame = encodeResponse(response, maxFrameBytes);
      if (!options.output.write(frame)) {
        await new Promise<void>((writeResolve, writeReject) => {
          const onDrain = (): void => {
            options.output.off('error', onError);
            writeResolve();
          };
          const onError = (error: unknown): void => {
            options.output.off('drain', onDrain);
            writeReject(error instanceof Error ? error : new Error('IPC output failed.'));
          };
          options.output.once('drain', onDrain);
          options.output.once('error', onError);
        });
      }
    };

    const rememberRequestId = (requestId: string): void => {
      seenRequestIds.set(requestId, true);
      if (seenRequestIds.size > rememberedRequestIds) {
        const oldest = seenRequestIds.keys().next().value as string | undefined;
        if (oldest !== undefined) seenRequestIds.delete(oldest);
      }
    };

    const pump = (): void => {
      while (!fatalError && active < maxConcurrent && queue.length > 0) {
        const request = queue.shift();
        if (!request) continue;
        active += 1;
        void Promise.resolve()
          .then(() => {
            if (request.op === 'HEALTH' && !request.accountId) return { status: 'ok', timestamp: new Date().toISOString() };
            return options.handleRequest(request);
          })
          .then(async (result) => {
            if (replayedRequestIds.has(request.id)) return;
            await writeResponse({ v: 1, requestId: request.id, ok: true, result });
          })
          .catch(async (error: unknown) => {
            if (replayedRequestIds.has(request.id)) return;
            if (error instanceof IpcProtocolError && error.code === 'SECRET_FIELD') {
              await writeResponse(safeErrorResponse(request.id, 'SECURITY_VIOLATION', 'Response contained a prohibited field.'));
              return;
            }
            if (error instanceof IpcProtocolError && error.code === 'FRAME_TOO_LARGE') {
              await writeResponse(safeErrorResponse(request.id, 'RESPONSE_TOO_LARGE', 'Response exceeded the IPC frame limit.'));
              return;
            }
            if (error instanceof RpcFailure && /^[A-Z0-9_:-]{1,64}$/.test(error.code)) {
              await writeResponse(safeErrorResponse(request.id, error.code, 'Sidecar connector operation failed.', error.retryable));
              return;
            }
            await writeResponse(safeErrorResponse(request.id, 'INTERNAL_ERROR', 'Sidecar request failed.'));
          })
          .catch((error: unknown) => {
            fail(error instanceof Error ? error : new Error('IPC output failed.'));
          })
          .finally(() => {
            active -= 1;
            pending -= 1;
            inFlightRequestIds.delete(request.id);
            replayedRequestIds.delete(request.id);
            if (pausedForBackpressure && pending <= Math.floor(maxPending / 2)) {
              pausedForBackpressure = false;
              processBuffer();
              if (!inputEnded) options.input.resume();
            }
            pump();
            finishIfReady();
          });
      }
      finishIfReady();
    };

    const acceptLine = (line: Uint8Array): void => {
      const normalizedLine = line.length > 0 && line[line.length - 1] === 13 ? line.subarray(0, -1) : line;
      let request: RpcRequest;
      try {
        request = parseRequestFrame(new TextDecoder().decode(normalizedLine), maxFrameBytes);
      } catch (error) {
        fail(error instanceof Error ? error : new IpcProtocolError('MALFORMED_JSON', 'IPC frame is invalid.'));
        return;
      }

      if (seenRequestIds.has(request.id) || inFlightRequestIds.has(request.id)) {
        if (inFlightRequestIds.has(request.id)) replayedRequestIds.add(request.id);
        void writeResponse(safeErrorResponse(request.id, 'REPLAY_DETECTED', 'IPC request id was already used.'))
          .catch((error: unknown) => fail(error instanceof Error ? error : new Error('IPC output failed.')));
        return;
      }
      if (pending >= maxPending) {
        options.input.pause();
        pausedForBackpressure = true;
        return;
      }
      rememberRequestId(request.id);
      inFlightRequestIds.add(request.id);
      queue.push(request);
      pending += 1;
      if (pending >= maxPending) {
        options.input.pause();
        pausedForBackpressure = true;
      }
      pump();
    };

    function processBuffer(): void {
      while (!fatalError && pending < maxPending && inputChunks.length > 0) {
        const current = inputChunks[0];
        const newlineIndex = current.bytes.indexOf(10, current.offset);
        const segmentEnd = newlineIndex < 0 ? current.bytes.byteLength : newlineIndex;
        const segment = current.bytes.subarray(current.offset, segmentEnd);
        if (inputBuffer.byteLength + segment.byteLength > maxFrameBytes) {
          fail(new IpcProtocolError('FRAME_TOO_LARGE', 'Incoming IPC frame exceeds the configured byte limit.'));
          break;
        }
        if (segment.byteLength > 0) {
          const combined = new Uint8Array(inputBuffer.byteLength + segment.byteLength);
          combined.set(inputBuffer, 0);
          combined.set(segment, inputBuffer.byteLength);
          inputBuffer = combined;
        }

        if (newlineIndex < 0) {
          inputChunks.shift();
          break;
        }
        current.offset = newlineIndex + 1;
        const line = inputBuffer;
        inputBuffer = new Uint8Array(0);
        acceptLine(line);
        if (current.offset >= current.bytes.byteLength) inputChunks.shift();
      }
      if (pending >= maxPending && !pausedForBackpressure) {
        pausedForBackpressure = true;
        options.input.pause();
      }
      if (inputEnded && pending < maxPending && (inputBuffer.length > 0 || inputChunks.length > 0) && !fatalError) {
        fail(new IpcProtocolError('MISSING_NEWLINE', 'Final IPC frame is missing its newline delimiter.'));
      }
    }

    const onData = (chunk: unknown): void => {
      const bytes = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk;
      if (!(bytes instanceof Uint8Array)) {
        fail(new IpcProtocolError('INVALID_INPUT', 'IPC input stream returned an unsupported chunk type.'));
        return;
      }
      inputChunks.push({ bytes, offset: 0 });
      processBuffer();
    };
    const onEnd = (): void => {
      inputEnded = true;
      processBuffer();
      finishIfReady();
    };
    const onInputError = (error: unknown): void => fail(error instanceof Error ? error : new Error('IPC input failed.'));
    const onOutputError = (error: unknown): void => fail(error instanceof Error ? error : new Error('IPC output failed.'));
    const cleanup = (): void => {
      options.input.off('data', onData);
      options.input.off('end', onEnd);
      options.input.off('error', onInputError);
      options.output.off('error', onOutputError);
    };

    options.input.on('data', onData);
    options.input.once('end', onEnd);
    options.input.once('error', onInputError);
    options.output.once('error', onOutputError);
  });
}

export function runStdioTransport(handleRequest: StdioTransportOptions['handleRequest']): Promise<void> {
  const runtime = globalThis as typeof globalThis & { process?: { stdin: StdioReadable; stdout: StdioWritable } };
  if (!runtime.process) throw new Error('Node.js process streams are unavailable.');
  return serveStdioTransport({ input: runtime.process.stdin, output: runtime.process.stdout, handleRequest });
}
