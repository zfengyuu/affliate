/** Pure, no-network parser for supported Shopee Vietnam product and affiliate URLs. */

export type ShopeeProductFormat = "LONG_FORM" | "PRODUCT_PATH" | "AN_REDIR";
export type AffiliateEvidence = "AN_REDIR" | "TRACKING_QUERY" | null;
export type ShopeeParseError =
  | "INVALID_INPUT"
  | "MALFORMED_URL"
  | "MALFORMED_ENCODING"
  | "UNSUPPORTED_SCHEME"
  | "UNSUPPORTED_DOMAIN"
  | "UNSUPPORTED_FORMAT"
  | "AFFILIATE_ORIGIN_UNSUPPORTED";

export type ShopeeParseResult =
  | {
      ok: true;
      shop_id: string;
      item_id: string;
      format: ShopeeProductFormat;
      affiliate_link_detected: boolean;
      affiliate_evidence: AffiliateEvidence;
      attribution_status: "UNVERIFIED";
    }
  | {
      ok: false;
      error: ShopeeParseError;
      affiliate_link_detected: boolean;
      attribution_status: "UNVERIFIED";
    };

type DecodedUrl = { ok: true; url: URL } | { ok: false; error: ShopeeParseError };
type DirectProduct =
  | { ok: true; shop_id: string; item_id: string; format: "LONG_FORM" | "PRODUCT_PATH" }
  | { ok: false; error: ShopeeParseError };

const MAX_INPUT_LENGTH = 8_192;
const MAX_ID_LENGTH = 20;
const PRODUCT_HOSTS = new Set(["shopee.vn", "www.shopee.vn"]);
const AFFILIATE_HOST = "s.shopee.vn";
const AFFILIATE_MARKERS = new Set(["affiliate_id", "af_siteid", "uls_trackid"]);
const UNVERIFIED = "UNVERIFIED" as const;

function failure(error: ShopeeParseError, affiliateLinkDetected = false): ShopeeParseResult {
  return {
    ok: false,
    error,
    affiliate_link_detected: affiliateLinkDetected,
    attribution_status: UNVERIFIED,
  };
}

function isValidPercentEncoding(value: string): boolean {
  try {
    // Decode only to validate the escape sequence and UTF-8; callers choose
    // which individual path/query value may be decoded for interpretation.
    decodeURIComponent(value);
    return true;
  } catch {
    return false;
  }
}

function decodeInputUrl(input: unknown): DecodedUrl {
  if (typeof input !== "string") return { ok: false, error: "INVALID_INPUT" };

  let value = input.trim();
  if (value.length === 0 || value.length > MAX_INPUT_LENGTH) {
    return { ok: false, error: "INVALID_INPUT" };
  }
  const containsControlCharacter = Array.from(value).some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 0x1f || codePoint === 0x7f;
  });
  if (containsControlCharacter || value.includes("\\") || /\s/u.test(value)) {
    return { ok: false, error: "MALFORMED_URL" };
  }

  // Accept one whole-URL encoding layer, common when a link is copied from a
  // query value. Never recursively decode arbitrary input.
  if (/^https?%3a%2f%2f/iu.test(value)) {
    try {
      value = decodeURIComponent(value);
    } catch {
      return { ok: false, error: "MALFORMED_ENCODING" };
    }
  }
  if (!isValidPercentEncoding(value)) {
    return { ok: false, error: "MALFORMED_ENCODING" };
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, error: "MALFORMED_URL" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, error: "UNSUPPORTED_SCHEME" };
  }
  if (url.username !== "" || url.password !== "" || url.port !== "") {
    return { ok: false, error: "MALFORMED_URL" };
  }
  return { ok: true, url };
}

function decodePathSegments(url: URL): { ok: true; segments: string[] } | { ok: false; error: ShopeeParseError } {
  const rawSegments = url.pathname.split("/");
  if (rawSegments.shift() !== "") return { ok: false, error: "MALFORMED_URL" };
  if (rawSegments.at(-1) === "") rawSegments.pop();
  if (rawSegments.some((segment) => segment.length === 0)) {
    return { ok: false, error: "UNSUPPORTED_FORMAT" };
  }

  const segments: string[] = [];
  for (const segment of rawSegments) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return { ok: false, error: "MALFORMED_ENCODING" };
    }
    // Encoded separators must not change the path grammar after splitting.
    if (decoded.includes("/") || decoded.includes("\\")) {
      return { ok: false, error: "MALFORMED_ENCODING" };
    }
    segments.push(decoded);
  }
  return { ok: true, segments };
}

function validId(value: string | undefined): value is string {
  return value !== undefined && value.length <= MAX_ID_LENGTH && /^\d+$/u.test(value);
}

function parseDirectProductUrl(url: URL): DirectProduct {
  if (!PRODUCT_HOSTS.has(url.hostname)) return { ok: false, error: "UNSUPPORTED_DOMAIN" };
  const path = decodePathSegments(url);
  if (!path.ok) return path;

  const { segments } = path;
  if (segments.length === 3 && segments[0] === "product") {
    const [, shopId, itemId] = segments;
    if (validId(shopId) && validId(itemId)) {
      return { ok: true, shop_id: shopId, item_id: itemId, format: "PRODUCT_PATH" };
    }
    return { ok: false, error: "UNSUPPORTED_FORMAT" };
  }

  // IDs are accepted only from the terminal Shopee `-i.shop.item` grammar
  // (or its bare `i.shop.item` form). The human-readable slug is never parsed.
  if (segments.length === 1) {
    const match = /^(?:.*-)?i\.(\d{1,20})\.(\d{1,20})$/u.exec(segments[0] ?? "");
    if (match !== null) {
      return {
        ok: true,
        shop_id: match[1] ?? "",
        item_id: match[2] ?? "",
        format: "LONG_FORM",
      };
    }
  }
  return { ok: false, error: "UNSUPPORTED_FORMAT" };
}

function hasAffiliateTrackingMarkers(url: URL): boolean {
  for (const [name, value] of url.searchParams.entries()) {
    if (AFFILIATE_MARKERS.has(name.toLowerCase()) && value.trim().length > 0) return true;
  }
  return false;
}

/**
 * Parse supported Shopee URLs without making requests or resolving redirects.
 * An affiliate signature is only a format observation: attribution remains
 * UNVERIFIED until external evidence is supplied by a later workflow.
 */
export function parseShopeeUrl(input: unknown): ShopeeParseResult {
  const parsed = decodeInputUrl(input);
  if (!parsed.ok) return failure(parsed.error);

  const { url } = parsed;
  if (url.hostname === AFFILIATE_HOST) {
    const path = decodePathSegments(url);
    if (!path.ok) return failure(path.error, true);
    if (path.segments.length !== 1 || path.segments[0] !== "an_redir") {
      return failure("UNSUPPORTED_FORMAT", true);
    }

    const originLinks = url.searchParams.getAll("origin_link");
    if (originLinks.length !== 1 || originLinks[0] === undefined || originLinks[0].length === 0) {
      return failure("AFFILIATE_ORIGIN_UNSUPPORTED", true);
    }
    const origin = decodeInputUrl(originLinks[0]);
    if (!origin.ok) return failure("AFFILIATE_ORIGIN_UNSUPPORTED", true);
    const product = parseDirectProductUrl(origin.url);
    if (!product.ok) return failure("AFFILIATE_ORIGIN_UNSUPPORTED", true);
    return {
      ok: true,
      shop_id: product.shop_id,
      item_id: product.item_id,
      format: "AN_REDIR",
      affiliate_link_detected: true,
      affiliate_evidence: "AN_REDIR",
      attribution_status: UNVERIFIED,
    };
  }

  if (!PRODUCT_HOSTS.has(url.hostname)) return failure("UNSUPPORTED_DOMAIN");
  const product = parseDirectProductUrl(url);
  if (!product.ok) return failure(product.error);
  const affiliateLinkDetected = hasAffiliateTrackingMarkers(url);
  return {
    ok: true,
    shop_id: product.shop_id,
    item_id: product.item_id,
    format: product.format,
    affiliate_link_detected: affiliateLinkDetected,
    affiliate_evidence: affiliateLinkDetected ? "TRACKING_QUERY" : null,
    attribution_status: UNVERIFIED,
  };
}

/** Return an origin only for a parser-validated Shopee affiliate redirect. */
export function getShopeeAffiliateOrigin(input: unknown): string | null {
  const parsed = parseShopeeUrl(input);
  if (!parsed.ok || parsed.format !== "AN_REDIR") return null;
  const wrapper = decodeInputUrl(input);
  if (!wrapper.ok) return null;
  const origins = wrapper.url.searchParams.getAll("origin_link");
  return origins.length === 1 ? origins[0] ?? null : null;
}
