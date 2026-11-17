/**
 * Bòn Bon Automation — Shared Contracts: Affiliate Core Types
 * Schema Version: 1
 */

import { AttributionStatus } from './enums.ts';
import {
  type IsoUtcTimestamp,
  type AppResult,
  ok,
  err,
  createIsoUtcTimestamp,
  isValidIsoUtcTimestamp,
} from './common.ts';

/**
 * The four distinct verified attribution evidence states (excluding UNVERIFIED).
 * Each represents a strictly verified milestone in the affiliate lifecycle.
 */
export const VerifiedAttributionStatus = {
  REDIRECT_TESTED: AttributionStatus.REDIRECT_TESTED,
  DASHBOARD_CLICK_VERIFIED: AttributionStatus.DASHBOARD_CLICK_VERIFIED,
  ORDER_VERIFIED: AttributionStatus.ORDER_VERIFIED,
  COMMISSION_APPROVED: AttributionStatus.COMMISSION_APPROVED,
} as const;
export type VerifiedAttributionStatus =
  (typeof VerifiedAttributionStatus)[keyof typeof VerifiedAttributionStatus];

/**
 * Strict progression hierarchy levels for attribution verification.
 * 0: UNVERIFIED (baseline, no evidence)
 * 1: REDIRECT_TESTED (technical redirect verified)
 * 2: DASHBOARD_CLICK_VERIFIED (click recorded in official Shopee dashboard export)
 * 3: ORDER_VERIFIED (purchase recorded in Shopee reports)
 * 4: COMMISSION_APPROVED (commission settled and approved by Shopee)
 *
 * Invariants:
 * - A lower level cannot overwrite a higher level without an explicit reset.
 * - Evidence is append-only.
 * - No fake or implied dashboard-click KPIs may be derived or assumed.
 */
export const ATTRIBUTION_LEVELS: Readonly<Record<AttributionStatus, number>> = Object.freeze({
  [AttributionStatus.UNVERIFIED]: 0,
  [AttributionStatus.REDIRECT_TESTED]: 1,
  [AttributionStatus.DASHBOARD_CLICK_VERIFIED]: 2,
  [AttributionStatus.ORDER_VERIFIED]: 3,
  [AttributionStatus.COMMISSION_APPROVED]: 4,
});

export interface AttributionStatusMeta {
  readonly status: AttributionStatus;
  readonly labelVi: string;
  readonly labelEn: string;
  readonly descriptionVi: string;
  readonly descriptionEn: string;
  readonly badgeVariant: 'outline' | 'secondary' | 'default';
  readonly requiresEvidence: boolean;
}

export const ATTRIBUTION_STATUS_METADATA: Readonly<Record<AttributionStatus, AttributionStatusMeta>> = Object.freeze({
  [AttributionStatus.UNVERIFIED]: {
    status: AttributionStatus.UNVERIFIED,
    labelVi: 'Chưa xác minh',
    labelEn: 'Unverified',
    descriptionVi: 'Liên kết chưa qua kiểm tra chuyển hướng và chưa có dữ liệu đối soát thực tế.',
    descriptionEn: 'Link has not been tested and has no verified tracking facts.',
    badgeVariant: 'outline',
    requiresEvidence: false,
  },
  [AttributionStatus.REDIRECT_TESTED]: {
    status: AttributionStatus.REDIRECT_TESTED,
    labelVi: 'Đã thử nghiệm chuyển hướng',
    labelEn: 'Redirect tested',
    descriptionVi: 'Đã kiểm tra chuyển hướng kỹ thuật thành công đến trang sản phẩm; chưa xác nhận lượt click hay hoa hồng.',
    descriptionEn: 'Technical redirect to target product verified; does not confirm user clicks or commission.',
    badgeVariant: 'secondary',
    requiresEvidence: true,
  },
  [AttributionStatus.DASHBOARD_CLICK_VERIFIED]: {
    status: AttributionStatus.DASHBOARD_CLICK_VERIFIED,
    labelVi: 'Đã xác minh click trên Shopee Dashboard',
    labelEn: 'Shopee dashboard click verified',
    descriptionVi: 'Bản ghi click thực tế từ báo cáo Shopee Affiliate Dashboard; không suy diễn thành đơn hàng.',
    descriptionEn: 'Confirmed click record from official Shopee Affiliate Dashboard export; does not imply orders.',
    badgeVariant: 'secondary',
    requiresEvidence: true,
  },
  [AttributionStatus.ORDER_VERIFIED]: {
    status: AttributionStatus.ORDER_VERIFIED,
    labelVi: 'Đã xác minh đơn hàng',
    labelEn: 'Order verified',
    descriptionVi: 'Đơn hàng phát sinh từ liên kết đã được ghi nhận trong báo cáo; chưa phê duyệt hoa hồng cuối cùng.',
    descriptionEn: 'Attributed purchase recorded in Shopee reports; commission payout pending.',
    badgeVariant: 'default',
    requiresEvidence: true,
  },
  [AttributionStatus.COMMISSION_APPROVED]: {
    status: AttributionStatus.COMMISSION_APPROVED,
    labelVi: 'Đã phê duyệt hoa hồng',
    labelEn: 'Commission approved',
    descriptionVi: 'Hoa hồng đối soát hợp lệ và đã được Shopee phê duyệt thanh toán.',
    descriptionEn: 'Commission validated and approved for payout by Shopee.',
    badgeVariant: 'default',
    requiresEvidence: true,
  },
});

/**
 * Single evidence record backing an attribution verification milestone.
 * Every verification MUST record a non-empty source and a valid ISO UTC timestamp.
 */
export interface AttributionEvidence {
  readonly status: VerifiedAttributionStatus;
  /** Concrete source of verification (e.g. "redirect_probe", "shopee_dashboard_export_20261117", "shopee_order_sync") */
  readonly source: string;
  /** ISO 8601 UTC timestamp when verification occurred */
  readonly verifiedAt: IsoUtcTimestamp;
  /** Optional verifiable details (e.g. order ID, export batch ID, HTTP status code) */
  readonly details?: string;
}

/**
 * Attribution audit record and validation state.
 * Remains strictly UNVERIFIED unless backed by concrete verification evidence.
 */
export interface AttributionRecord {
  readonly status: AttributionStatus;
  readonly evidenceTrail: readonly AttributionEvidence[];
  readonly lastVerifiedAt?: IsoUtcTimestamp;
  readonly lastSource?: string;
}

export type AttributionErrorCode =
  | 'MISSING_SOURCE'
  | 'INVALID_TIMESTAMP'
  | 'INVALID_STATUS'
  | 'REGRESSION_NOT_ALLOWED'
  | 'EVIDENCE_REQUIRED';

export interface AttributionError {
  readonly code: AttributionErrorCode;
  readonly message: string;
}

/**
 * Creates a default, unverified attribution record with an empty evidence trail.
 */
export function createUnverifiedAttribution(): AttributionRecord {
  return {
    status: AttributionStatus.UNVERIFIED,
    evidenceTrail: [],
  };
}

/**
 * Validates and records a new attribution verification milestone.
 *
 * Rules (Acceptance criteria):
 * 1. The 4 verified labels remain distinct and not conflated.
 * 2. Every verification MUST record a non-empty source and a valid ISO UTC timestamp.
 * 3. No fake dashboard-click KPI: never derives, mocks, or extrapolates click counts.
 * 4. Lower-level verification cannot overwrite higher-level verification.
 */
export function recordAttributionEvidence(
  current: AttributionRecord,
  evidenceInput: {
    status: VerifiedAttributionStatus;
    source: string;
    verifiedAt?: string;
    details?: string;
  },
): AppResult<AttributionRecord, AttributionError> {
  const { status, source, details } = evidenceInput;

  // Validate status is one of the four verified states
  if (
    status !== VerifiedAttributionStatus.REDIRECT_TESTED &&
    status !== VerifiedAttributionStatus.DASHBOARD_CLICK_VERIFIED &&
    status !== VerifiedAttributionStatus.ORDER_VERIFIED &&
    status !== VerifiedAttributionStatus.COMMISSION_APPROVED
  ) {
    return err({
      code: 'INVALID_STATUS',
      message: `Trạng thái xác minh '${String(status)}' không hợp lệ; phải là một trong 4 trạng thái có bằng chứng.`,
    });
  }

  // Validate source is non-empty string
  if (typeof source !== 'string' || source.trim().length === 0) {
    return err({
      code: 'MISSING_SOURCE',
      message: 'Mỗi lần xác minh phải ghi rõ nguồn đối soát (source) hợp lệ.',
    });
  }

  // Validate timestamp is valid ISO UTC
  const timestampStr = evidenceInput.verifiedAt ?? createIsoUtcTimestamp();
  if (!isValidIsoUtcTimestamp(timestampStr)) {
    return err({
      code: 'INVALID_TIMESTAMP',
      message: 'Thời gian xác minh (verifiedAt) phải là chuỗi ISO 8601 UTC hợp lệ.',
    });
  }
  const verifiedAt = timestampStr as IsoUtcTimestamp;

  // Prevent regressing to lower level
  const currentLevel = ATTRIBUTION_LEVELS[current.status] ?? 0;
  const targetLevel = ATTRIBUTION_LEVELS[status];
  if (targetLevel < currentLevel) {
    return err({
      code: 'REGRESSION_NOT_ALLOWED',
      message: `Không được hạ cấp trạng thái xác minh từ ${current.status} xuống ${status}.`,
    });
  }

  const cleanSource = source.trim();
  const newEvidence: AttributionEvidence = {
    status,
    source: cleanSource,
    verifiedAt,
    ...(details !== undefined && details.trim().length > 0 ? { details: details.trim() } : {}),
  };

  const updatedRecord: AttributionRecord = {
    status,
    evidenceTrail: [...current.evidenceTrail, newEvidence],
    lastVerifiedAt: verifiedAt,
    lastSource: cleanSource,
  };

  return ok(updatedRecord);
}

/**
 * Checks whether an attribution record has genuine evidence backing it.
 * Strictly returns false for UNVERIFIED or empty evidence trails.
 */
export function isAttributionVerified(record: AttributionRecord): boolean {
  return record.status !== AttributionStatus.UNVERIFIED && record.evidenceTrail.length > 0;
}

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
  attributionRecord?: AttributionRecord;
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
