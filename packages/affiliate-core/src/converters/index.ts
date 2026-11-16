import type { AffiliateConverterErrorCode, AffiliateConverterMode, AffiliateConverterRequest, AffiliateConverterResponse, DraftAnRedirParams, GeneratedAffiliateLink } from "../../../contracts/src/affiliate.ts";
// @ts-expect-error Node's source test runner loads workspace .ts sources directly; package NodeNext config requires explicit extensions.
import { AttributionStatus } from "../../../contracts/src/enums.ts";
// @ts-expect-error Node's source test runner loads workspace .ts sources directly; package NodeNext config requires explicit extensions.
import { canonicalizeShopeeUrl } from "../canonicalize.ts";
import type { CanonicalizeResult } from "../canonicalize.ts";

const AN_REDIR_ENDPOINT = "https://s.shopee.vn/an_redir";
const MAX_AFFILIATE_ID_LENGTH = 20;
const MAX_SUB_ID_LENGTH = 64;

// These are bounded local input rules for this app, not Shopee-published limits.
const AFFILIATE_ID_PATTERN = /^[0-9]{1,20}$/u;
const SUB_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u;
const RESERVED_ORIGIN_QUERY_KEYS = new Set([
  "origin_link",
  "affiliate_id",
  "sub_id",
  "af_siteid",
  "uls_trackid",
  "redirect",
  "redirect_url",
  "url",
  "target",
  "target_url",
  "destination",
  "next",
  "return",
  "return_url",
]);

export interface AffiliateConverterStrategy {
  readonly mode: AffiliateConverterMode;
  convert(request: AffiliateConverterRequest): AffiliateConverterResponse;
}

function failure(error: AffiliateConverterErrorCode): AffiliateConverterResponse {
  return { ok: false, error };
}

function sourceUrl(input: string): URL | null {
  let value = input.trim();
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

function hasInjectedConverterQuery(input: string): boolean {
  const parsed = sourceUrl(input);
  if (parsed === null) return true;
  return [...parsed.searchParams.keys()].some((key) => RESERVED_ORIGIN_QUERY_KEYS.has(key.toLowerCase()));
}

function validAffiliateId(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_AFFILIATE_ID_LENGTH && AFFILIATE_ID_PATTERN.test(value);
}

function validSubId(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_SUB_ID_LENGTH && SUB_ID_PATTERN.test(value);
}

function buildDraftLink(
  params: DraftAnRedirParams,
  originalUrl: string,
  canonical: Extract<CanonicalizeResult, { ok: true }>,
): AffiliateConverterResponse {
  if (!validAffiliateId(params.affiliateId)) return failure("INVALID_AFFILIATE_ID");
  if (!validSubId(params.subId)) return failure("INVALID_SUB_ID");
  if (params.originLink !== canonical.canonicalUrl) return failure("INVALID_ORIGIN_URL");

  // Construct a new allowlisted URL; never copy caller query parameters.
  // URLSearchParams performs the single encoding layer for origin_link.
  const output = new URL(AN_REDIR_ENDPOINT);
  output.searchParams.set("origin_link", canonical.canonicalUrl);
  output.searchParams.set("affiliate_id", params.affiliateId);
  output.searchParams.set("sub_id", params.subId);

  const generated: GeneratedAffiliateLink = {
    originalUrl,
    canonicalUrl: canonical.canonicalUrl,
    affiliateUrl: output.toString(),
    attribution: AttributionStatus.UNVERIFIED,
    ...(canonical.warnings[0] === undefined ? {} : { variantWarning: canonical.warnings[0].message }),
  };
  return {
    ok: true,
    data: { mode: "DRAFT_AN_REDIR", status: "READY", generated },
  };
}

const draftAnRedirStrategy: AffiliateConverterStrategy = {
  mode: "DRAFT_AN_REDIR",
  convert(request) {
    if (typeof request.originalUrl !== "string" || request.originalUrl.length === 0) {
      return failure("INVALID_ORIGIN_URL");
    }
    if (!validAffiliateId(request.affiliateId)) return failure("INVALID_AFFILIATE_ID");
    if (!validSubId(request.subId)) return failure("INVALID_SUB_ID");

    const canonical = canonicalizeShopeeUrl(request.originalUrl);
    if (!canonical.ok || hasInjectedConverterQuery(request.originalUrl)) return failure("INVALID_ORIGIN_URL");
    return buildDraftLink(
      {
        originLink: canonical.canonicalUrl,
        affiliateId: request.affiliateId,
        subId: request.subId,
      },
      request.originalUrl,
      canonical,
    );
  },
};

const officialApiStrategy: AffiliateConverterStrategy = {
  mode: "OFFICIAL_API",
  convert() {
    return {
      ok: true,
      data: {
        mode: "OFFICIAL_API",
        status: "UNAVAILABLE",
        reason: "NOT_CONFIGURED",
        attribution: AttributionStatus.UNVERIFIED,
      },
    };
  },
};

const disabledStrategy: AffiliateConverterStrategy = {
  mode: "DISABLED",
  convert() {
    return { ok: true, data: { mode: "DISABLED", status: "DISABLED" } };
  },
};

export const AFFILIATE_CONVERTER_STRATEGIES: Readonly<
  Record<AffiliateConverterMode, AffiliateConverterStrategy>
> = Object.freeze({
  DRAFT_AN_REDIR: draftAnRedirStrategy,
  OFFICIAL_API: officialApiStrategy,
  DISABLED: disabledStrategy,
});

/** Dispatches one of the three typed converter modes without network access. */
export function convertAffiliateLink(request: AffiliateConverterRequest): AffiliateConverterResponse {
  if (request === null || typeof request !== "object") return failure("UNSUPPORTED_MODE");
  const strategy = AFFILIATE_CONVERTER_STRATEGIES[request.mode];
  return strategy === undefined ? failure("UNSUPPORTED_MODE") : strategy.convert(request);
}
