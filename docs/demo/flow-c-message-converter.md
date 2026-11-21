# Flow C — Message Converter & Content Processor

This document describes the offline architecture, link conversion logic, and verification of **Flow C: Message Converter & Content Processor**.

---

## Processing Pipeline

```
[Raw Incoming Chat Text]
  e.g.: "🔥 SIÊU SALE HÔM NAY! Đặt mua ngay: https://shopee.vn/product/98765/123456789 ⭐⭐⭐"
        │
        ▼
[Message Tokenizer & URL Extractor]
        ├── Identifies URL boundaries within complex Vietnamese prose & emojis
        │
        ▼
[Shopee Parser & Canonicalizer]
        ├── Resolves canonical product URL: https://shopee.vn/product-i.98765.123456789
        ├── Extracts shop_id: "98765" and item_id: "123456789"
        │
        ▼
[Affiliate Converter (converters/index.ts)]
        ├── Validates numeric affiliate_id (e.g. "178000999") and sub_id (e.g. "camp_e2e_flash_sale")
        ├── Builds tracked redirect link:
        │   https://s.shopee.vn/an_redir?origin_link=...&affiliate_id=178000999&sub_id=camp_e2e_flash_sale
        │
        ▼
[Message Rewriter (message-rewriter.ts)]
        ├── Replaces original link in place
        ├── Preserves surrounding Vietnamese text, whitespace, and emojis intact
        │
        ▼
[Commission Disclosure Appender]
        └── Appends: "Tiết lộ: Đây là liên kết tiếp thị liên kết; tôi có thể nhận hoa hồng..."
```

---

## Step-by-Step Scenario Walkthrough

### 1. Inbound Messy Message
```
🔥 SIÊU SALE HÔM NAY! Áo thun cotton mát mịn chỉ 89k!
Đặt mua ngay tại: https://shopee.vn/product/98765/123456789?is_from_signup=true
Cam kết chính hãng 100%, freeship đơn từ 50k nhé cả nhà! ⭐⭐⭐⭐⭐
```

### 2. Product Extraction
`processMessageContent` parses the message without network requests:
- `shop_id`: `"98765"`
- `item_id`: `"123456789"`
- `canonical_url`: `"https://shopee.vn/product-i.98765.123456789"`
- `status`: `"READY"`

### 3. URL Substitution & Tracking Injection
`rewriteMessageUrls` identifies the link and converts it using the configured affiliate parameters:
- Replacement: `https://s.shopee.vn/an_redir?origin_link=https%3A%2F%2Fshopee.vn%2Fproduct-i.98765.123456789&affiliate_id=178000999&sub_id=camp_e2e_flash_sale`
- Original surrounding text (`🔥 SIÊU SALE HÔM NAY!`, `⭐⭐⭐⭐⭐`) remains perfectly intact.

### 4. Compliant Final Output
```
🔥 SIÊU SALE HÔM NAY! Áo thun cotton mát mịn chỉ 89k!
Đặt mua ngay tại: https://s.shopee.vn/an_redir?origin_link=https%3A%2F%2Fshopee.vn%2Fproduct-i.98765.123456789&affiliate_id=178000999&sub_id=camp_e2e_flash_sale
Cam kết chính hãng 100%, freeship đơn từ 50k nhé cả nhà! ⭐⭐⭐⭐⭐

Tiết lộ: Đây là liên kết tiếp thị liên kết; tôi có thể nhận hoa hồng nếu bạn mua hàng qua liên kết này.
```

---

## Unhappy Paths & Boundary Protections

| Test Case | Trigger | Expected Outcome | Verified In Test |
|---|---|---|---|
| **Non-Shopee URLs** | URLs from Facebook, Google, external blogs | Left untouched; flagged with `reason: "NON_SHOPEE_URL"`; 0 conversions | `flow-c-message-converter.e2e.test.ts` |
| **Oversized Message** | Message text > 100,000 characters | Rejection with `ok: false`, `error: "MESSAGE_TOO_LONG"` | `flow-c-message-converter.e2e.test.ts` |
| **Malformed URLs** | Incomplete paths, spaces in URL, broken syntax | Handled safely without exceptions or string corruption | `flow-c-message-converter.e2e.test.ts` |
| **Dangerous Schemes** | `javascript:`, `data:`, `file:` URIs | Treated as non-Shopee URLs; ignored without execution | `flow-c-message-converter.e2e.test.ts` |
| **Invalid Affiliate ID** | Non-numeric affiliate ID (e.g. `"bad_id!"`) | Rejected with `INVALID_AFFILIATE_ID`; link left unchanged | `flow-c-message-converter.e2e.test.ts` |
| **Short Link Resolver Fail** | Unresolvable short link | Diagnostics reported with `SHORT_LINK_RESOLUTION_FAILED` | `flow-c-message-converter.e2e.test.ts` |

---

## Execution Log Artifact

Detailed timestamped step logs are recorded in:
- [`docs/demo/artifacts/flow-c-converter.log`](./artifacts/flow-c-converter.log)
