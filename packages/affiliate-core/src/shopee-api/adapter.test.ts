import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error Node's source runner loads workspace TypeScript directly; the affiliate-core NodeNext config requires explicit import extensions.
import { createShopeeOpenApiAdapter, SHOPEE_AFFILIATE_GRAPHQL_ENDPOINT, type ShopeeFetch } from "./index.ts";

const FIXTURE_URL = "https://shopee.vn/redmi-note-i.123.456?utm_source=fixture";
const SYNTHETIC_AUTHORIZATION = "SHA256 Credential=fixture-app, Timestamp=1700000000, Signature=synthetic-signature";

function withAuthorization(authorization: string | null = SYNTHETIC_AUTHORIZATION) {
  return {
    authorizationProvider: {
      async createAuthorization({ requestBody, timestampSeconds }: { requestBody: string; timestampSeconds: number }) {
        assert.equal(timestampSeconds, 1_700_000_000);
        assert.match(requestBody, /generateShortLink/u);
        return authorization;
      },
    },
    now: () => 1_700_000_000_000,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("missing secure credentials disables the adapter with actionable guidance and no request", async () => {
  let calls = 0;
  const fetcher: ShopeeFetch = async () => {
    calls += 1;
    return jsonResponse({});
  };
  const adapter = createShopeeOpenApiAdapter({ fetcher });

  const result = await adapter.generateShortLink({ originUrl: FIXTURE_URL });
  assert.equal(result.ok, false);
  if (result.ok) assert.fail("expected disabled adapter");
  assert.equal(result.error.code, "CREDENTIALS_NOT_CONFIGURED");
  assert.match(result.error.message, /secure credential provider/u);
  assert.equal(result.error.retryable, false);
  assert.equal(calls, 0);
});

test("secure credential provider returning no configuration stays disabled without network", async () => {
  let calls = 0;
  const adapter = createShopeeOpenApiAdapter({
    ...withAuthorization(null),
    fetcher: async () => {
      calls += 1;
      return jsonResponse({});
    },
  });
  const result = await adapter.generateShortLink({ originUrl: FIXTURE_URL });

  assert.equal(result.ok, false);
  if (result.ok) assert.fail("expected disabled adapter");
  assert.equal(result.error.code, "CREDENTIALS_NOT_CONFIGURED");
  assert.equal(calls, 0);
});

test("browser/WebView runtimes are denied even when a backend signer is accidentally injected", async () => {
  const globals = globalThis as unknown as Record<string, unknown>;
  const previousWindow = globals.window;
  let calls = 0;
  globals.window = { document: {} };
  try {
    const adapter = createShopeeOpenApiAdapter({
      ...withAuthorization(),
      fetcher: async () => {
        calls += 1;
        return jsonResponse({});
      },
    });
    const result = await adapter.generateShortLink({ originUrl: FIXTURE_URL });
    assert.equal(result.ok, false);
    if (result.ok) assert.fail("expected browser runtime refusal");
    assert.equal(result.error.code, "BACKEND_RUNTIME_REQUIRED");
    assert.equal(calls, 0);
  } finally {
    if (previousWindow === undefined) delete globals.window;
    else globals.window = previousWindow;
  }
});

test("mock GraphQL response produces a bounded Shopee link and leaves attribution unverified", async () => {
  let capturedUrl = "";
  let capturedInit: RequestInit | undefined;
  const adapter = createShopeeOpenApiAdapter({
    ...withAuthorization(),
    fetcher: async (url, init) => {
      capturedUrl = url;
      capturedInit = init;
      return jsonResponse({ data: { generateShortLink: { shortLink: "https://shope.ee/synthetic-link" } } });
    },
  });
  const result = await adapter.generateShortLink({ originUrl: FIXTURE_URL, subIds: ["sample_01"] });

  assert.equal(capturedUrl, SHOPEE_AFFILIATE_GRAPHQL_ENDPOINT);
  assert.equal(capturedInit?.method, "POST");
  assert.equal(capturedInit?.redirect, "error");
  assert.equal(capturedInit?.credentials, "omit");
  assert.equal(capturedInit?.cache, "no-store");
  assert.equal(new Headers(capturedInit?.headers).get("authorization"), SYNTHETIC_AUTHORIZATION);
  assert.equal(typeof capturedInit?.signal, "object");
  const requestBody = JSON.parse(String(capturedInit?.body)) as { query: string };
  assert.equal(requestBody.query.includes('originUrl: "https://shopee.vn/product-i.123.456"'), true);
  assert.equal(requestBody.query.includes('subIds: ["sample_01"]'), true);

  assert.deepEqual(result, {
    ok: true,
    data: {
      shortLink: "https://shope.ee/synthetic-link",
      canonicalUrl: "https://shopee.vn/product-i.123.456",
      attribution: "UNVERIFIED",
    },
  });
  assert.equal(JSON.stringify(result).includes("synthetic-signature"), false);
});

test("variant loss warning is preserved and generated links never claim validated commission", async () => {
  const extraParams = encodeURIComponent(JSON.stringify({ display_model_id: "789" }));
  const adapter = createShopeeOpenApiAdapter({
    ...withAuthorization(),
    fetcher: async () => jsonResponse({ data: { generateShortLink: { shortLink: "https://shope.ee/synthetic-variant" } } }),
  });
  const result = await adapter.generateShortLink({
    originUrl: `https://shopee.vn/product-i.1.2?extraParams=${extraParams}`,
  });

  if (!result.ok) assert.fail(result.error.message);
  assert.equal(result.data.attribution, "UNVERIFIED");
  assert.match(result.data.variantWarning ?? "", /SKU/u);
});

test("network exceptions are sanitized and retryable", async () => {
  const adapter = createShopeeOpenApiAdapter({
    ...withAuthorization(),
    fetcher: async () => {
      throw new Error("private transport diagnostic");
    },
  });
  const result = await adapter.generateShortLink({ originUrl: FIXTURE_URL });

  assert.equal(result.ok, false);
  if (result.ok) assert.fail("expected network error");
  assert.equal(result.error.code, "NETWORK_ERROR");
  assert.equal(result.error.retryable, true);
  assert.equal(result.error.message.includes("private transport diagnostic"), false);
});

test("HTTP and GraphQL rate limits are classified without exposing response text", async () => {
  const httpLimited = createShopeeOpenApiAdapter({
    ...withAuthorization(),
    fetcher: async () => new Response("private body ignored", { status: 429 }),
  });
  const httpResult = await httpLimited.generateShortLink({ originUrl: FIXTURE_URL });
  assert.equal(httpResult.ok, false);
  if (httpResult.ok) assert.fail("expected rate limit");
  assert.equal(httpResult.error.code, "RATE_LIMITED");
  assert.equal(httpResult.error.retryable, true);
  assert.equal(httpResult.error.message.includes("private body ignored"), false);

  const graphQLError = createShopeeOpenApiAdapter({
    ...withAuthorization(),
    fetcher: async () => jsonResponse({ errors: [{ message: "opaque server detail", extensions: { code: "TOO_MANY_REQUESTS" } }] }),
  });
  const graphResult = await graphQLError.generateShortLink({ originUrl: FIXTURE_URL });
  assert.equal(graphResult.ok, false);
  if (graphResult.ok) assert.fail("expected GraphQL rate limit");
  assert.equal(graphResult.error.code, "RATE_LIMITED");
  assert.equal(graphResult.error.message.includes("opaque server detail"), false);
});

test("GraphQL errors and rejected credentials return fixed messages without raw diagnostics", async () => {
  const apiFailure = createShopeeOpenApiAdapter({
    ...withAuthorization(),
    fetcher: async () => jsonResponse({ errors: [{ message: "opaque server detail" }] }),
  });
  const apiResult = await apiFailure.generateShortLink({ originUrl: FIXTURE_URL });
  assert.equal(apiResult.ok, false);
  if (apiResult.ok) assert.fail("expected API error");
  assert.equal(apiResult.error.code, "API_ERROR");
  assert.equal(apiResult.error.message.includes("opaque server detail"), false);

  const rejected = createShopeeOpenApiAdapter({
    ...withAuthorization(),
    fetcher: async () => jsonResponse({ message: "credentials rejected" }, 403),
  });
  const rejectedResult = await rejected.generateShortLink({ originUrl: FIXTURE_URL });
  assert.equal(rejectedResult.ok, false);
  if (rejectedResult.ok) assert.fail("expected credential rejection");
  assert.equal(rejectedResult.error.code, "CREDENTIALS_REJECTED");
});

test("malformed authorization values are rejected before network", async () => {
  let calls = 0;
  const adapter = createShopeeOpenApiAdapter({
    ...withAuthorization("Authorization: fake\r\nX-Leak: blocked"),
    fetcher: async () => {
      calls += 1;
      return jsonResponse({});
    },
  });
  const result = await adapter.generateShortLink({ originUrl: FIXTURE_URL });
  assert.equal(result.ok, false);
  if (result.ok) assert.fail("expected authorization rejection");
  assert.equal(result.error.code, "AUTHORIZATION_UNAVAILABLE");
  assert.equal(calls, 0);
});

test("invalid input and sub IDs fail before requesting authorization or network", async () => {
  let authCalls = 0;
  let fetchCalls = 0;
  const dependencies = {
    authorizationProvider: {
      async createAuthorization() {
        authCalls += 1;
        return SYNTHETIC_AUTHORIZATION;
      },
    },
    fetcher: async () => {
      fetchCalls += 1;
      return jsonResponse({});
    },
  } satisfies Parameters<typeof createShopeeOpenApiAdapter>[0];
  const adapter = createShopeeOpenApiAdapter(dependencies);

  const badHost = await adapter.generateShortLink({ originUrl: "https://evil.test/product-i.1.2" });
  const badSubIds = await adapter.generateShortLink({ originUrl: FIXTURE_URL, subIds: ["injected&query=1"] });
  const tooManySubIds = await adapter.generateShortLink({ originUrl: FIXTURE_URL, subIds: ["1", "2", "3", "4", "5", "6"] });

  assert.equal(badHost.ok, false);
  if (badHost.ok) assert.fail("expected URL rejection");
  assert.equal(badHost.error.code, "INVALID_ORIGIN_URL");
  assert.equal(badSubIds.ok, false);
  if (badSubIds.ok) assert.fail("expected sub ID rejection");
  assert.equal(badSubIds.error.code, "INVALID_SUB_IDS");
  assert.equal(tooManySubIds.ok, false);
  if (tooManySubIds.ok) assert.fail("expected sub ID count rejection");
  assert.equal(tooManySubIds.error.code, "INVALID_SUB_IDS");
  assert.equal(authCalls, 0);
  assert.equal(fetchCalls, 0);
});

test("unsupported or oversized API response links and payloads fail closed", async () => {
  const maliciousLink = createShopeeOpenApiAdapter({
    ...withAuthorization(),
    fetcher: async () => jsonResponse({ data: { generateShortLink: { shortLink: "https://shopee.vn.evil.test/steal" } } }),
  });
  const badLinkResult = await maliciousLink.generateShortLink({ originUrl: FIXTURE_URL });
  assert.equal(badLinkResult.ok, false);
  if (badLinkResult.ok) assert.fail("expected link rejection");
  assert.equal(badLinkResult.error.code, "INVALID_RESPONSE");

  const oversized = createShopeeOpenApiAdapter({
    ...withAuthorization(),
    fetcher: async () => new Response(" ".repeat(65 * 1024), { status: 200 }),
  });
  const oversizedResult = await oversized.generateShortLink({ originUrl: FIXTURE_URL });
  assert.equal(oversizedResult.ok, false);
  if (oversizedResult.ok) assert.fail("expected response cap");
  assert.equal(oversizedResult.error.code, "INVALID_RESPONSE");
});
