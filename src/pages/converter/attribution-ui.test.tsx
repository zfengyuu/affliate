import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  type AttributionRecord,
  AttributionStatus,
  createUnverifiedAttribution,
  recordAttributionEvidence,
  VerifiedAttributionStatus,
} from "@bonbon/contracts";
import { AttributionBadge } from "./attribution-badge";
import { AttributionEvidenceCard } from "./attribution-evidence-card";
import { ConverterPage } from "./index";

afterEach(() => {
  cleanup();
});

describe("P03-T06 Attribution UI Snapshot & Status Coverage", () => {
  describe("AttributionBadge", () => {
    it.each([
      [AttributionStatus.UNVERIFIED, "Chưa xác minh"],
      [AttributionStatus.REDIRECT_TESTED, "Đã thử nghiệm chuyển hướng"],
      [AttributionStatus.DASHBOARD_CLICK_VERIFIED, "Đã xác minh click trên Shopee Dashboard"],
      [AttributionStatus.ORDER_VERIFIED, "Đã xác minh đơn hàng"],
      [AttributionStatus.COMMISSION_APPROVED, "Đã phê duyệt hoa hồng"],
    ])("renders distinct label for %s: %s", (status, expectedLabel) => {
      render(<AttributionBadge status={status} />);
      const badge = screen.getByTestId("attribution-badge");
      expect(badge.textContent).toContain(expectedLabel);
      expect(badge.getAttribute("data-status")).toBe(status);
    });

    it("renders description when showDescription is enabled", () => {
      render(
        <AttributionBadge
          showDescription
          status={AttributionStatus.REDIRECT_TESTED}
        />,
      );
      const desc = screen.getByTestId("attribution-badge-description");
      expect(desc.textContent).toContain("Đã kiểm tra chuyển hướng kỹ thuật thành công");
    });
  });

  describe("AttributionEvidenceCard", () => {
    it("renders UNVERIFIED state without fake KPI or implied metrics", () => {
      const record = createUnverifiedAttribution();
      render(<AttributionEvidenceCard record={record} />);

      // Header badge must show unverified
      const badge = screen.getByTestId("header-attribution-badge");
      expect(badge.textContent).toContain("Chưa xác minh");

      // Audit summary
      expect(screen.getByTestId("last-source").textContent).toContain(
        "Chưa có nguồn xác minh",
      );
      expect(screen.getByTestId("last-verified-at").textContent).toContain(
        "Chưa ghi nhận thời gian",
      );

      // Warning alert about no fake metrics
      const warning = screen.getByTestId("unverified-warning");
      expect(warning.textContent).toContain("Chưa có bản ghi xác minh thực tế");
      expect(warning.textContent).toContain("không suy diễn lượt click");

      // Empty trail
      expect(screen.getByTestId("empty-evidence-trail")).toBeTruthy();

      // Assert NO fake dashboard click KPI is rendered
      expect(screen.queryByTestId("kpi-click-metric")).toBeNull();
      expect(screen.queryByTestId("click-counter")).toBeNull();
      expect(screen.queryByText(/\d+\s*(clicks?|lượt click)/i)).toBeNull();
    });

    it("renders REDIRECT_TESTED with source and timestamp", () => {
      const initial = createUnverifiedAttribution();
      const res = recordAttributionEvidence(initial, {
        status: VerifiedAttributionStatus.REDIRECT_TESTED,
        source: "probe://curl-headless",
        verifiedAt: "2026-11-17T07:10:00Z",
        details: "HTTP 302 -> Shopee item 123",
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      render(<AttributionEvidenceCard record={res.data} />);

      expect(screen.getByTestId("header-attribution-badge").textContent).toContain(
        "Đã thử nghiệm chuyển hướng",
      );
      expect(screen.getByTestId("last-source").textContent).toContain(
        "probe://curl-headless",
      );
      expect(screen.getByTestId("last-verified-at").textContent).toContain(
        "2026-11-17T07:10:00Z",
      );
      expect(screen.getByTestId("redirect-tested-notice")).toBeTruthy();

      // Trail table row
      const row = screen.getByTestId("evidence-row-0");
      expect(row).toBeTruthy();
      expect(row.textContent).toContain("probe://curl-headless");
      expect(row.textContent).toContain("HTTP 302 -> Shopee item 123");
    });

    it("renders DASHBOARD_CLICK_VERIFIED with real evidence and NO fake click counter", () => {
      const initial = createUnverifiedAttribution();
      const res = recordAttributionEvidence(initial, {
        status: VerifiedAttributionStatus.DASHBOARD_CLICK_VERIFIED,
        source: "shopee_dashboard://export_20261117.csv",
        verifiedAt: "2026-11-17T07:12:00Z",
        details: "Matched sub_id sub_aff_99",
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;

      render(<AttributionEvidenceCard record={res.data} />);

      expect(screen.getByTestId("header-attribution-badge").textContent).toContain(
        "Đã xác minh click trên Shopee Dashboard",
      );
      expect(screen.getByTestId("last-source").textContent).toContain(
        "shopee_dashboard://export_20261117.csv",
      );
      expect(screen.getByTestId("last-verified-at").textContent).toContain(
        "2026-11-17T07:12:00Z",
      );

      // Must explicitly note that no fake KPI metric is created
      const notice = screen.getByTestId("dashboard-click-notice");
      expect(notice.textContent).toContain("Bằng chứng click từ Shopee Dashboard");
      expect(notice.textContent).toContain(
        "Không tạo hoặc hiển thị số đo KPI click giả lập",
      );

      // Verify no fake numbers
      expect(screen.queryByText(/fake/i)).toBeNull();
      expect(screen.queryByText(/100 clicks/i)).toBeNull();
    });

    it("renders ORDER_VERIFIED and COMMISSION_APPROVED with distinct audit rows", () => {
      let rec: AttributionRecord = createUnverifiedAttribution();

      const r1 = recordAttributionEvidence(rec, {
        status: VerifiedAttributionStatus.ORDER_VERIFIED,
        source: "shopee_orders://api_sync",
        verifiedAt: "2026-11-17T07:20:00Z",
        details: "Order #VN12345678",
      });
      expect(r1.ok).toBe(true);
      if (!r1.ok) return;
      rec = r1.data;

      const r2 = recordAttributionEvidence(rec, {
        status: VerifiedAttributionStatus.COMMISSION_APPROVED,
        source: "shopee_billing://statement_payout",
        verifiedAt: "2026-11-17T07:25:00Z",
        details: "Settlement cleared",
      });
      expect(r2.ok).toBe(true);
      if (!r2.ok) return;
      rec = r2.data;

      render(<AttributionEvidenceCard record={rec} />);

      expect(screen.getByTestId("header-attribution-badge").textContent).toContain(
        "Đã phê duyệt hoa hồng",
      );
      expect(screen.getByTestId("last-source").textContent).toContain(
        "shopee_billing://statement_payout",
      );

      // Verify both steps in evidence trail
      const row0 = screen.getByTestId("evidence-row-0");
      expect(row0.textContent).toContain("Đã xác minh đơn hàng");
      expect(row0.textContent).toContain("Order #VN12345678");

      const row1 = screen.getByTestId("evidence-row-1");
      expect(row1.textContent).toContain("Đã phê duyệt hoa hồng");
      expect(row1.textContent).toContain("Settlement cleared");
    });
  });

  describe("ConverterPage UI component and Invariant Guarantees", () => {
    it("renders all 4 distinct verified states in the overview with standard reference disclaimer", () => {
      render(<ConverterPage />);

      // Disclaimer badge confirming reference status, not account data
      const refBadge = screen.getByTestId("reference-data-badge");
      expect(refBadge.textContent).toContain(
        "Tài liệu tham chiếu · Không phải dữ liệu tài khoản",
      );

      expect(
        screen.getByTestId("overview-REDIRECT_TESTED").textContent,
      ).toContain("Đã thử nghiệm chuyển hướng");
      expect(
        screen.getByTestId("overview-DASHBOARD_CLICK_VERIFIED").textContent,
      ).toContain("Đã xác minh click trên Shopee Dashboard");
      expect(
        screen.getByTestId("overview-ORDER_VERIFIED").textContent,
      ).toContain("Đã xác minh đơn hàng");
      expect(
        screen.getByTestId("overview-COMMISSION_APPROVED").textContent,
      ).toContain("Đã phê duyệt hoa hồng");
    });

    it("defaults to UNVERIFIED state with zero audit entries on live page load", () => {
      render(<ConverterPage />);

      // Starts unverified
      expect(screen.getByTestId("unverified-warning")).toBeTruthy();
      expect(screen.getByTestId("empty-evidence-trail")).toBeTruthy();
      expect(screen.getByTestId("last-source").textContent).toContain(
        "Chưa có nguồn xác minh",
      );
    });

    it("REGRESSION TEST: UI has no fake transition/demo buttons to fabricate verified states", () => {
      render(<ConverterPage />);

      // Ensure NO demo or fake transition buttons exist on the user-facing UI
      expect(screen.queryByTestId("transition-control-panel")).toBeNull();
      expect(screen.queryByTestId("step-redirect-tested")).toBeNull();
      expect(screen.queryByTestId("step-dashboard-click")).toBeNull();
      expect(screen.queryByTestId("step-order-verified")).toBeNull();
      expect(screen.queryByTestId("step-commission-approved")).toBeNull();
      expect(screen.queryByTestId("reset-button")).toBeNull();
    });

    it("renders verified status when genuinely provided via record prop from external provenance", () => {
      const initial = createUnverifiedAttribution();
      const verified = recordAttributionEvidence(initial, {
        status: VerifiedAttributionStatus.ORDER_VERIFIED,
        source: "backend://official_sync",
        verifiedAt: "2026-11-17T07:30:00Z",
        details: "Verified via authenticated sync",
      });
      expect(verified.ok).toBe(true);
      if (!verified.ok) return;

      render(<ConverterPage record={verified.data} />);

      expect(screen.getByTestId("header-attribution-badge").textContent).toContain(
        "Đã xác minh đơn hàng",
      );
      expect(screen.getByTestId("last-source").textContent).toContain(
        "backend://official_sync",
      );
      expect(screen.getByTestId("evidence-row-0")).toBeTruthy();
    });

    it("UI FAIL-CLOSED: falls back to UNVERIFIED when malformed or inconsistent record is supplied", () => {
      // 1. Linus case: malformed evidence item
      const malformedData = {
        status: AttributionStatus.COMMISSION_APPROVED,
        evidenceTrail: [{}],
      } as unknown as AttributionRecord;

      render(<ConverterPage record={malformedData} />);

      expect(screen.getByTestId("header-attribution-badge").textContent).toContain(
        "Chưa xác minh",
      );
      expect(screen.getByTestId("unverified-warning")).toBeTruthy();
      expect(screen.getByTestId("empty-evidence-trail")).toBeTruthy();
    });

    it("UI FAIL-CLOSED: falls back to UNVERIFIED when UNVERIFIED record has corrupted evidenceTrail", () => {
      const corruptedUnverified = {
        status: AttributionStatus.UNVERIFIED,
        evidenceTrail: [
          {
            status: VerifiedAttributionStatus.REDIRECT_TESTED,
            source: "probe://test",
            verifiedAt: "2026-11-17T07:00:00Z",
          },
        ],
      } as unknown as AttributionRecord;

      render(<ConverterPage record={corruptedUnverified} />);

      expect(screen.getByTestId("header-attribution-badge").textContent).toContain(
        "Chưa xác minh",
      );
      expect(screen.getByTestId("unverified-warning")).toBeTruthy();
      expect(screen.getByTestId("empty-evidence-trail")).toBeTruthy();
    });
  });
});
