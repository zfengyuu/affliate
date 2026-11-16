import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { IncomingMessage, RequestOptions as HttpRequestOptions, ClientRequest } from "node:http";
import { request as httpsRequest } from "node:https";

import {
  createPinnedHttpsTransport,
  createShopeeUrlResolver,
  SHOPEE_RESOLVER_LIMITS,
  type HopResponse,
  type PinnedHopRequest,
  type ResolverAddress,
  type ResolverDependencies,
  type ResolverErrorCode,
} from "../src/resolver.ts";

const SAFE_IPV4: ResolverAddress = { address: "8.8.8.8", family: 4 };
const SAFE_IPV6: ResolverAddress = { address: "2606:4700:4700::1111", family: 6 };
const OK_RESPONSE: HopResponse = { status_code: 200, location: null, bytes_read: 0 };
const START_URL = "https://shopee.vn/short";

type HarnessOptions = {
  lookup?: (hostname: string, index: number) => Promise<readonly ResolverAddress[]>;
  request?: (request: PinnedHopRequest, index: number) => Promise<HopResponse>;
  timeout_ms?: number;
};

function makeHarness(options: HarnessOptions = {}) {
  const lookups: string[] = [];
  const requests: PinnedHopRequest[] = [];
  const dependencies: ResolverDependencies = {
    resolve_addresses: async (hostname) => {
      lookups.push(hostname);
      return options.lookup ? options.lookup(hostname, lookups.length) : [SAFE_IPV4];
    },
    request: async (request) => {
      requests.push(request);
      return options.request ? options.request(request, requests.length) : OK_RESPONSE;
    },
  };
  return {
    lookups,
    requests,
    resolve: createShopeeUrlResolver(dependencies, { timeout_ms: options.timeout_ms }),
  };
}

function expectError(result: Awaited<ReturnType<ReturnType<typeof createShopeeUrlResolver>>>, code: ResolverErrorCode) {
  assert.deepEqual(result, { ok: false, error: code });
}

test("accepts public IPv4 and IPv6 DNS answers and pins one validated address per hop", async () => {
  const hosts = ["shopee.vn", "www.shopee.vn", "s.shopee.vn"];
  for (const [index, host] of hosts.entries()) {
    const address = index % 2 === 0 ? SAFE_IPV4 : SAFE_IPV6;
    const harness = makeHarness({ lookup: async () => [address] });
    const result = await harness.resolve(`https://${host}/short`);
    assert.equal(result.ok, true);
    assert.equal(harness.requests.length, 1);
    assert.equal(harness.requests[0]?.address, address.address);
    assert.equal(harness.requests[0]?.family, address.family);
  }

  const noAnswers = makeHarness({ lookup: async () => [] });
  expectError(await noAnswers.resolve(START_URL), "DNS_FAILED");
  assert.equal(noAnswers.requests.length, 0);
});

test("rejects private, loopback, link-local, multicast, unspecified, reserved, metadata, and mapped IP answers", async () => {
  const forbidden: ResolverAddress[] = [
    { address: "0.1.2.3", family: 4 },
    { address: "10.0.0.1", family: 4 },
    { address: "100.64.0.1", family: 4 },
    { address: "127.0.0.1", family: 4 },
    { address: "169.254.169.254", family: 4 },
    { address: "172.31.0.1", family: 4 },
    { address: "192.0.2.1", family: 4 },
    { address: "192.168.1.1", family: 4 },
    { address: "198.18.0.1", family: 4 },
    { address: "224.0.0.1", family: 4 },
    { address: "240.0.0.1", family: 4 },
    { address: "255.255.255.255", family: 4 },
    { address: "::", family: 6 },
    { address: "::1", family: 6 },
    { address: "::ffff:127.0.0.1", family: 6 },
    { address: "::ffff:8.8.8.8", family: 6 },
    { address: "64:ff9b::a9fe:a9fe", family: 6 },
    { address: "100::1", family: 6 },
    { address: "2001:db8::1", family: 6 },
    { address: "2002::1", family: 6 },
    { address: "3fff::1", family: 6 },
    { address: "fc00::1", family: 6 },
    { address: "fe80::1", family: 6 },
    { address: "ff02::1", family: 6 },
    { address: "5f00::1", family: 6 },
  ];

  for (const address of forbidden) {
    const harness = makeHarness({ lookup: async () => [address] });
    expectError(await harness.resolve(START_URL), "FORBIDDEN_ADDRESS");
    assert.equal(harness.requests.length, 0, address.address);
  }
});

test("rejects mixed DNS answers and revalidates every redirect target before transport", async () => {
  const mixed = makeHarness({
    lookup: async () => [SAFE_IPV4, { address: "127.0.0.1", family: 4 }],
  });
  expectError(await mixed.resolve(START_URL), "FORBIDDEN_ADDRESS");
  assert.equal(mixed.requests.length, 0);

  const rebinding = makeHarness({
    lookup: async (_hostname, index) => index === 1 ? [SAFE_IPV4] : [{ address: "169.254.169.254", family: 4 }],
    request: async () => ({ status_code: 302, location: "https://shopee.vn/next", bytes_read: 0 }),
  });
  expectError(await rebinding.resolve(START_URL), "FORBIDDEN_ADDRESS");
  assert.deepEqual(rebinding.lookups, ["shopee.vn", "shopee.vn"]);
  assert.equal(rebinding.requests.length, 1);
  assert.equal(rebinding.requests[0]?.address, SAFE_IPV4.address);
});

test("rejects unsupported schemes, hosts, credentials, and non-default ports before DNS", async () => {
  const cases: Array<[string, ResolverErrorCode]> = [
    ["http://shopee.vn/short", "UNSUPPORTED_SCHEME"],
    ["https://localhost/short", "UNSUPPORTED_HOST"],
    ["https://127.0.0.1/short", "UNSUPPORTED_HOST"],
    ["https://shopee.vn.attacker.test/short", "UNSUPPORTED_HOST"],
    ["https://user:pass@shopee.vn/short", "CREDENTIALS_NOT_ALLOWED"],
    ["https://shopee.vn/short?access_token=synthetic", "CREDENTIALS_NOT_ALLOWED"],
    ["https://shopee.vn/short?api_key=synthetic", "CREDENTIALS_NOT_ALLOWED"],
    ["https://shopee.vn/short?client_secret=synthetic", "CREDENTIALS_NOT_ALLOWED"],
    ["https://shopee.vn/short?cookie=synthetic", "CREDENTIALS_NOT_ALLOWED"],
    ["https://shopee.vn/short?oauth_signature=synthetic", "CREDENTIALS_NOT_ALLOWED"],
    ["https://shopee.vn/short?sig=synthetic", "CREDENTIALS_NOT_ALLOWED"],
    ["https://shopee.vn:8443/short", "NON_DEFAULT_PORT"],
  ];
  for (const [url, error] of cases) {
    const harness = makeHarness();
    expectError(await harness.resolve(url), error);
    assert.equal(harness.lookups.length, 0, url);
  }
});

test("accepts a WHATWG-normalized HTTPS default port", async () => {
  const harness = makeHarness();
  const result = await harness.resolve("https://shopee.vn:443/short?design=synthetic");
  assert.deepEqual(result, {
    ok: true,
    final_url: `${START_URL}?design=synthetic`,
    redirects_followed: 0,
    final_method: "HEAD",
  });
  assert.deepEqual(harness.lookups, ["shopee.vn"]);
});

test("detects redirect loops and enforces no more than three redirect transitions", async () => {
  const loop = makeHarness({
    request: async (request) => ({
      status_code: 302,
      location: request.url.pathname === "/short" ? "/next" : "/short",
      bytes_read: 0,
    }),
  });
  expectError(await loop.resolve(START_URL), "REDIRECT_LOOP");
  assert.equal(loop.requests.length, 2);

  const maximum = makeHarness({
    request: async (request) => {
      const index = Number(request.url.pathname.replace("/hop/", ""));
      return index < 3
        ? { status_code: 302, location: `/hop/${index + 1}`, bytes_read: 0 }
        : OK_RESPONSE;
    },
  });
  const success = await maximum.resolve("https://shopee.vn/hop/0");
  assert.deepEqual(success, {
    ok: true,
    final_url: "https://shopee.vn/hop/3",
    redirects_followed: 3,
    final_method: "HEAD",
  });
  assert.equal(maximum.requests.length, 4);

  const excessive = makeHarness({
    request: async (request) => {
      const index = Number(request.url.pathname.replace("/hop/", ""));
      return { status_code: 302, location: `/hop/${index + 1}`, bytes_read: 0 };
    },
  });
  expectError(await excessive.resolve("https://shopee.vn/hop/0"), "TOO_MANY_REDIRECTS");
  assert.equal(excessive.requests.length, 4);
});

test("rejects a disallowed redirect target before resolving or requesting it", async () => {
  for (const [location, error] of [
    ["http://shopee.vn/next", "UNSUPPORTED_SCHEME"],
    ["https://evil.example/next", "UNSUPPORTED_HOST"],
    ["https://user:pass@www.shopee.vn/next", "CREDENTIALS_NOT_ALLOWED"],
    ["https://www.shopee.vn:444/next", "NON_DEFAULT_PORT"],
  ] as const) {
    const harness = makeHarness({
      request: async () => ({ status_code: 302, location, bytes_read: 0 }),
    });
    expectError(await harness.resolve(START_URL), error);
    assert.equal(harness.requests.length, 1);
    assert.deepEqual(harness.lookups, ["shopee.vn"]);
  }

  const missingLocation = makeHarness({
    request: async () => ({ status_code: 302, location: null, bytes_read: 0 }),
  });
  expectError(await missingLocation.resolve(START_URL), "INVALID_REDIRECT");
});

test("uses HEAD then bounded GET fallback with the same pinned address", async () => {
  const harness = makeHarness({
    request: async (request) => request.method === "HEAD"
      ? { status_code: 405, location: null, bytes_read: 0 }
      : OK_RESPONSE,
  });
  const result = await harness.resolve(START_URL);
  assert.deepEqual(result, {
    ok: true,
    final_url: START_URL,
    redirects_followed: 0,
    final_method: "GET",
  });
  assert.deepEqual(harness.requests.map((request) => request.method), ["HEAD", "GET"]);
  assert.ok(harness.requests.every((request) => request.address === SAFE_IPV4.address));
  assert.ok(harness.requests.every((request) => request.max_response_bytes === SHOPEE_RESOLVER_LIMITS.maxResponseBytes));
});

test("enforces the response-size cap and one total timeout across DNS and redirects", async () => {
  const oversized = makeHarness({
    request: async () => ({
      status_code: 200,
      location: null,
      bytes_read: SHOPEE_RESOLVER_LIMITS.maxResponseBytes + 1,
    }),
  });
  expectError(await oversized.resolve(START_URL), "RESPONSE_TOO_LARGE");

  const pendingDns = makeHarness({
    timeout_ms: 15,
    lookup: async () => new Promise<readonly ResolverAddress[]>(() => undefined),
  });
  expectError(await pendingDns.resolve(START_URL), "TIMEOUT");
  assert.equal(pendingDns.requests.length, 0);

  const slowRedirects = makeHarness({
    timeout_ms: 35,
    request: async (_request, index) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { status_code: 302, location: `/slow/${index + 1}`, bytes_read: 0 };
    },
  });
  expectError(await slowRedirects.resolve("https://shopee.vn/slow/1"), "TIMEOUT");
});

test("rejects unsupported DNS records and does not accept a stale/rebound pin", async () => {
  const invalidFamily = makeHarness({
    lookup: async () => [{ address: "8.8.8.8", family: 6 }],
  });
  expectError(await invalidFamily.resolve(START_URL), "FORBIDDEN_ADDRESS");
  assert.equal(invalidFamily.requests.length, 0);
  assert.equal(SHOPEE_RESOLVER_LIMITS.totalTimeoutMs, 5_000);
});

test("pinned HTTPS transport preserves host TLS identity, pins socket lookup, caps streaming body, and sends no credentials", async () => {
  let capturedOptions: Record<string, unknown> | undefined;
  const fakeRequester = ((options: unknown, callback: (response: IncomingMessage) => void) => {
    capturedOptions = options as Record<string, unknown>;
    const fakeRequest = Object.assign(new EventEmitter(), {
      end: () => {
        const fakeResponse = Object.assign(new EventEmitter(), {
          statusCode: 200,
          headers: {},
          destroy: () => undefined,
        }) as unknown as IncomingMessage;
        queueMicrotask(() => {
          callback(fakeResponse);
          fakeResponse.emit("data", Buffer.alloc(SHOPEE_RESOLVER_LIMITS.maxResponseBytes + 1));
        });
      },
      destroy: () => undefined,
    }) as unknown as ClientRequest;
    return fakeRequest;
  }) as unknown as typeof httpsRequest;

  const transport = createPinnedHttpsTransport(fakeRequester);
  const controller = new AbortController();
  await assert.rejects(transport({
    url: new URL(START_URL),
    address: SAFE_IPV4.address,
    family: 4,
    method: "GET",
    max_response_bytes: SHOPEE_RESOLVER_LIMITS.maxResponseBytes,
    signal: controller.signal,
  }), /RESPONSE_TOO_LARGE/u);

  assert.ok(capturedOptions);
  assert.equal(capturedOptions.hostname, "shopee.vn");
  assert.equal(capturedOptions.servername, "shopee.vn");
  assert.equal(capturedOptions.rejectUnauthorized, true);
  assert.equal(capturedOptions.agent, false);
  assert.equal(capturedOptions.headers, undefined);
  assert.equal(capturedOptions.auth, undefined);

  const lookup = capturedOptions.lookup as NonNullable<HttpRequestOptions["lookup"]>;
  const pinned = await new Promise<{ address: string; family?: number }[]>((resolve, reject) => {
    lookup("shopee.vn", { all: true }, (error, address) => {
      if (error !== null) reject(error);
      else if (Array.isArray(address)) resolve(address);
      else reject(new Error("all:true lookup did not return address array"));
    });
  });
  assert.deepEqual(pinned, [{ address: SAFE_IPV4.address, family: SAFE_IPV4.family }]);

  const mismatch = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
    lookup("evil.example", { all: false }, (error) => resolve(error));
  });
  assert.equal(mismatch?.code, "EHOSTUNREACH");
});
