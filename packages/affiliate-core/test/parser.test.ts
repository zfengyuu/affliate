import assert from "node:assert/strict";
import test from "node:test";

import { parseShopeeUrl, type ShopeeParseError } from "../src/parser.ts";

const validFixtures: Array<{ url: string; shop_id: string; item_id: string }> = [
  // Long `-i.shop.item` form, including the canonical `product-i` variant.
  { url: "https://shopee.vn/cap-da-nam-i.1001.2001", shop_id: "1001", item_id: "2001" },
  { url: "https://shopee.vn/ao-thun-co-tron-i.1002.2002", shop_id: "1002", item_id: "2002" },
  { url: "https://shopee.vn/product-i.1003.2003", shop_id: "1003", item_id: "2003" },
  { url: "https://shopee.vn/i.1004.2004", shop_id: "1004", item_id: "2004" },
  { url: "https://shopee.vn/slug-with-many-parts-product-i.1005.2005", shop_id: "1005", item_id: "2005" },
  { url: "https://www.shopee.vn/den-ban-i.1006.2006", shop_id: "1006", item_id: "2006" },
  { url: "HTTPS://SHOPEE.VN/loa-bluetooth-i.1007.2007", shop_id: "1007", item_id: "2007" },
  { url: "https://shopee.vn/%C3%A1o-ph%C3%B4ng-i.1008.2008", shop_id: "1008", item_id: "2008" },
  { url: "https://shopee.vn/slug-i.%31%30%30%39.%32%30%30%39", shop_id: "1009", item_id: "2009" },
  { url: "https://shopee.vn/slug-i.1010.2010?utm_source=newsletter&shop_id=9999&item_id=8888", shop_id: "1010", item_id: "2010" },
  { url: "https://shopee.vn/slug-i.1011.2011#reviews", shop_id: "1011", item_id: "2011" },
  { url: "https%3A%2F%2Fshopee.vn%2Fslug-i.1012.2012", shop_id: "1012", item_id: "2012" },
  { url: "https://shopee.vn/phone-case-item-i.1013.2013?utm_campaign=a%2Fb", shop_id: "1013", item_id: "2013" },
  { url: "https://shopee.vn/slug-i.1014.2014?product_name=999999", shop_id: "1014", item_id: "2014" },
  { url: "https://www.shopee.vn/i.1015.2015/", shop_id: "1015", item_id: "2015" },
  { url: "https://shopee.vn:443/default-https-port-i.1016.2016", shop_id: "1016", item_id: "2016" },
  { url: "http://shopee.vn:80/default-http-port-i.1017.2017", shop_id: "1017", item_id: "2017" },

  // Explicit `product-i.shop.item` path.
  { url: "https://shopee.vn/product-i.3001.4001", shop_id: "3001", item_id: "4001" },
  { url: "https://shopee.vn/product-i.3002.4002?sp_atk=abc", shop_id: "3002", item_id: "4002" },
  { url: "https://www.shopee.vn/product-i.3003.4003", shop_id: "3003", item_id: "4003" },
  { url: "https://shopee.vn/new-product-i.3004.4004", shop_id: "3004", item_id: "4004" },
  { url: "https://shopee.vn/product-i.%33%30%30%35.%34%30%30%35", shop_id: "3005", item_id: "4005" },
  { url: "https://shopee.vn/product-i.3006.4006?shop_id=888&item_id=999", shop_id: "3006", item_id: "4006" },
  { url: "https://shopee.vn/product-i.3007.4007?utm_source=x&utm_medium=y", shop_id: "3007", item_id: "4007" },
  { url: "https://shopee.vn/product-i.3008.4008#description", shop_id: "3008", item_id: "4008" },
  { url: "https://shopee.vn/product-i.3009.4009?display_model_id=77", shop_id: "3009", item_id: "4009" },
  { url: "https://shopee.vn/product-i.3010.4010?sp_atk=a%2Bb", shop_id: "3010", item_id: "4010" },
  { url: "https://shopee.vn/product-i.3011.4011/", shop_id: "3011", item_id: "4011" },
  { url: "https://shopee.vn/product-i.3012.4012?ref=category%2Fbeauty", shop_id: "3012", item_id: "4012" },
  { url: "https://shopee.vn/product-i.3013.4013?query_id=99999", shop_id: "3013", item_id: "4013" },
  { url: "https://shopee.vn/product-i.3014.4014?utm_content=%E2%9C%93", shop_id: "3014", item_id: "4014" },
  { url: "https://shopee.vn/product-i.3015.4015?source=share", shop_id: "3015", item_id: "4015" },

  // `/product/shop/item` path.
  { url: "https://shopee.vn/product/5001/6001", shop_id: "5001", item_id: "6001" },
  { url: "https://shopee.vn/product/5002/6002/", shop_id: "5002", item_id: "6002" },
  { url: "https://www.shopee.vn/product/5003/6003", shop_id: "5003", item_id: "6003" },
  { url: "https://shopee.vn/product/%35%30%30%34/%36%30%30%34", shop_id: "5004", item_id: "6004" },
  { url: "https://shopee.vn/product/5005/6005?utm_source=chat&shop_id=99&item_id=88", shop_id: "5005", item_id: "6005" },
  { url: "https://shopee.vn/product/5006/6006?display_model_id=4", shop_id: "5006", item_id: "6006" },
  { url: "https://shopee.vn/product/5007/6007#specifications", shop_id: "5007", item_id: "6007" },
  { url: "https://shopee.vn/product/5008/6008?utm_term=phone%20case", shop_id: "5008", item_id: "6008" },
  { url: "https://shopee.vn/product/5009/6009?campaign=2026", shop_id: "5009", item_id: "6009" },
  { url: "https://shopee.vn/product/5010/6010?ref=share&x=1", shop_id: "5010", item_id: "6010" },
  { url: "https://shopee.vn/product/5011/6011?shop_id=123456&item_id=987654", shop_id: "5011", item_id: "6011" },
  { url: "https://shopee.vn/product/5012/6012/?utm_content=featured", shop_id: "5012", item_id: "6012" },
  { url: "https://www.shopee.vn/product/5013/6013?sp_atk=xyz", shop_id: "5013", item_id: "6013" },
  { url: "https://shopee.vn/product/5014/6014?query=%2Fproduct%2F999%2F888", shop_id: "5014", item_id: "6014" },
  { url: "https://shopee.vn/product/5015/6015?name=product-i.999.888", shop_id: "5015", item_id: "6015" },
];

test("extracts IDs from 47 supported path fixtures and ignores query noise", () => {
  assert.ok(validFixtures.length >= 25);
  for (const fixture of validFixtures) {
    const result = parseShopeeUrl(fixture.url);
    assert.equal(result.ok, true, fixture.url);
    if (!result.ok) assert.fail(`${fixture.url}: ${result.error}`);
    assert.equal(result.shop_id, fixture.shop_id, fixture.url);
    assert.equal(result.item_id, fixture.item_id, fixture.url);
    assert.equal(result.attribution_status, "UNVERIFIED");
  }
});

test("rejects malformed, unsupported, lookalike, and slug-only URLs", () => {
  const cases: Array<{ input: unknown; error: ShopeeParseError }> = [
    { input: "", error: "INVALID_INPUT" },
    { input: null, error: "INVALID_INPUT" },
    { input: "not-a-url", error: "MALFORMED_URL" },
    { input: "https://", error: "MALFORMED_URL" },
    { input: "ftp://shopee.vn/slug-i.1.2", error: "UNSUPPORTED_SCHEME" },
    { input: "https://example.com/product/1/2", error: "UNSUPPORTED_DOMAIN" },
    { input: "https://evil-shopee.vn/product/1/2", error: "UNSUPPORTED_DOMAIN" },
    { input: "https://shopee.vn.evil.test/product/1/2", error: "UNSUPPORTED_DOMAIN" },
    { input: "https://shopee.vn.attacker.test/product/1/2", error: "UNSUPPORTED_DOMAIN" },
    { input: "https://shopee.vn./product/1/2", error: "UNSUPPORTED_DOMAIN" },
    { input: "https://shop.shopee.vn/product/1/2", error: "UNSUPPORTED_DOMAIN" },
    { input: "https://user:pass@shopee.vn/product/1/2", error: "MALFORMED_URL" },
    { input: "https://shopee.vn:8443/product/1/2", error: "MALFORMED_URL" },
    { input: "https://shopee.vn/slug-999999-888888", error: "UNSUPPORTED_FORMAT" },
    { input: "https://shopee.vn/product/phone-case/6001", error: "UNSUPPORTED_FORMAT" },
    { input: "https://shopee.vn/product/5001/item-name", error: "UNSUPPORTED_FORMAT" },
    { input: "https://shopee.vn/product/5001/6001/extra", error: "UNSUPPORTED_FORMAT" },
    { input: "https://shopee.vn/%G0-i.100.200", error: "MALFORMED_ENCODING" },
    { input: "https://shopee.vn/%FF-i.100.200", error: "MALFORMED_ENCODING" },
    { input: "https://shopee.vn/%2Fslug-i.100.200", error: "MALFORMED_ENCODING" },
    { input: `https://shopee.vn/${"a".repeat(8_193)}-i.1.2`, error: "INVALID_INPUT" },
  ];

  for (const { input, error } of cases) {
    const result = parseShopeeUrl(input);
    assert.equal(result.ok, false, String(input));
    if (result.ok) assert.fail(`unexpected parse success: ${String(input)}`);
    assert.equal(result.error, error, String(input));
    assert.equal(result.attribution_status, "UNVERIFIED");
  }
});

test("detects known affiliate syntax without asserting attribution", () => {
  const origin = "https://shopee.vn/long-slug-product-i.78946027.47360009741?utm_source=chat";
  const affiliateUrl = new URL("https://s.shopee.vn/an_redir");
  affiliateUrl.searchParams.set("origin_link", origin);
  affiliateUrl.searchParams.set("affiliate_id", "123456");
  affiliateUrl.searchParams.set("sub_id", "synthetic-test");

  const result = parseShopeeUrl(affiliateUrl.toString());
  assert.equal(result.ok, true);
  if (!result.ok) assert.fail(result.error);
  assert.equal(result.shop_id, "78946027");
  assert.equal(result.item_id, "47360009741");
  assert.equal(result.format, "AN_REDIR");
  assert.equal(result.affiliate_link_detected, true);
  assert.equal(result.affiliate_evidence, "AN_REDIR");
  assert.equal(result.attribution_status, "UNVERIFIED");

  const directAffiliate = parseShopeeUrl("https://shopee.vn/product-i.10.20?affiliate_id=abc");
  assert.equal(directAffiliate.ok, true);
  if (!directAffiliate.ok) assert.fail(directAffiliate.error);
  assert.equal(directAffiliate.affiliate_link_detected, true);
  assert.equal(directAffiliate.affiliate_evidence, "TRACKING_QUERY");
  assert.equal(directAffiliate.attribution_status, "UNVERIFIED");

  const ordinaryUtm = parseShopeeUrl("https://shopee.vn/product-i.10.20?utm_source=mail&sub_id=ordinary");
  assert.equal(ordinaryUtm.ok, true);
  if (!ordinaryUtm.ok) assert.fail(ordinaryUtm.error);
  assert.equal(ordinaryUtm.affiliate_link_detected, false);

  const emptyMarker = parseShopeeUrl("https://shopee.vn/product-i.10.20?affiliate_id=");
  assert.equal(emptyMarker.ok, true);
  if (!emptyMarker.ok) assert.fail(emptyMarker.error);
  assert.equal(emptyMarker.affiliate_link_detected, false);
});

test("marks a recognized affiliate redirect when its origin is unsupported", () => {
  const invalidOrigin = new URL("https://s.shopee.vn/an_redir");
  invalidOrigin.searchParams.set("origin_link", "https://evil-shopee.vn/product/1/2");
  const result = parseShopeeUrl(invalidOrigin.toString());
  assert.equal(result.ok, false);
  if (result.ok) assert.fail("unsupported affiliate origin must be rejected");
  assert.equal(result.error, "AFFILIATE_ORIGIN_UNSUPPORTED");
  assert.equal(result.affiliate_link_detected, true);
  assert.equal(result.attribution_status, "UNVERIFIED");

  const duplicateOrigins = new URL("https://s.shopee.vn/an_redir?origin_link=x&origin_link=y");
  const duplicateResult = parseShopeeUrl(duplicateOrigins.toString());
  assert.equal(duplicateResult.ok, false);
  if (duplicateResult.ok) assert.fail("duplicate origin_link parameters must be rejected");
  assert.equal(duplicateResult.error, "AFFILIATE_ORIGIN_UNSUPPORTED");
});

test("malformed-input corpus is deterministic, bounded, and network-free", () => {
  const escapes = ["%", "%0", "%GG", "%FF", "%C0%AF", "%2F"];
  let state = 0x5eed1234;
  const next = () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state;
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => {
    throw new Error("parser must never make a network request");
  }) as typeof fetch;
  try {
    for (let index = 0; index < 512; index += 1) {
      const fragment = escapes[next() % escapes.length] ?? "%GG";
      const suffix = String(next() % 1_000_000);
      const malformed = `https://shopee.vn/product/${suffix}/${fragment}${suffix}`;
      const first = parseShopeeUrl(malformed);
      const second = parseShopeeUrl(malformed);
      assert.deepEqual(first, second, malformed);
      assert.equal(first.ok, false, malformed);
    }

    for (const input of ["%%", "https://shopee.vn/%", "https://shopee.vn/%E0%A4%A", "\\\\evil.test/product/1/2"]) {
      assert.deepEqual(parseShopeeUrl(input), parseShopeeUrl(input), input);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
