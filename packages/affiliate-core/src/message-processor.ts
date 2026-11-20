import { canonicalizeShopeeUrl } from "./canonicalize.ts";
import { getShopeeAffiliateOrigin, parseShopeeUrl } from "./parser.ts";
import type { ShopeeResolveResult } from "./resolver.ts";
import { extractMessageUrlTokens, MAX_MESSAGE_LENGTH } from "./message-rewriter.ts";

const MAX_SHORT_LINK_RESOLUTIONS = 2;
const MAX_LINKS_PER_MESSAGE = 64;
const MAX_PROCESSING_MESSAGE_BYTES = 220 * 1024;

export type MessageDiagnosticCode =
  | "UNSUPPORTED_CONTENT_TYPE"
  | "INVALID_TEXT"
  | "MESSAGE_TOO_LONG"
  | "MESSAGE_TOO_LARGE"
  | "NO_URLS"
  | "LINK_LIMIT"
  | "UNSUPPORTED_URL"
  | "AFFILIATE_ORIGIN_UNSUPPORTED"
  | "SHORT_LINK_RESOLVER_UNAVAILABLE"
  | "SHORT_LINK_RESOLUTION_FAILED"
  | "SHORT_LINK_LIMIT";

export interface MessageProcessingDiagnostic {
  code: MessageDiagnosticCode;
  start?: number;
  end?: number;
}

export interface ProcessedProductCandidate {
  canonical_url: string;
  shop_id: string;
  item_id: string;
  model_id: string | null;
  attribution_status: "UNVERIFIED";
  status: "READY" | "NEEDS_REVIEW";
  warnings: Array<{ code: "VARIANT_SELECTION_NOT_PRESERVED"; message: string }>;
}

export interface MessageProcessingResult {
  status: "READY" | "NEEDS_REVIEW" | "UNSUPPORTED";
  product_candidates: ProcessedProductCandidate[];
  diagnostics: MessageProcessingDiagnostic[];
  links_seen: number;
}

export type ShopeeShortLinkResolver = (input: unknown) => Promise<ShopeeResolveResult>;

export interface MessageProcessingOptions {
  /**
   * Inject the existing bounded Shopee resolver. Leaving this unset never performs a lookup;
   * production callers must opt into the resolver explicitly and tests can supply a mock.
   */
  resolveShortLink?: ShopeeShortLinkResolver;
}

type MessageContentObject = {
  kind?: unknown;
  type?: unknown;
  text?: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unsupported(code: MessageDiagnosticCode): MessageProcessingResult {
  return {
    status: "UNSUPPORTED",
    product_candidates: [],
    diagnostics: [{ code }],
    links_seen: 0,
  };
}

function diagnostic(code: MessageDiagnosticCode, start: number, end: number): MessageProcessingDiagnostic {
  return { code, start, end };
}

function candidateForUrl(originUrl: string): ProcessedProductCandidate | null {
  const canonical = canonicalizeShopeeUrl(originUrl);
  if (!canonical.ok) return null;
  const warnings = canonical.warnings.map(({ code, message }) => ({ code, message }));
  return {
    canonical_url: canonical.canonicalUrl,
    shop_id: canonical.shopId,
    item_id: canonical.itemId,
    model_id: canonical.selectedModelId,
    attribution_status: "UNVERIFIED",
    status: warnings.length > 0 ? "NEEDS_REVIEW" : "READY",
    warnings,
  };
}

function fromParsedUrl(url: string): { candidate?: ProcessedProductCandidate; diagnostic?: MessageDiagnosticCode } {
  const parsed = parseShopeeUrl(url);
  if (!parsed.ok) {
    return {
      diagnostic: parsed.error === "AFFILIATE_ORIGIN_UNSUPPORTED"
        ? "AFFILIATE_ORIGIN_UNSUPPORTED"
        : "UNSUPPORTED_URL",
    };
  }

  const originUrl = parsed.format === "AN_REDIR"
    ? getShopeeAffiliateOrigin(url)
    : url;
  if (originUrl === null) return { diagnostic: "AFFILIATE_ORIGIN_UNSUPPORTED" };
  const candidate = candidateForUrl(originUrl);
  return candidate === null
    ? { diagnostic: "UNSUPPORTED_URL" }
    : { candidate };
}

async function resolveShortUrl(
  sourceUrl: string,
  resolver: ShopeeShortLinkResolver | undefined,
): Promise<{ candidate?: ProcessedProductCandidate; diagnostic: MessageDiagnosticCode }> {
  if (!resolver) return { diagnostic: "SHORT_LINK_RESOLVER_UNAVAILABLE" };
  try {
    const resolved = await resolver(sourceUrl);
    if (!resolved.ok) return { diagnostic: "SHORT_LINK_RESOLUTION_FAILED" };
    const result = fromParsedUrl(resolved.final_url);
    return result.candidate
      ? { candidate: result.candidate, diagnostic: "UNSUPPORTED_URL" }
      : { diagnostic: result.diagnostic ?? "UNSUPPORTED_URL" };
  } catch {
    return { diagnostic: "SHORT_LINK_RESOLUTION_FAILED" };
  }
}

/** Extract safe Shopee product candidates from message text without rewriting its URLs. */
export async function processMessageContent(
  input: unknown,
  options: MessageProcessingOptions = {},
): Promise<MessageProcessingResult> {
  let text: unknown;
  if (typeof input === "string") {
    text = input;
  } else if (isRecord(input)) {
    const content = input as MessageContentObject;
    const kind = content.kind ?? content.type;
    if (typeof kind !== "string" || kind.toLowerCase() !== "text") {
      return unsupported("UNSUPPORTED_CONTENT_TYPE");
    }
    text = content.text;
  } else {
    return unsupported("UNSUPPORTED_CONTENT_TYPE");
  }

  if (typeof text !== "string") return unsupported("INVALID_TEXT");
  if (text.length > MAX_MESSAGE_LENGTH) return unsupported("MESSAGE_TOO_LONG");
  if (new TextEncoder().encode(text).byteLength > MAX_PROCESSING_MESSAGE_BYTES) {
    return unsupported("MESSAGE_TOO_LARGE");
  }

  const tokens = extractMessageUrlTokens(text);
  if (tokens.length === 0) return unsupported("NO_URLS");

  const productCandidates: ProcessedProductCandidate[] = [];
  const diagnostics: MessageProcessingDiagnostic[] = [];
  let shortLinksResolved = 0;

  for (const token of tokens.slice(0, MAX_LINKS_PER_MESSAGE)) {
    const parsed = parseShopeeUrl(token.candidateUrl);
    if (parsed.ok) {
      const result = fromParsedUrl(token.candidateUrl);
      if (result.candidate) productCandidates.push(result.candidate);
      else diagnostics.push(diagnostic(result.diagnostic ?? "UNSUPPORTED_URL", token.start, token.end));
      continue;
    }

    if (parsed.error === "AFFILIATE_ORIGIN_UNSUPPORTED") {
      diagnostics.push(diagnostic("AFFILIATE_ORIGIN_UNSUPPORTED", token.start, token.end));
      continue;
    }

    // The existing parser distinguishes short Shopee URLs from the an_redir wrapper.
    // Only its unsupported short-format result is eligible for the bounded resolver.
    if (parsed.affiliate_link_detected && parsed.error === "UNSUPPORTED_FORMAT") {
      if (shortLinksResolved >= MAX_SHORT_LINK_RESOLUTIONS) {
        diagnostics.push(diagnostic("SHORT_LINK_LIMIT", token.start, token.end));
        continue;
      }
      shortLinksResolved += 1;
      const result = await resolveShortUrl(token.candidateUrl, options.resolveShortLink);
      if (result.candidate) productCandidates.push(result.candidate);
      else diagnostics.push(diagnostic(result.diagnostic, token.start, token.end));
      continue;
    }

    diagnostics.push(diagnostic("UNSUPPORTED_URL", token.start, token.end));
  }

  if (tokens.length > MAX_LINKS_PER_MESSAGE) {
    const overflow = tokens[MAX_LINKS_PER_MESSAGE];
    if (overflow) diagnostics.push(diagnostic("LINK_LIMIT", overflow.start, overflow.end));
  }

  return {
    status: productCandidates.some((candidate) => candidate.status === "NEEDS_REVIEW")
      ? "NEEDS_REVIEW"
      : productCandidates.length > 0
        ? "READY"
        : "UNSUPPORTED",
    product_candidates: productCandidates,
    diagnostics,
    links_seen: tokens.length,
  };
}
