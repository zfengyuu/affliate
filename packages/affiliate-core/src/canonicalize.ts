// @ts-expect-error Node's source test runner loads .ts directly; NodeNext resolves this source import with the documented suffix rule.
import { parseShopeeUrl, type ShopeeParseError } from "./parser.ts";

const MAX_URL_LENGTH = 8_192;
const MAX_EXTRA_PARAMS_LENGTH = 4_096;
const MAX_MODEL_ID_LENGTH = 20;
const EXTRA_PARAMS_KEY = "extraparams";
const MODEL_ID_KEY = "display_model_id";

export type CanonicalizeError =
  | ShopeeParseError
  | "UNSUPPORTED_INPUT_FORMAT"
  | "MALFORMED_EXTRA_PARAMS"
  | "AMBIGUOUS_EXTRA_PARAMS";

export type CanonicalizeWarning = {
  code: "VARIANT_SELECTION_NOT_PRESERVED";
  message: string;
};

export type CanonicalizeResult =
  | {
      ok: true;
      shopId: string;
      itemId: string;
      canonicalUrl: string;
      selectedModelId: string | null;
      warnings: CanonicalizeWarning[];
    }
  | { ok: false; error: CanonicalizeError };

type JsonObjectScan = {
  duplicateKey: boolean;
  nestedModelId: boolean;
  rootProperties: Map<string, string>;
};

function skipWhitespace(source: string, cursor: { value: number }): void {
  while (isJsonWhitespace(source.charCodeAt(cursor.value))) cursor.value += 1;
}

function isJsonWhitespace(code: number): boolean {
  return code === 0x09 || code === 0x0a || code === 0x0d || code === 0x20;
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

/**
 * JSON.parse validates syntax. This bounded second pass preserves the raw
 * number token for display_model_id and catches duplicate object keys before
 * the parsed value can silently choose one of them.
 */
function scanJsonObject(source: string): JsonObjectScan {
  const cursor = { value: 0 };
  const result: JsonObjectScan = {
    duplicateKey: false,
    nestedModelId: false,
    rootProperties: new Map(),
  };

  const expect = (character: string): void => {
    skipWhitespace(source, cursor);
    if (source[cursor.value] !== character) throw new Error("Invalid JSON structure");
    cursor.value += 1;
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
      if (depth === 0) result.rootProperties.set(key, source.slice(valueStart, cursor.value));
      else if (key === MODEL_ID_KEY) result.nestedModelId = true;
      skipWhitespace(source, cursor);
      if (source[cursor.value] === "}") {
        cursor.value += 1;
        return;
      }
      expect(",");
    }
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
      const character = source[cursor.value];
      const code = source.charCodeAt(cursor.value);
      if (character === "," || character === "]" || character === "}" || isJsonWhitespace(code)) break;
      cursor.value += 1;
    }
    if (cursor.value === start) throw new Error("Invalid JSON value");
  };

  parseObject(0);
  skipWhitespace(source, cursor);
  if (cursor.value !== source.length) throw new Error("Trailing JSON content");
  return result;
}

function decodeWholeUrl(input: unknown): URL | null {
  if (typeof input !== "string") return null;
  let value = input.trim();
  if (value.length === 0 || value.length > MAX_URL_LENGTH) return null;
  if (/^https?%3a%2f%2f/iu.test(value)) {
    try {
      value = decodeURIComponent(value);
    } catch {
      return null;
    }
  }
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function decodeExtraParams(value: string): string | null {
  if (value.length > MAX_EXTRA_PARAMS_LENGTH) return null;
  const trimmed = value.trim();
  // URLSearchParams decodes the normal query layer. Permit one additional
  // percent-encoded JSON layer for links that encode the query value twice.
  if (/^%7b/iu.test(trimmed)) {
    try {
      const decoded = decodeURIComponent(trimmed);
      return decoded.length <= MAX_EXTRA_PARAMS_LENGTH ? decoded : null;
    } catch {
      return null;
    }
  }
  return trimmed;
}

function getSelectedModelId(url: URL): { ok: true; value: string | null } | { ok: false; error: CanonicalizeError } {
  const entries = [...url.searchParams.entries()];
  const extraParamsEntries = entries.filter(([key]) => key.toLowerCase() === EXTRA_PARAMS_KEY);
  const directModelEntries = entries.filter(([key]) => key.toLowerCase() === MODEL_ID_KEY);

  if (directModelEntries.length > 1 || extraParamsEntries.length > 1) {
    return { ok: false, error: "AMBIGUOUS_EXTRA_PARAMS" };
  }
  // Only the documented extraParams.display_model_id form is supported; a
  // direct query parameter would otherwise be silently dropped by cleaning.
  if (directModelEntries.length === 1) return { ok: false, error: "MALFORMED_EXTRA_PARAMS" };
  if (extraParamsEntries.length === 0) return { ok: true, value: null };
  if (extraParamsEntries[0]?.[0] !== "extraParams") return { ok: false, error: "MALFORMED_EXTRA_PARAMS" };

  const jsonText = decodeExtraParams(extraParamsEntries[0][1]);
  if (jsonText === null || jsonText.length === 0) return { ok: false, error: "MALFORMED_EXTRA_PARAMS" };

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText) as unknown;
  } catch {
    return { ok: false, error: "MALFORMED_EXTRA_PARAMS" };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "MALFORMED_EXTRA_PARAMS" };
  }

  let scanned: JsonObjectScan;
  try {
    scanned = scanJsonObject(jsonText);
  } catch {
    return { ok: false, error: "MALFORMED_EXTRA_PARAMS" };
  }
  if (scanned.duplicateKey) return { ok: false, error: "AMBIGUOUS_EXTRA_PARAMS" };
  const rawModel = scanned.rootProperties.get(MODEL_ID_KEY);
  if (rawModel === undefined) {
    return scanned.nestedModelId
      ? { ok: false, error: "MALFORMED_EXTRA_PARAMS" }
      : { ok: true, value: null };
  }
  if (scanned.nestedModelId) return { ok: false, error: "AMBIGUOUS_EXTRA_PARAMS" };

  let selectedModelId: string;
  if (rawModel.startsWith('"')) {
    try {
      const value: unknown = JSON.parse(rawModel);
      if (typeof value !== "string") return { ok: false, error: "MALFORMED_EXTRA_PARAMS" };
      selectedModelId = value;
    } catch {
      return { ok: false, error: "MALFORMED_EXTRA_PARAMS" };
    }
  } else if (/^\d+$/u.test(rawModel)) {
    // Keep the source token as text. Converting through Number would lose
    // precision for long Shopee identifiers.
    selectedModelId = rawModel;
  } else {
    return { ok: false, error: "MALFORMED_EXTRA_PARAMS" };
  }

  if (selectedModelId.length === 0 || selectedModelId.length > MAX_MODEL_ID_LENGTH || !/^\d+$/u.test(selectedModelId)) {
    return { ok: false, error: "MALFORMED_EXTRA_PARAMS" };
  }
  return { ok: true, value: selectedModelId };
}

/**
 * Canonicalize a parser-supported Shopee product URL. The canonical URL
 * identifies the product only; selected SKU/model metadata and its warning
 * remain separate so callers can persist or display them.
 */
export function canonicalizeShopeeUrl(input: unknown): CanonicalizeResult {
  const parsed = parseShopeeUrl(input);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  if (parsed.format === "AN_REDIR") return { ok: false, error: "UNSUPPORTED_INPUT_FORMAT" };

  const url = decodeWholeUrl(input);
  if (url === null) return { ok: false, error: "MALFORMED_URL" };
  const model = getSelectedModelId(url);
  if (!model.ok) return model;

  const warnings: CanonicalizeWarning[] = model.value === null
    ? []
    : [{
        code: "VARIANT_SELECTION_NOT_PRESERVED",
        message: "URL chuẩn hoá không giữ lựa chọn mẫu/SKU; biến thể đã chọn có thể không được bảo toàn.",
      }];

  return {
    ok: true,
    shopId: parsed.shop_id,
    itemId: parsed.item_id,
    canonicalUrl: `https://shopee.vn/product-i.${parsed.shop_id}.${parsed.item_id}`,
    selectedModelId: model.value,
    warnings,
  };
}
