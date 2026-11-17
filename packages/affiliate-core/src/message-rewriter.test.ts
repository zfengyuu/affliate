import assert from "node:assert/strict";
import test from "node:test";

import { rewriteMessageUrls } from "./message-rewriter.ts";

const options = { affiliateId: "123456789", subId: "message_test" };

test("rewrites supported Shopee links in prose and preserves non-Shopee URLs and punctuation", () => {
  const source =
    "Xem sản phẩm https://shopee.vn/product-i.12.34, rồi đọc https://example.com/a?x=1; và https://shopee.vn/product/56/78!";
  const result = rewriteMessageUrls(source, options);

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.convertedCount, 2);
  assert.equal(result.unchangedShopeeCount, 0);
  assert.match(result.rewrittenText, /, rồi đọc https:\/\/example\.com\/a\?x=1; và /u);
  assert.match(result.rewrittenText, /origin_link=https%3A%2F%2Fshopee\.vn%2Fproduct-i\.12\.34/u);
  assert.match(result.rewrittenText, /origin_link=https%3A%2F%2Fshopee\.vn%2Fproduct-i\.56\.78/u);
  assert.equal(result.rewrittenText.endsWith("!"), true);
  assert.equal(result.links[1]?.originalUrl, "https://example.com/a?x=1;");
  assert.equal(result.links[1]?.status, "unchanged");
  assert.equal(result.links[1]?.reason, "NON_SHOPEE_URL");
  assert.equal(result.links[0]?.warnings.length, 0);
});

test("preserves prose punctuation around parenthesized and quoted links", () => {
  const source =
    'Trước (https://shopee.vn/product-i.1.2). Sau: “https://shopee.vn/product-i.3.4!”';
  const result = rewriteMessageUrls(source, options);

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.convertedCount, 2);
  assert.match(result.rewrittenText, /^Trước \(https:\/\/s\.shopee\.vn\/an_redir[^)]*\)\. Sau: “/u);
  assert.equal(result.rewrittenText.endsWith("!”"), true);
});

test("rewrites duplicates and prefix-overlapping URLs at their own source offsets", () => {
  const shortUrl = "https://shopee.vn/product-i.5.17";
  const longerUrl = "https://shopee.vn/product-i.5.170";
  const source = `${shortUrl} | ${shortUrl} | ${longerUrl}`;
  const result = rewriteMessageUrls(source, options);

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.links.length, 3);
  assert.equal(result.convertedCount, 3);
  assert.deepEqual(
    result.links.map((link) => link.start),
    [source.indexOf(shortUrl), source.indexOf(shortUrl, source.indexOf(shortUrl) + 1), source.indexOf(longerUrl)],
  );
  assert.match(result.rewrittenText, /origin_link=https%3A%2F%2Fshopee\.vn%2Fproduct-i\.5\.17(?:&|%26)/u);
  assert.match(result.rewrittenText, /origin_link=https%3A%2F%2Fshopee\.vn%2Fproduct-i\.5\.170/u);
  assert.equal(result.rewrittenText.split("https://s.shopee.vn/an_redir").length - 1, 3);
});

test("keeps unsupported Shopee links and malformed IDs unchanged", () => {
  const source =
    "https://s.shopee.vn/short-slug and https://shopee.vn/product-i.999999999999999999999.2";
  const result = rewriteMessageUrls(source, options);

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.rewrittenText, source);
  assert.equal(result.convertedCount, 0);
  assert.equal(result.unchangedShopeeCount, 2);
  assert.deepEqual(result.links.map((link) => link.reason), [
    "UNSUPPORTED_SHOPEE_URL",
    "UNSUPPORTED_SHOPEE_URL",
  ]);
});

test("leaves Shopee links unchanged when affiliate options are invalid", () => {
  const source = "https://shopee.vn/product-i.12.34";
  const result = rewriteMessageUrls(source, { affiliateId: "not-an-id", subId: "message_test" });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.rewrittenText, source);
  assert.equal(result.links[0]?.reason, "CONVERSION_FAILED");
  assert.equal(result.links[0]?.detail, "INVALID_AFFILIATE_ID");
});

test("rejects messages beyond the local input bound without partial changes", () => {
  const source = `https://shopee.vn/product-i.12.34${"x".repeat(100_000)}`;
  const result = rewriteMessageUrls(source, options);

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error, "MESSAGE_TOO_LONG");
  assert.equal(result.rewrittenText, source);
  assert.deepEqual(result.links, []);
});
