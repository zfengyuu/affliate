import { AttributionStatus } from "@bonbon/contracts";
import type { ConvertedRow, ConvertOptions } from "./types";

const MAX_INPUT_LENGTH = 8_192;
const MAX_ID_LENGTH = 20;
const AFFILIATE_ID_PATTERN = /^[0-9]{1,20}$/u;
const SUB_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u;
const PRODUCT_HOSTS = new Set(["shopee.vn", "www.shopee.vn"]);
const AFFILIATE_HOST = "s.shopee.vn";

function isValidPercentEncoding(value: string): boolean {
  try {
    decodeURIComponent(value);
    return true;
  } catch {
    return false;
  }
}

function decodeInputUrl(input: unknown): { ok: true; url: URL } | { ok: false; error: string } {
  if (typeof input !== "string") {
    return { ok: false, error: "Đầu vào không phải là chuỗi văn bản." };
  }

  let value = input.trim();
  if (value.length === 0) {
    return { ok: false, error: "Đường dẫn không được để trống." };
  }
  if (value.length > MAX_INPUT_LENGTH) {
    return { ok: false, error: `Đường dẫn vượt quá giới hạn độ dài (${MAX_INPUT_LENGTH} ký tự).` };
  }

  const containsControlCharacter = Array.from(value).some((char) => {
    const code = char.codePointAt(0) ?? 0;
    return code <= 0x1f || code === 0x7f;
  });
  if (containsControlCharacter || value.includes("\\") || /\s/u.test(value)) {
    return { ok: false, error: "Đường dẫn chứa ký tự điều khiển hoặc khoảng trắng không hợp lệ." };
  }

  if (/^https?%3a%2f%2f/iu.test(value)) {
    try {
      value = decodeURIComponent(value);
    } catch {
      return { ok: false, error: "Mã hóa URL phần trăm không hợp lệ." };
    }
  }

  if (!isValidPercentEncoding(value)) {
    return { ok: false, error: "Mã hóa URL phần trăm không hợp lệ." };
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, error: "Định dạng URL không hợp lệ." };
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, error: "Giao thức không được hỗ trợ (chỉ chấp nhận http hoặc https)." };
  }

  if (url.username !== "" || url.password !== "" || url.port !== "") {
    return { ok: false, error: "URL không được chứa thông tin đăng nhập hoặc cổng tùy chỉnh." };
  }

  return { ok: true, url };
}

function extractModelIdFromExtraParams(url: URL): string | null {
  for (const [key, val] of url.searchParams.entries()) {
    if (key.toLowerCase() === "extraparams") {
      let decoded = val;
      if (/^%7b/iu.test(decoded) || /^%257b/iu.test(decoded)) {
        try {
          decoded = decodeURIComponent(decoded);
        } catch {
          // ignore
        }
      }
      try {
        const obj = JSON.parse(decoded) as Record<string, unknown>;
        if (obj && typeof obj === "object" && !Array.isArray(obj) && "display_model_id" in obj) {
          if (typeof obj.display_model_id === "string") {
            const str = obj.display_model_id.trim();
            if (/^\d{1,20}$/u.test(str)) {
              return str;
            }
          }
          // Preserve exact digits token from the raw JSON text for numbers to prevent IEEE 754 precision loss
          if (typeof obj.display_model_id === "number") {
            const match = /"display_model_id"\s*:\s*(\d{1,20})/u.exec(decoded);
            if (match?.[1]) {
              return match[1];
            }
          }
        }
      } catch {
        // try finding pattern display_model_id":"123"
        const match = /"display_model_id"\s*:\s*"?(\d{1,20})"?/u.exec(decoded);
        if (match?.[1]) {
          return match[1];
        }
      }
    }
  }
  return null;
}

export function parseAndConvertShopeeLink(
  rawInput: string,
  options: ConvertOptions,
  id = "1",
): ConvertedRow {
  const trimmed = rawInput.trim();

  // Validate affiliateId
  if (!AFFILIATE_ID_PATTERN.test(options.affiliateId.trim())) {
    return {
      id,
      rawInput: trimmed,
      isValid: false,
      error: "Mã Affiliate ID không hợp lệ (yêu cầu từ 1 đến 20 chữ số).",
      attribution: AttributionStatus.UNVERIFIED,
    };
  }

  // Validate subId
  if (!SUB_ID_PATTERN.test(options.subId.trim())) {
    return {
      id,
      rawInput: trimmed,
      isValid: false,
      error: "Mã sub_id không hợp lệ (yêu cầu chữ, số, gạch dưới hoặc gạch ngang, tối đa 64 ký tự).",
      attribution: AttributionStatus.UNVERIFIED,
    };
  }

  const decodedResult = decodeInputUrl(trimmed);
  if (!decodedResult.ok) {
    return {
      id,
      rawInput: trimmed,
      isValid: false,
      error: decodedResult.error,
      attribution: AttributionStatus.UNVERIFIED,
    };
  }

  const { url } = decodedResult;
  let shopId: string | undefined;
  let itemId: string | undefined;
  let redirects: string[] | undefined;

  // Handle s.shopee.vn
  if (url.hostname.toLowerCase() === AFFILIATE_HOST) {
    if (url.pathname === "/an_redir") {
      const originLink = url.searchParams.get("origin_link");
      if (!originLink) {
        return {
          id,
          rawInput: trimmed,
          isValid: false,
          error: "Liên kết an_redir thiếu tham số origin_link.",
          attribution: AttributionStatus.UNVERIFIED,
        };
      }
      // Recursively parse originLink
      redirects = [url.toString(), originLink];
      const nested = parseAndConvertShopeeLink(originLink, options, id);
      if (!nested.isValid) {
        return {
          id,
          rawInput: trimmed,
          isValid: false,
          error: `Tham số origin_link không hợp lệ: ${nested.error}`,
          redirects,
          attribution: AttributionStatus.UNVERIFIED,
        };
      }
      return {
        ...nested,
        id,
        rawInput: trimmed,
        redirects,
      };
    } else {
      // Short-link like s.shopee.vn/xyz
      const slug = url.pathname.slice(1);
      if (slug.length > 0) {
        redirects = [url.toString()];
        return {
          id,
          rawInput: trimmed,
          isValid: false,
          error: "Liên kết rút gọn s.shopee.vn cần bước giải mã chuyển hướng HTTP để trích xuất mã sản phẩm.",
          redirects,
          attribution: AttributionStatus.UNVERIFIED,
        };
      }
      return {
        id,
        rawInput: trimmed,
        isValid: false,
        error: "Đường dẫn s.shopee.vn không hợp lệ.",
        attribution: AttributionStatus.UNVERIFIED,
      };
    }
  }

  // Handle shopee.vn & www.shopee.vn
  if (!PRODUCT_HOSTS.has(url.hostname.toLowerCase())) {
    return {
      id,
      rawInput: trimmed,
      isValid: false,
      error: `Tên miền '${url.hostname}' không được hỗ trợ (chỉ chấp nhận shopee.vn hoặc s.shopee.vn).`,
      attribution: AttributionStatus.UNVERIFIED,
    };
  }

  const pathname = url.pathname;

  // Pattern 1: /product/{shopId}/{itemId}
  const productPathMatch = /^\/product\/(\d{1,20})\/(\d{1,20})(?:\/.*)?$/u.exec(pathname);
  if (productPathMatch) {
    shopId = productPathMatch[1];
    itemId = productPathMatch[2];
  }

  // Pattern 2: /slug-i.{shopId}.{itemId} or /i.{shopId}.{itemId}
  if (!shopId || !itemId) {
    const longFormMatch = /(?:^|\/)(?:.*-)?i\.(\d{1,20})\.(\d{1,20})(?:\/.*)?$/u.exec(pathname);
    if (longFormMatch) {
      shopId = longFormMatch[1];
      itemId = longFormMatch[2];
    }
  }

  if (!shopId || !itemId || shopId.length > MAX_ID_LENGTH || itemId.length > MAX_ID_LENGTH) {
    return {
      id,
      rawInput: trimmed,
      isValid: false,
      error: "Không tìm thấy mã cửa hàng (shop_id) và mã sản phẩm (item_id) hợp lệ trong đường dẫn.",
      attribution: AttributionStatus.UNVERIFIED,
    };
  }

  // Canonical URL
  const canonicalUrl = `https://shopee.vn/product-i.${shopId}.${itemId}`;

  // Variant Model ID extraction
  const selectedModelId = extractModelIdFromExtraParams(url);
  const variantWarning = selectedModelId
    ? "URL chuẩn hoá không giữ lựa chọn mẫu/SKU; biến thể đã chọn có thể không được bảo toàn."
    : undefined;

  // Affiliate URL (DRAFT_AN_REDIR)
  const affiliateUrlObj = new URL("https://s.shopee.vn/an_redir");
  affiliateUrlObj.searchParams.set("origin_link", canonicalUrl);
  affiliateUrlObj.searchParams.set("affiliate_id", options.affiliateId.trim());
  affiliateUrlObj.searchParams.set("sub_id", options.subId.trim());
  const affiliateUrl = affiliateUrlObj.toString();

  return {
    id,
    rawInput: trimmed,
    isValid: true,
    shopId,
    itemId,
    canonicalUrl,
    affiliateUrl,
    affiliateId: options.affiliateId.trim(),
    subId: options.subId.trim(),
    selectedModelId,
    variantWarning,
    redirects: [trimmed, canonicalUrl],
    attribution: AttributionStatus.UNVERIFIED,
  };
}

function stripTrailingPunctuation(rawUrl: string): string {
  let cleaned = rawUrl;
  // Strip trailing punctuation common in prose: . , ; : ! ? " ' ) ] > »
  cleaned = cleaned.replace(/[.,;:!?'"”’»\]>]+$/u, "");
  // If there is an unmatched trailing ')', strip it
  while (cleaned.endsWith(")")) {
    const openCount = (cleaned.match(/\(/g) || []).length;
    const closeCount = (cleaned.match(/\)/g) || []).length;
    if (closeCount > openCount) {
      cleaned = cleaned.slice(0, -1);
    } else {
      break;
    }
  }
  return cleaned;
}

export function parseBatchInput(text: string, options: ConvertOptions): ConvertedRow[] {
  const lines = text.split(/\r?\n/);
  const rows: ConvertedRow[] = [];
  let counter = 1;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;

    // Check if line contains one or more URLs
    const urlMatches = trimmed.match(/https?:\/\/[^\s]+/gu);
    if (urlMatches && urlMatches.length > 0) {
      for (const urlStr of urlMatches) {
        const cleanedUrl = stripTrailingPunctuation(urlStr);
        rows.push(parseAndConvertShopeeLink(cleanedUrl, options, String(counter++)));
      }
    } else {
      // Line without http(s) URL -> report inline error
      rows.push(parseAndConvertShopeeLink(trimmed, options, String(counter++)));
    }
  }

  return rows;
}

export function formatRowsAsCsv(rows: ConvertedRow[]): string {
  const validRows = rows.filter((r) => r.isValid && r.affiliateUrl);
  const headers = [
    "STT",
    "Shop ID",
    "Item ID",
    "Sub ID",
    "Affiliate ID",
    "Model ID",
    "URL Goc",
    "URL Chuan Hoa",
    "URL Affiliate",
    "Trang Thai",
    "Canh Bao Bien The",
  ];

  const escapeCsv = (val: string | undefined | null) => {
    if (val === undefined || val === null) return '""';
    const str = String(val).replace(/"/g, '""');
    return `"${str}"`;
  };

  const lines = [
    headers.join(","),
    ...validRows.map((row, idx) =>
      [
        idx + 1,
        escapeCsv(row.shopId),
        escapeCsv(row.itemId),
        escapeCsv(row.subId),
        escapeCsv(row.affiliateId),
        escapeCsv(row.selectedModelId),
        escapeCsv(row.rawInput),
        escapeCsv(row.canonicalUrl),
        escapeCsv(row.affiliateUrl),
        escapeCsv(row.attribution),
        escapeCsv(row.variantWarning),
      ].join(","),
    ),
  ];

  return lines.join("\n");
}

export function formatRowsAsJson(rows: ConvertedRow[]): string {
  const validRows = rows.filter((r) => r.isValid && r.affiliateUrl);
  return JSON.stringify(
    validRows.map((r) => ({
      shopId: r.shopId,
      itemId: r.itemId,
      subId: r.subId,
      affiliateId: r.affiliateId,
      selectedModelId: r.selectedModelId ?? null,
      rawInput: r.rawInput,
      canonicalUrl: r.canonicalUrl,
      affiliateUrl: r.affiliateUrl,
      attribution: r.attribution,
      variantWarning: r.variantWarning ?? null,
    })),
    null,
    2,
  );
}
