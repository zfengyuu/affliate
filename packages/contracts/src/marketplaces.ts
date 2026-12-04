/**
 * Marketplace capabilities available to the application. These describe
 * implemented support. Account configuration and authorization remain separate.
 */
export const MARKETPLACE_SUPPORT_LABELS = {
  SUPPORTED: { label_vi: "Được hỗ trợ", label_en: "Supported" },
  PLANNED: { label_vi: "Dự kiến", label_en: "Planned" },
} as const;

export type MarketplaceCapability = { readonly display_name: string } & (
  | {
      readonly status: "SUPPORTED";
      readonly enabled: true;
      readonly draft_affiliate_links: boolean;
      readonly read_commissions: boolean;
    }
  | {
      readonly status: "PLANNED";
      readonly enabled: false;
      readonly draft_affiliate_links: false;
      readonly read_commissions: false;
    }
);

const planned = {
  status: "PLANNED",
  enabled: false,
  draft_affiliate_links: false,
  read_commissions: false,
} as const;

export const MARKETPLACE_CAPABILITIES = Object.freeze({
  SHOPEE: Object.freeze({
    display_name: "Shopee",
    status: "SUPPORTED",
    enabled: true,
    // The local draft converter produces links with UNVERIFIED attribution.
    draft_affiliate_links: true,
    read_commissions: false,
  }),
  TIKTOK_SHOP: Object.freeze({ display_name: "TikTok Shop", ...planned }),
  LAZADA: Object.freeze({ display_name: "Lazada", ...planned }),
  BHX: Object.freeze({ display_name: "Bách Hóa Xanh", ...planned }),
} satisfies Record<string, MarketplaceCapability>);

export type MarketplaceId = keyof typeof MARKETPLACE_CAPABILITIES;

export function getMarketplaceCapability(
  marketplace: string,
): MarketplaceCapability | undefined {
  if (Object.hasOwn(MARKETPLACE_CAPABILITIES, marketplace)) {
    return MARKETPLACE_CAPABILITIES[marketplace as MarketplaceId];
  }
  return undefined;
}
