/**
 * Bòn Bon Automation — Shared Contracts: Affiliate Core Types
 * Schema Version: 1
 */

import type { AttributionStatus } from './enums.ts';

/**
 * Result of parsing a raw Shopee link.
 */
export interface ParsedShopeeUrl {
  rawUrl: string;
  shopId: string;
  itemId: string;
  displayModelId?: string;
  canonicalUrl: string;
  isShortLink: boolean;
  variantWarning?: string;
}

/**
 * Parameters required to generate a DRAFT_AN_REDIR affiliate URL.
 */
export interface DraftAnRedirParams {
  originLink: string;
  affiliateId: string;
  subId: string;
}

/**
 * Generated affiliate link package with strict attribution labeling.
 */
export interface GeneratedAffiliateLink {
  originalUrl: string;
  canonicalUrl: string;
  affiliateUrl: string;
  attribution: AttributionStatus;
  variantWarning?: string;
}

/** Converter modes currently available to the application. */
export const AffiliateConverterMode = {
  DRAFT_AN_REDIR: 'DRAFT_AN_REDIR',
  OFFICIAL_API: 'OFFICIAL_API',
  DISABLED: 'DISABLED',
} as const;
export type AffiliateConverterMode = (typeof AffiliateConverterMode)[keyof typeof AffiliateConverterMode];

/** Input for the local converter strategy dispatcher. */
export interface AffiliateConverterRequest {
  mode: AffiliateConverterMode;
  /** Direct product URL; short-link resolution belongs to the resolver layer. */
  originalUrl?: string;
  affiliateId?: string;
  subId?: string;
}

export type AffiliateConverterErrorCode =
  | 'UNSUPPORTED_MODE'
  | 'INVALID_ORIGIN_URL'
  | 'INVALID_AFFILIATE_ID'
  | 'INVALID_SUB_ID';

/**
 * Typed mode result. OFFICIAL_API deliberately remains unavailable until its
 * credential-gated integration exists; draft links never imply attribution.
 */
export type AffiliateConverterResponse =
  | {
      ok: true;
      data: {
        mode: 'DRAFT_AN_REDIR';
        status: 'READY';
        generated: GeneratedAffiliateLink;
      };
    }
  | {
      ok: true;
      data: {
        mode: 'OFFICIAL_API';
        status: 'UNAVAILABLE';
        reason: 'NOT_CONFIGURED';
        attribution: typeof AttributionStatus.UNVERIFIED;
      };
    }
  | { ok: true; data: { mode: 'DISABLED'; status: 'DISABLED' } }
  | { ok: false; error: AffiliateConverterErrorCode };
