import { AttributionStatus } from "@bonbon/contracts";

export interface ConvertedRow {
  readonly id: string;
  readonly rawInput: string;
  readonly isValid: boolean;
  readonly error?: string;
  readonly shopId?: string;
  readonly itemId?: string;
  readonly canonicalUrl?: string;
  readonly affiliateUrl?: string;
  readonly affiliateId?: string;
  readonly subId?: string;
  readonly selectedModelId?: string | null;
  readonly variantWarning?: string;
  readonly redirects?: string[];
  readonly attribution: AttributionStatus;
}

export interface ConvertOptions {
  readonly affiliateId: string;
  readonly subId: string;
}

export interface BatchConvertSummary {
  readonly total: number;
  readonly valid: number;
  readonly invalid: number;
  readonly warnings: number;
}
