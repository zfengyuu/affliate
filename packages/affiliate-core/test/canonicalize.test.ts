import assert from "node:assert/strict";
import test from "node:test";

import { canonicalizeShopeeUrl, type CanonicalizeResult } from "../src/canonicalize.ts";

function success(input: unknown): Extract<CanonicalizeResult, { ok: true }> {
  const result = canonicalizeShopeeUrl(input);
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) assert.fail(result.error);
  return result;
}

function assertError(input: unknown, error: string): void {
  const result = canonicalizeShopeeUrl(input);
  assert.deepEqual(result, { ok: false, error });
}

function extraParamsQuery(json: string): string {
  return `extraParams=${encodeURIComponent(json)}`;
}

test("canonicalizes long-slug and product-path URLs without changing string IDs", () => {
  const longSlug = success("https://shopee.vn/xiaomi-redmi-note-12-i.78946027.47360009741?utm_source=fixture");
  assert.equal(longSlug.shopId, "78946027");
  assert.equal(longSlug.itemId, "47360009741");
  assert.equal(longSlug.canonicalUrl, "https://shopee.vn/product-i.78946027.47360009741");
  assert.equal(longSlug.selectedModelId, null);
  assert.deepEqual(longSlug.warnings, []);

  const productPath = success("https://www.shopee.vn/product/000123/00000000000000000042?utm_campaign=fixture");
  assert.equal(productPath.shopId, "000123");
  assert.equal(productPath.itemId, "00000000000000000042");
  assert.equal(productPath.canonicalUrl, "https://shopee.vn/product-i.000123.00000000000000000042");
});

test("preserves extraParams display_model_id as metadata and warns that canonical URL drops the SKU", () => {
  const params = JSON.stringify({ display_model_id: "315348985571", other: "kept out of canonical URL" });
  const result = success(`https://shopee.vn/long-slug-i.78946027.47360009741?${extraParamsQuery(params)}`);

  assert.equal(result.selectedModelId, "315348985571");
  assert.equal(result.canonicalUrl, "https://shopee.vn/product-i.78946027.47360009741");
  assert.equal(result.canonicalUrl.includes("display_model_id"), false);
  assert.deepEqual(result.warnings.map(({ code }) => code), ["VARIANT_SELECTION_NOT_PRESERVED"]);
  assert.match(result.warnings[0]?.message ?? "", /SKU/u);
});

test("supports percent-encoded whole URLs and percent-encoded query JSON", () => {
  const url = `https://shopee.vn/product/0007/0008?${extraParamsQuery(JSON.stringify({ display_model_id: "0009" }))}`;
  const encodedWholeUrl = encodeURIComponent(url);
  const result = success(encodedWholeUrl);

  assert.equal(result.shopId, "0007");
  assert.equal(result.itemId, "0008");
  assert.equal(result.selectedModelId, "0009");
  assert.equal(result.canonicalUrl, "https://shopee.vn/product-i.0007.0008");
  assert.equal(result.warnings.length, 1);
});

test("accepts a double-encoded extraParams JSON value once and preserves a 20-digit numeric token exactly", () => {
  const numericId = "12345678901234567890";
  // Use the exact JSON number token to ensure the canonicalizer keeps the ID
  // lexical and never converts it through a JavaScript number.
  const exactJson = `{"display_model_id":${numericId}}`;

  const encodedJsonTwice = encodeURIComponent(encodeURIComponent(exactJson));
  const result = success(`https://shopee.vn/product-i.1.2?extraParams=${encodedJsonTwice}`);
  assert.equal(result.selectedModelId, numericId);
  assert.equal(result.warnings.length, 1);
});

test("canonical URL is stable and contains only the original shop/item identifiers", () => {
  const original = success("https://shopee.vn/long-product-slug-2024-i.00000000000000000001.99999999999999999999?utm_source=x");
  const repeated = success(original.canonicalUrl);

  assert.equal(original.shopId, "00000000000000000001");
  assert.equal(original.itemId, "99999999999999999999");
  assert.equal(original.canonicalUrl, "https://shopee.vn/product-i.00000000000000000001.99999999999999999999");
  assert.equal(repeated.canonicalUrl, original.canonicalUrl);
  assert.equal(repeated.shopId, original.shopId);
  assert.equal(repeated.itemId, original.itemId);
  assert.equal(repeated.selectedModelId, null);
  assert.deepEqual(repeated.warnings, []);
});

test("fails closed on malformed or unsupported extraParams values", () => {
  const cases: Array<[string, string]> = [
    ["https://shopee.vn/product-i.1.2?extraParams=", "MALFORMED_EXTRA_PARAMS"],
    ["https://shopee.vn/product-i.1.2?extraParams=%7Bdisplay_model_id%3A%221%22%7D", "MALFORMED_EXTRA_PARAMS"],
    [`https://shopee.vn/product-i.1.2?${extraParamsQuery("null")}`, "MALFORMED_EXTRA_PARAMS"],
    [`https://shopee.vn/product-i.1.2?${extraParamsQuery("[]")}`, "MALFORMED_EXTRA_PARAMS"],
    [`https://shopee.vn/product-i.1.2?${extraParamsQuery(JSON.stringify({ display_model_id: "sku-1" }))}`, "MALFORMED_EXTRA_PARAMS"],
    [`https://shopee.vn/product-i.1.2?${extraParamsQuery('{"display_model_id":1.5}')}`, "MALFORMED_EXTRA_PARAMS"],
    [`https://shopee.vn/product-i.1.2?${extraParamsQuery('{"display_model_id":1e3}')}`, "MALFORMED_EXTRA_PARAMS"],
    [`https://shopee.vn/product-i.1.2?${extraParamsQuery(JSON.stringify({ nested: { display_model_id: "7" } }))}`, "MALFORMED_EXTRA_PARAMS"],
    ["https://shopee.vn/product-i.1.2?display_model_id=7", "MALFORMED_EXTRA_PARAMS"],
    ["https://shopee.vn/product-i.1.2?ExtraParams=%7B%7D", "MALFORMED_EXTRA_PARAMS"],
  ];

  for (const [url, error] of cases) assertError(url, error);
});

test("rejects duplicate extraParams and duplicate display_model_id keys as ambiguous", () => {
  const duplicateModel = encodeURIComponent('{"display_model_id":"7","display_model_id":"8"}');
  const duplicateOtherKey = encodeURIComponent('{"display_model_id":"7","x":1,"x":2}');

  assertError("https://shopee.vn/product-i.1.2?extraParams=%7B%7D&extraParams=%7B%7D", "AMBIGUOUS_EXTRA_PARAMS");
  assertError(`https://shopee.vn/product-i.1.2?extraParams=${duplicateModel}`, "AMBIGUOUS_EXTRA_PARAMS");
  assertError(`https://shopee.vn/product-i.1.2?extraParams=${duplicateOtherKey}`, "AMBIGUOUS_EXTRA_PARAMS");
  assertError("https://shopee.vn/product-i.1.2?display_model_id=7&display_model_id=8", "AMBIGUOUS_EXTRA_PARAMS");
  assertError("https://shopee.vn/product-i.1.2?extraParams=%7B%7D&display_model_id=7", "MALFORMED_EXTRA_PARAMS");
});

test("preserves parser failures and rejects unresolved affiliate wrappers", () => {
  assertError("https://shopee.vn/product/phone/2", "UNSUPPORTED_FORMAT");
  assertError("https://evil.example/product-i.1.2", "UNSUPPORTED_DOMAIN");
  assertError("https://s.shopee.vn/an_redir?origin_link=https%3A%2F%2Fshopee.vn%2Fproduct-i.1.2", "UNSUPPORTED_INPUT_FORMAT");
});
