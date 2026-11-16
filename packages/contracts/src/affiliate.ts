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
