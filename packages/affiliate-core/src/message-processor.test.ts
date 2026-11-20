import assert from "node:assert/strict";
import test from "node:test";

import { processMessageContent } from "./message-processor.ts";
import {
  createShopeeUrlResolver,
  type HopResponse,
  type PinnedHopRequest,
  type ResolverAddress,
} from "./resolver.ts";

const SAFE_ADDRESS: ResolverAddress = { address: "8.8.8.8", family: 4 };
const PRODUCT_URL = "https://shopee.vn/product-i.700.800";

function affiliateUrl(origin?: string, duplicate = false): string {
  const url = new URL("https://s.shopee.vn/an_redir");
  if (origin !== undefined) url.searchParams.append("origin_link", origin);
  if (duplicate && origin !== undefined) url.searchParams.append("origin_link", origin);
  return url.toString();
}

function makeResolver() {
  const requests: PinnedHopRequest[] = [];
  const resolve = createShopeeUrlResolver({
    resolve_addresses: async () => [SAFE_ADDRESS],
    request: async (request): Promise<HopResponse> => {
      requests.push(request);
      if (request.url.pathname === "/short-ok") {
        return { status_code: 302, location: PRODUCT_URL, bytes_read: 0 };
      }
      if (request.url.pathname === "/short-no-origin") {
        return { status_code: 302, location: "https://s.shopee.vn/an_redir", bytes_read: 0 };
      }
      if (request.url.pathname === "/short-fail") {
        return { status_code: 404, location: null, bytes_read: 0 };
      }
      return { status_code: 200, location: null, bytes_read: 0 };
    },
  });
  return { resolve, requests };
}

const variantUrl = `https://shopee.vn/product-i.108.208?extraParams=${encodeURIComponent(JSON.stringify({ display_model_id: "7" }))}`;
const validAffiliateUrl = affiliateUrl("https://shopee.vn/product-i.107.207");
const variantAffiliateUrl = affiliateUrl(variantUrl);

const fixtures: Array<{
  label: string;
  input: unknown;
  candidates: number;
  status: "READY" | "NEEDS_REVIEW" | "UNSUPPORTED";
  diagnostic?: string;
}> = [
  { label: "product path", input: "https://shopee.vn/product/101/201", candidates: 1, status: "READY" },
  { label: "mixed case scheme and host", input: "HTTPS://SHOPEE.VN/product-i.102.202", candidates: 1, status: "READY" },
  { label: "Unicode slug and prose", input: "Ưu đãi: https://shopee.vn/áo-phông-i.103.203 nhé!", candidates: 1, status: "READY" },
  { label: "multiple product links", input: "A https://shopee.vn/product-i.104.204 B https://www.shopee.vn/product/105/205", candidates: 2, status: "READY" },
  { label: "encoded whole URL", input: encodeURIComponent("https://shopee.vn/product-i.106.206"), candidates: 1, status: "READY" },
  { label: "affiliate tracking query", input: "https://shopee.vn/product-i.107.207?affiliate_id=synthetic", candidates: 1, status: "READY" },
  { label: "affiliate wrapper with origin", input: validAffiliateUrl, candidates: 1, status: "READY" },
  { label: "affiliate wrapper variant warning", input: variantAffiliateUrl, candidates: 1, status: "NEEDS_REVIEW" },
  { label: "affiliate wrapper without origin", input: "https://s.shopee.vn/an_redir", candidates: 0, status: "UNSUPPORTED", diagnostic: "AFFILIATE_ORIGIN_UNSUPPORTED" },
  { label: "duplicate affiliate origins", input: affiliateUrl("https://shopee.vn/product-i.109.209", true), candidates: 0, status: "UNSUPPORTED", diagnostic: "AFFILIATE_ORIGIN_UNSUPPORTED" },
  { label: "malformed product path", input: "https://shopee.vn/product/110/name", candidates: 0, status: "UNSUPPORTED", diagnostic: "UNSUPPORTED_URL" },
  { label: "unsupported domain", input: "https://example.test/product-i.111.211", candidates: 0, status: "UNSUPPORTED", diagnostic: "UNSUPPORTED_URL" },
  { label: "variant metadata requires review", input: variantUrl, candidates: 1, status: "NEEDS_REVIEW" },
  { label: "short Shopee URL resolves with mock", input: "https://s.shopee.vn/short-ok", candidates: 1, status: "READY" },
  { label: "short URL resolution fails closed", input: "https://s.shopee.vn/short-fail", candidates: 0, status: "UNSUPPORTED", diagnostic: "SHORT_LINK_RESOLUTION_FAILED" },
  { label: "resolved affiliate URL without origin fails closed", input: "https://s.shopee.vn/short-no-origin", candidates: 0, status: "UNSUPPORTED", diagnostic: "AFFILIATE_ORIGIN_UNSUPPORTED" },
  { label: "unsupported content kind", input: { kind: "image", text: "not processed" }, candidates: 0, status: "UNSUPPORTED", diagnostic: "UNSUPPORTED_CONTENT_TYPE" },
  { label: "invalid text field", input: { kind: "text", text: 12 }, candidates: 0, status: "UNSUPPORTED", diagnostic: "INVALID_TEXT" },
  { label: "oversized text", input: { type: "TEXT", text: "x".repeat(100_001) }, candidates: 0, status: "UNSUPPORTED", diagnostic: "MESSAGE_TOO_LONG" },
  { label: "text without URLs", input: "Chào bạn, sản phẩm rất đẹp!", candidates: 0, status: "UNSUPPORTED", diagnostic: "NO_URLS" },
  { label: "balanced punctuation", input: "(https://shopee.vn/product-i.112.212).", candidates: 1, status: "READY" },
  { label: "HTTP product URL", input: "http://shopee.vn/product-i.113.213", candidates: 1, status: "READY" },
  { label: "encoded mixed-case URL", input: "HTTPS%3A%2F%2FSHOPEE.VN%2Fproduct-i.114.214", candidates: 1, status: "READY" },
  { label: "Unicode text with mixed-case product URL", input: "Mã giảm giá 🎁 HTTPS://WWW.SHOPEE.VN/product-i.115.215?utm_content=%E2%9C%93", candidates: 1, status: "READY" },
  { label: "other shortener is diagnostic only", input: "https://bit.ly/example", candidates: 0, status: "UNSUPPORTED", diagnostic: "UNSUPPORTED_URL" },
];

test("processes 25 mixed-case, Unicode, nested, tracking, and unsupported message fixtures", async () => {
  assert.equal(fixtures.length, 25);
  const mock = makeResolver();

  for (const fixture of fixtures) {
    const result = await processMessageContent(fixture.input, { resolveShortLink: mock.resolve });
    assert.equal(result.product_candidates.length, fixture.candidates, fixture.label);
    assert.equal(result.status, fixture.status, fixture.label);
    if (fixture.diagnostic) {
      assert.ok(result.diagnostics.some(({ code }) => code === fixture.diagnostic), fixture.label);
    }
  }

  assert.equal(mock.requests.length, 5, "only the Shopee short-link fixtures make bounded mock hops");
});

test("variant warnings become NEEDS_REVIEW and candidates never substitute affiliate URLs", async () => {
  const variant = await processMessageContent(variantUrl);
  assert.equal(variant.status, "NEEDS_REVIEW");
  assert.equal(variant.product_candidates[0]?.status, "NEEDS_REVIEW");
  assert.equal(variant.product_candidates[0]?.warnings[0]?.code, "VARIANT_SELECTION_NOT_PRESERVED");
  assert.equal("affiliate_url" in (variant.product_candidates[0] ?? {}), false);

  const missingOrigin = await processMessageContent("https://s.shopee.vn/an_redir");
  assert.equal(missingOrigin.status, "UNSUPPORTED");
  assert.equal(missingOrigin.product_candidates.length, 0);
  assert.equal(missingOrigin.diagnostics[0]?.code, "AFFILIATE_ORIGIN_UNSUPPORTED");
});

test("an origin-less an_redir is never sent to the resolver", async () => {
  let calls = 0;
  const resolver = async () => {
    calls += 1;
    return { ok: false as const, error: "HTTP_ERROR" as const };
  };
  const result = await processMessageContent("https://s.shopee.vn/an_redir", { resolveShortLink: resolver });
  assert.equal(calls, 0);
  assert.equal(result.diagnostics[0]?.code, "AFFILIATE_ORIGIN_UNSUPPORTED");
});

test("resolver exceptions become stable diagnostics instead of escaping the processor", async () => {
  const resolver = async () => { throw new Error("mock resolver failure"); };
  const result = await processMessageContent("https://s.shopee.vn/short-throw", { resolveShortLink: resolver });
  assert.equal(result.status, "UNSUPPORTED");
  assert.equal(result.diagnostics[0]?.code, "SHORT_LINK_RESOLUTION_FAILED");
});

test("unconfigured short-link resolution never performs an implicit lookup", async () => {
  const result = await processMessageContent("https://s.shopee.vn/short-unconfigured");
  assert.equal(result.status, "UNSUPPORTED");
  assert.equal(result.diagnostics[0]?.code, "SHORT_LINK_RESOLVER_UNAVAILABLE");
});

test("bounds UTF-8 message bytes and candidate count with stable diagnostics", async () => {
  const oversized = await processMessageContent("ệ".repeat(80_000));
  assert.equal(oversized.diagnostics[0]?.code, "MESSAGE_TOO_LARGE");

  const links = Array.from({ length: 65 }, (_, index) => `https://shopee.vn/product-i.${index + 1}.${index + 101}`).join(" ");
  const limited = await processMessageContent(links);
  assert.equal(limited.product_candidates.length, 64);
  assert.equal(limited.links_seen, 65);
  assert.ok(limited.diagnostics.some(({ code }) => code === "LINK_LIMIT"));
});
