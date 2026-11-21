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

function decodeInputUrl(
  input: unknown,
): { ok: true; url: URL } | { ok: false; error: string } {
  if (typeof input !== "string") {
    return { ok: false, error: "Đầu vào không phải là chuỗi văn bản." };
  }

  let value = input.trim();
  if (value.length === 0) {
    return { ok: false, error: "Đường dẫn không được để trống." };
  }
  if (value.length > MAX_INPUT_LENGTH) {
    return {
      ok: false,
      error: `Đường dẫn vượt quá giới hạn độ dài (${MAX_INPUT_LENGTH} ký tự).`,
    };
  }

  const containsControlCharacter = Array.from(value).some((char) => {
    const code = char.codePointAt(0) ?? 0;
    return code <= 0x1f || code === 0x7f;
  });
  if (containsControlCharacter || value.includes("\\") || /\s/u.test(value)) {
    return {
      ok: false,
      error: "Đường dẫn chứa ký tự điều khiển hoặc khoảng trắng không hợp lệ.",
    };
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
    return {
      ok: false,
      error: "Giao thức không được hỗ trợ (chỉ chấp nhận http hoặc https).",
    };
  }

  if (url.username !== "" || url.password !== "" || url.port !== "") {
    return {
      ok: false,
      error: "URL không được chứa thông tin đăng nhập hoặc cổng tùy chỉnh.",
    };
  }

  return { ok: true, url };
}

const MAX_EXTRA_PARAMS_LENGTH = 4_096;
const MAX_MODEL_ID_LENGTH = 20;

type ModelIdResult =
  { ok: true; modelId: string | null } | { ok: false; error: string };

type JsonObjectScan = {
  duplicateKey: boolean;
  nestedModelId: boolean;
  rootProperties: Map<string, string>;
};

function isJsonWhitespace(code: number): boolean {
  return code === 0x09 || code === 0x0a || code === 0x0d || code === 0x20;
}

function skipWhitespace(source: string, cursor: { value: number }): void {
  while (
    cursor.value < source.length &&
    isJsonWhitespace(source.charCodeAt(cursor.value))
  ) {
    cursor.value += 1;
  }
}

function readJsonString(source: string, cursor: { value: number }): string {
  const start = cursor.value;
  if (source[cursor.value] !== '"') throw new Error("Invalid JSON string");
  cursor.value += 1;
  while (cursor.value < source.length) {
    const character = source[cursor.value];
    if (character === "\\") {
      cursor.value += 2;
      continue;
    }
    cursor.value += 1;
    if (character === '"') {
      return JSON.parse(source.slice(start, cursor.value)) as string;
    }
  }
  throw new Error("Unterminated JSON string");
}

function scanJsonObject(source: string): JsonObjectScan {
  const cursor = { value: 0 };
  const result: JsonObjectScan = {
    duplicateKey: false,
    nestedModelId: false,
    rootProperties: new Map(),
  };

  const expect = (character: string): void => {
    skipWhitespace(source, cursor);
    if (source[cursor.value] !== character)
      throw new Error("Invalid JSON structure");
    cursor.value += 1;
  };

  const parseValue = (depth: number): void => {
    skipWhitespace(source, cursor);
    const character = source[cursor.value];
    if (character === '"') {
      readJsonString(source, cursor);
      return;
    }
    if (character === "{") {
      parseObject(depth);
      return;
    }
    if (character === "[") {
      parseArray(depth);
      return;
    }
    const start = cursor.value;
    while (cursor.value < source.length) {
      const char = source[cursor.value];
      const code = source.charCodeAt(cursor.value);
      if (
        char === "," ||
        char === "]" ||
        char === "}" ||
        isJsonWhitespace(code)
      )
        break;
      cursor.value += 1;
    }
    if (cursor.value === start) throw new Error("Invalid JSON value");
  };

  const parseArray = (depth: number): void => {
    expect("[");
    skipWhitespace(source, cursor);
    if (source[cursor.value] === "]") {
      cursor.value += 1;
      return;
    }
    for (;;) {
      parseValue(depth + 1);
      skipWhitespace(source, cursor);
      if (source[cursor.value] === "]") {
        cursor.value += 1;
        return;
      }
      expect(",");
    }
  };

  const parseObject = (depth: number): void => {
    expect("{");
    skipWhitespace(source, cursor);
    if (source[cursor.value] === "}") {
      cursor.value += 1;
      return;
    }

    const keys = new Set<string>();
    for (;;) {
      skipWhitespace(source, cursor);
      const key = readJsonString(source, cursor);
      if (keys.has(key)) result.duplicateKey = true;
      keys.add(key);
      expect(":");
      skipWhitespace(source, cursor);
      const valueStart = cursor.value;
      parseValue(depth + 1);
      if (depth === 0)
        result.rootProperties.set(key, source.slice(valueStart, cursor.value));
      else if (key === "display_model_id") result.nestedModelId = true;
      skipWhitespace(source, cursor);
      if (source[cursor.value] === "}") {
        cursor.value += 1;
        return;
      }
      expect(",");
    }
  };

  parseObject(0);
  skipWhitespace(source, cursor);
  if (cursor.value !== source.length) throw new Error("Trailing JSON content");
  return result;
}

function decodeExtraParams(value: string): string | null {
  if (value.length > MAX_EXTRA_PARAMS_LENGTH) return null;
  const trimmed = value.trim();
  if (/^%7b/iu.test(trimmed) || /^%257b/iu.test(trimmed)) {
    try {
      const decoded = decodeURIComponent(trimmed);
      return decoded.length <= MAX_EXTRA_PARAMS_LENGTH ? decoded : null;
    } catch {
      return null;
    }
  }
  return trimmed;
}

function extractModelIdFromExtraParams(url: URL): ModelIdResult {
  const entries = [...url.searchParams.entries()];
  const extraParamsEntries = entries.filter(
    ([key]) => key.toLowerCase() === "extraparams",
  );
  const directModelEntries = entries.filter(
    ([key]) => key.toLowerCase() === "display_model_id",
  );

  if (directModelEntries.length > 1 || extraParamsEntries.length > 1) {
    return {
      ok: false,
      error: "Tham số extraParams hoặc display_model_id bị trùng lặp.",
    };
  }
  if (directModelEntries.length === 1) {
    return {
      ok: false,
      error:
        "display_model_id trực tiếp trên URL không được hỗ trợ (phải nằm trong extraParams).",
    };
  }
  if (extraParamsEntries.length === 0) {
    return { ok: true, modelId: null };
  }
  // Case sensitive key check: must be exactly "extraParams"
  if (extraParamsEntries[0][0] !== "extraParams") {
    return { ok: false, error: "Tên tham số phải chính xác là 'extraParams'." };
  }

  const jsonText = decodeExtraParams(extraParamsEntries[0][1]);
  if (jsonText === null || jsonText.length === 0) {
    return {
      ok: false,
      error: "Tham số extraParams không hợp lệ hoặc quá dài.",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return {
      ok: false,
      error: "Tham số extraParams không phải là chuỗi JSON hợp lệ.",
    };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Tham số extraParams phải là một JSON object." };
  }

  let scanned: JsonObjectScan;
  try {
    scanned = scanJsonObject(jsonText);
  } catch {
    return {
      ok: false,
      error: "Cấu trúc JSON trong extraParams không hợp lệ.",
    };
  }

  if (scanned.duplicateKey) {
    return {
      ok: false,
      error: "Tham số extraParams chứa các khóa bị trùng lặp.",
    };
  }

  const rawModel = scanned.rootProperties.get("display_model_id");
  if (rawModel === undefined) {
    return scanned.nestedModelId
      ? {
          ok: false,
          error: "display_model_id không được nằm trong object lồng nhau.",
        }
      : { ok: true, modelId: null };
  }
  if (scanned.nestedModelId) {
    return {
      ok: false,
      error: "display_model_id bị trùng lặp ở cấp lồng nhau.",
    };
  }

  let selectedModelId: string;
  if (rawModel.startsWith('"')) {
    try {
      const value: unknown = JSON.parse(rawModel);
      if (typeof value !== "string") {
        return {
          ok: false,
          error: "Giá trị display_model_id phải là chuỗi chữ số hợp lệ.",
        };
      }
      selectedModelId = value;
    } catch {
      return {
        ok: false,
        error: "Chuỗi display_model_id trong JSON không hợp lệ.",
      };
    }
  } else if (/^\d+$/u.test(rawModel)) {
    selectedModelId = rawModel;
  } else {
    // Malformed numeric token: e.g. float (1.5), scientific notation (1e3), negative (-10)
    return {
      ok: false,
      error: `Mã biến thể '${rawModel}' không hợp lệ (phải là các chữ số nguyên dương).`,
    };
  }

  if (
    selectedModelId.length === 0 ||
    selectedModelId.length > MAX_MODEL_ID_LENGTH ||
    !/^\d+$/u.test(selectedModelId)
  ) {
    return {
      ok: false,
      error: `Mã biến thể '${selectedModelId}' không hợp lệ (tối đa ${MAX_MODEL_ID_LENGTH} chữ số nguyên).`,
    };
  }

  return { ok: true, modelId: selectedModelId };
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
      error:
        "Mã sub_id không hợp lệ (yêu cầu chữ, số, gạch dưới hoặc gạch ngang, tối đa 64 ký tự).",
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
          error:
            "Liên kết rút gọn s.shopee.vn cần bước giải mã chuyển hướng HTTP để trích xuất mã sản phẩm.",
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
  const productPathMatch = /^\/product\/(\d{1,20})\/(\d{1,20})(?:\/.*)?$/u.exec(
    pathname,
  );
  if (productPathMatch) {
    shopId = productPathMatch[1];
    itemId = productPathMatch[2];
  }

  // Pattern 2: /slug-i.{shopId}.{itemId} or /i.{shopId}.{itemId}
  if (!shopId || !itemId) {
    const longFormMatch =
      /(?:^|\/)(?:.*-)?i\.(\d{1,20})\.(\d{1,20})(?:\/.*)?$/u.exec(pathname);
    if (longFormMatch) {
      shopId = longFormMatch[1];
      itemId = longFormMatch[2];
    }
  }

  if (
    !shopId ||
    !itemId ||
    shopId.length > MAX_ID_LENGTH ||
    itemId.length > MAX_ID_LENGTH
  ) {
    return {
      id,
      rawInput: trimmed,
      isValid: false,
      error:
        "Không tìm thấy mã cửa hàng (shop_id) và mã sản phẩm (item_id) hợp lệ trong đường dẫn.",
      attribution: AttributionStatus.UNVERIFIED,
    };
  }

  // Canonical URL
  const canonicalUrl = `https://shopee.vn/product-i.${shopId}.${itemId}`;

  // Variant Model ID extraction and validation
  const modelResult = extractModelIdFromExtraParams(url);
  if (!modelResult.ok) {
    return {
      id,
      rawInput: trimmed,
      isValid: false,
      error: modelResult.error,
      attribution: AttributionStatus.UNVERIFIED,
    };
  }

  const selectedModelId = modelResult.modelId;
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

export function parseBatchInput(
  text: string,
  options: ConvertOptions,
): ConvertedRow[] {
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
        rows.push(
          parseAndConvertShopeeLink(cleanedUrl, options, String(counter++)),
        );
      }
    } else {
      // Line without http(s) URL -> report inline error
      rows.push(parseAndConvertShopeeLink(trimmed, options, String(counter++)));
    }
  }

  return rows;
}

/**
 * Quotes a CSV field and prefixes spreadsheet formula-leading values with an apostrophe
 * to prevent CSV Formula Injection (DDE) in Excel, Google Sheets, and LibreOffice.
 *
 * Values starting with =, +, -, @, \t, or \r are neutralized.
 */
export function sanitizeCsvCell(val: string | undefined | null): string {
  if (val === undefined || val === null) return '""';
  let str = String(val);
  const trimmedStart = str.trimStart();
  if (
    str.startsWith("=") ||
    str.startsWith("+") ||
    str.startsWith("-") ||
    str.startsWith("@") ||
    str.startsWith("\t") ||
    str.startsWith("\r") ||
    trimmedStart.startsWith("=") ||
    trimmedStart.startsWith("+") ||
    trimmedStart.startsWith("-") ||
    trimmedStart.startsWith("@")
  ) {
    str = `'${str}`;
  }
  const escaped = str.replace(/"/g, '""');
  return `"${escaped}"`;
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

  const lines = [
    headers.join(","),
    ...validRows.map((row, idx) =>
      [
        idx + 1,
        sanitizeCsvCell(row.shopId),
        sanitizeCsvCell(row.itemId),
        sanitizeCsvCell(row.subId),
        sanitizeCsvCell(row.affiliateId),
        sanitizeCsvCell(row.selectedModelId),
        sanitizeCsvCell(row.rawInput),
        sanitizeCsvCell(row.canonicalUrl),
        sanitizeCsvCell(row.affiliateUrl),
        sanitizeCsvCell(row.attribution),
        sanitizeCsvCell(row.variantWarning),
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
