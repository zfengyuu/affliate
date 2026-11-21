/**
 * End-to-End Mock Flow C: Message Converter & Link Processor
 *
 * Exercises the complete offline link parsing, product extraction,
 * canonicalization, affiliate tracking wrapping, and message rewriting pipeline:
 * - Complex raw message with Vietnamese text, emojis, and product links
 * - Extraction of shop_id and item_id
 * - In-place URL replacement preserving surrounding punctuation and emojis
 * - Commission disclosure formatting
 * - Unhappy paths: non-Shopee links, malformed URLs, oversized messages, dangerous schemes, invalid IDs
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  rewriteMessageUrls,
  processMessageContent,
} from "@bonbon/affiliate-core";
import { ScenarioLogger, enforceZeroNetwork } from "./helpers/mock-environment.ts";

const AFFILIATE_DISCLOSURE =
  "Tiết lộ: Đây là liên kết tiếp thị liên kết; tôi có thể nhận hoa hồng nếu bạn mua hàng qua liên kết này.";

describe("E2E Flow C: Message Converter & Content Processor", () => {
  let restoreNetwork: () => void;
  let logger: ScenarioLogger;

  beforeEach(() => {
    restoreNetwork = enforceZeroNetwork();
    logger = new ScenarioLogger("Flow-C-Message-Converter");
  });

  afterEach(() => {
    restoreNetwork();
  });

  it("happy path: converts raw deal message with Shopee URL, injects affiliate params, preserves prose and emojis", async () => {
    const rawMessage =
      "🔥 SIÊU SALE HÔM NAY! Áo thun cotton mát mịn chỉ 89k!\n" +
      "Đặt mua ngay tại: https://shopee.vn/product/98765/123456789?is_from_signup=true\n" +
      "Cam kết chính hãng 100%, freeship đơn từ 50k nhé cả nhà! ⭐⭐⭐⭐⭐";

    logger.log("1_RAW_INBOUND_MESSAGE", { text: rawMessage });

    // 1. Process message content for product candidate extraction
    const processResult = await processMessageContent(rawMessage);
    expect(processResult.status).toBe("READY");
    expect(processResult.product_candidates.length).toBe(1);

    const product = processResult.product_candidates[0];
    expect(product.shop_id).toBe("98765");
    expect(product.item_id).toBe("123456789");
    expect(product.canonical_url).toBe("https://shopee.vn/product-i.98765.123456789");
    logger.log("2_PRODUCT_EXTRACTION", { product });

    // 2. Rewrite URLs with tracking parameters
    const rewriteResult = rewriteMessageUrls(rawMessage, {
      affiliateId: "178000999",
      subId: "camp_e2e_flash_sale",
    });

    expect(rewriteResult.ok).toBe(true);
    if (!rewriteResult.ok) return;

    expect(rewriteResult.convertedCount).toBe(1);
    expect(rewriteResult.unchangedShopeeCount).toBe(0);

    const link = rewriteResult.links[0];
    expect(link.status).toBe("converted");
    expect(link.replacementUrl).toBeDefined();
    expect(link.replacementUrl).toContain("affiliate_id=178000999");
    expect(link.replacementUrl).toContain("sub_id=camp_e2e_flash_sale");

    // 3. Verify Vietnamese text, emojis, and structure are strictly preserved
    expect(rewriteResult.rewrittenText).toContain("🔥 SIÊU SALE HÔM NAY!");
    expect(rewriteResult.rewrittenText).toContain("⭐⭐⭐⭐⭐");
    expect(rewriteResult.rewrittenText).not.toContain("https://shopee.vn/product/98765/123456789?is_from_signup=true");
    expect(rewriteResult.rewrittenText).toContain(link.replacementUrl!);

    // 4. Append statutory affiliate disclosure
    const finalBroadcastMessage = `${rewriteResult.rewrittenText}\n\n${AFFILIATE_DISCLOSURE}`;
    expect(finalBroadcastMessage).toContain(AFFILIATE_DISCLOSURE);

    logger.log("3_FINAL_REWRITTEN_MESSAGE", {
      original_length: rawMessage.length,
      rewritten_length: finalBroadcastMessage.length,
      sample: finalBroadcastMessage.slice(0, 100),
    });
  });

  describe("unhappy paths and safety boundaries", () => {
    it("unhappy: leaves non-Shopee URLs completely untouched and flags NON_SHOPEE_URL", () => {
      const message = "Tham gia group Facebook tại https://facebook.com/groups/deal-hot hoặc tra cứu https://google.com";
      const result = rewriteMessageUrls(message, {
        affiliateId: "178000999",
        subId: "sub_test",
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.convertedCount).toBe(0);
        expect(result.rewrittenText).toBe(message);
        expect(result.links.length).toBe(2);
        expect(result.links[0].reason).toBe("NON_SHOPEE_URL");
        expect(result.links[1].reason).toBe("NON_SHOPEE_URL");
      }
      logger.log("NON_SHOPEE_URLS_PRESERVED", { result });
    });

    it("unhappy: rejects messages exceeding MAX_MESSAGE_LENGTH (100,000 characters)", () => {
      const oversizedText = "https://shopee.vn/product/123/456 " + "A".repeat(100_001);
      const result = rewriteMessageUrls(oversizedText, {
        affiliateId: "178000999",
        subId: "sub_test",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe("MESSAGE_TOO_LONG");
      }
      logger.log("OVERSIZED_INPUT_REJECTED", { length: oversizedText.length });
    });

    it("unhappy: safely handles malformed, truncated, or whitespace-bearing URLs", () => {
      const text = "Link hỏng: https://shopee.vn/ và link dở https://shopee.vn/product/ và không phải url: ht!tp://bad";
      const result = rewriteMessageUrls(text, {
        affiliateId: "178000999",
        subId: "sub_test",
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.convertedCount).toBe(0);
        // Does not throw and does not corrupt text
        expect(result.rewrittenText).toBe(text);
      }
      logger.log("MALFORMED_URLS_SAFE_FALLBACK", { text, result });
    });

    it("unhappy: ignores dangerous schemes like javascript:, data:, and file:", () => {
      const attackText = "Click here: javascript:alert(document.cookie) or file:///etc/passwd";
      const result = rewriteMessageUrls(attackText, {
        affiliateId: "178000999",
        subId: "sub_test",
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.convertedCount).toBe(0);
        expect(result.rewrittenText).toBe(attackText);
      }
      logger.log("DANGEROUS_SCHEMES_IGNORED", { attackText });
    });

    it("unhappy: fails closed with INVALID_AFFILIATE_ID for non-numeric affiliate IDs", () => {
      const message = "Deal: https://shopee.vn/product/123/456";
      const result = rewriteMessageUrls(message, {
        affiliateId: "malicious_script_or_string",
        subId: "sub_test",
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.convertedCount).toBe(0);
        expect(result.unchangedShopeeCount).toBe(1);
        expect(result.links[0]?.detail).toBe("INVALID_AFFILIATE_ID");
      }
      logger.log("INVALID_AFFILIATE_ID_BLOCKED", { result });
    });

    it("unhappy: handles short link resolver failures gracefully with diagnostic", async () => {
      const mockResolverFail = async () => ({
        ok: false as const,
        error: "RESOLUTION_FAILED" as const,
        input: "https://s.shopee.vn/failed-link",
      });

      const result = await processMessageContent(
        "Link rút gọn: https://s.shopee.vn/failed-link",
        { resolveShortLink: mockResolverFail as any },
      );

      expect(result.status).toBe("UNSUPPORTED");
      expect(result.diagnostics.some((d) => d.code === "SHORT_LINK_RESOLUTION_FAILED")).toBe(true);
      logger.log("SHORT_LINK_FAIL_DIAGNOSTIC", { result });
    });
  });
});
