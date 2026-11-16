import assert from "node:assert/strict";
import test from "node:test";

import {
  AFFILIATE_CONVERTER_STRATEGIES,
  convertAffiliateLink,
} from "../src/converters/index.ts";
import type { AffiliateConverterRequest, AffiliateConverterResponse } from "../../contracts/src/affiliate.ts";

function draft(
  overrides: Partial<AffiliateConverterRequest> = {},
): AffiliateConverterResponse {
  return convertAffiliateLink({
    mode: "DRAFT_AN_REDIR",
    originalUrl: "https://shopee.vn/product-i.123.456",
    affiliateId: "987654321",
    subId: "bonbon_test-1",
    ...overrides,
  });
}

function generated(result: AffiliateConverterResponse) {
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) assert.fail(result.error);
  assert.equal(result.data.mode, "DRAFT_AN_REDIR");
  if (result.data.mode !== "DRAFT_AN_REDIR") assert.fail("expected draft response");
  return result.data.generated;
}

test("draft strategy constructs the exact an_redir URL from canonical product URL", () => {
  const result = draft({
    originalUrl: "https://shopee.vn/redmi-note-12-i.78946027.47360009741?utm_source=synthetic",
  });
  const link = generated(result);

  assert.equal(link.canonicalUrl, "https://shopee.vn/product-i.78946027.47360009741");
  assert.equal(
    link.affiliateUrl,
    "https://s.shopee.vn/an_redir?origin_link=https%3A%2F%2Fshopee.vn%2Fproduct-i.78946027.47360009741&affiliate_id=987654321&sub_id=bonbon_test-1",
  );
  assert.equal(link.attribution, "UNVERIFIED");
});

test("origin_link is encoded once and caller query noise is not copied into output", () => {
  const input = "https://shopee.vn/product/001/002?utm_campaign=sample";
  const link = generated(draft({ originalUrl: input }));
  const output = new URL(link.affiliateUrl);

  assert.equal(output.searchParams.get("origin_link"), "https://shopee.vn/product-i.001.002");
  assert.equal(output.searchParams.getAll("origin_link").length, 1);
  assert.equal(output.searchParams.getAll("affiliate_id").length, 1);
  assert.equal(output.searchParams.getAll("sub_id").length, 1);
  assert.deepEqual([...output.searchParams.keys()], ["origin_link", "affiliate_id", "sub_id"]);
  assert.equal(output.search, `?origin_link=${encodeURIComponent("https://shopee.vn/product-i.001.002")}&affiliate_id=987654321&sub_id=bonbon_test-1`);
  assert.equal(output.search.includes("%253A"), false);
});

test("variant selection remains a warning and draft attribution remains unverified", () => {
  const extraParams = encodeURIComponent(JSON.stringify({ display_model_id: "0000042" }));
  const link = generated(draft({ originalUrl: `https://shopee.vn/product-i.1.2?extraParams=${extraParams}` }));

  assert.equal(link.attribution, "UNVERIFIED");
  assert.match(link.variantWarning ?? "", /SKU/u);
  assert.equal(link.affiliateUrl.includes("display_model_id"), false);
});

test("affiliate ID follows bounded ASCII numeric local policy", () => {
  for (const affiliateId of [undefined, "", "abc", "１２３", "123&sub_id=other", "1".repeat(21)]) {
    assert.deepEqual(draft({ affiliateId }), { ok: false, error: "INVALID_AFFILIATE_ID" });
  }
  assert.equal(generated(draft({ affiliateId: "0" })).attribution, "UNVERIFIED");
  assert.equal(generated(draft({ affiliateId: "9".repeat(20) })).attribution, "UNVERIFIED");
});

test("sub_id follows bounded ASCII allowlist local policy", () => {
  for (const subId of [undefined, "", "has space", "x&affiliate_id=1", "tiếngviệt", "x".repeat(65)]) {
    assert.deepEqual(draft({ subId }), { ok: false, error: "INVALID_SUB_ID" });
  }
  assert.equal(generated(draft({ subId: "A-z_09" })).affiliateUrl.endsWith("sub_id=A-z_09"), true);
  assert.equal(generated(draft({ subId: "x".repeat(64) })).attribution, "UNVERIFIED");
});

test("nested an_redir, untrusted hosts, schemes, and redirect/query injection fail closed", () => {
  const nested = `https://s.shopee.vn/an_redir?origin_link=${encodeURIComponent("https://shopee.vn/product-i.1.2")}`;
  for (const originalUrl of [
    nested,
    "https://evil-shopee.vn/product-i.1.2",
    "https://shopee.vn.evil.test/product-i.1.2",
    "javascript:alert(1)",
    "https://shopee.vn/product-i.1.2?origin_link=https%3A%2F%2Fevil.test",
    "https://shopee.vn/product-i.1.2?affiliate_id=attacker",
    "https://shopee.vn/product-i.1.2?sub_id=injected",
    "https://shopee.vn/product-i.1.2?redirect_url=https%3A%2F%2Fevil.test",
  ]) {
    assert.deepEqual(draft({ originalUrl }), { ok: false, error: "INVALID_ORIGIN_URL" }, originalUrl);
  }
});

test("OFFICIAL_API reports unavailable without fabricating a link or attribution", () => {
  assert.deepEqual(convertAffiliateLink({ mode: "OFFICIAL_API" }), {
    ok: true,
    data: {
      mode: "OFFICIAL_API",
      status: "UNAVAILABLE",
      reason: "NOT_CONFIGURED",
      attribution: "UNVERIFIED",
    },
  });
});

test("DISABLED returns no affiliate URL", () => {
  const result = convertAffiliateLink({
    mode: "DISABLED",
    originalUrl: "https://shopee.vn/product-i.1.2",
    affiliateId: "123",
    subId: "fixture",
  });
  assert.deepEqual(result, { ok: true, data: { mode: "DISABLED", status: "DISABLED" } });
  if (result.ok) assert.equal("affiliateUrl" in result.data, false);
});

test("strategy registry selects all documented modes and rejects unknown modes", () => {
  assert.deepEqual(Object.keys(AFFILIATE_CONVERTER_STRATEGIES), ["DRAFT_AN_REDIR", "OFFICIAL_API", "DISABLED"]);
  assert.equal(AFFILIATE_CONVERTER_STRATEGIES.DRAFT_AN_REDIR.mode, "DRAFT_AN_REDIR");
  assert.equal(AFFILIATE_CONVERTER_STRATEGIES.OFFICIAL_API.mode, "OFFICIAL_API");
  assert.equal(AFFILIATE_CONVERTER_STRATEGIES.DISABLED.mode, "DISABLED");
  assert.deepEqual(convertAffiliateLink({ mode: "OTHER" as AffiliateConverterRequest["mode"] }), {
    ok: false,
    error: "UNSUPPORTED_MODE",
  });
});
