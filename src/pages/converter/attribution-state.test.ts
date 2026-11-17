import { describe, expect, it } from "vitest";
import {
  type AttributionStatus,
  type VerifiedAttributionStatus,
  ATTRIBUTION_LEVELS,
  ATTRIBUTION_STATUS_METADATA,
  AttributionStatus as StatusEnum,
  createUnverifiedAttribution,
  isAttributionVerified,
  isValidAttributionEvidence,
  isValidAttributionRecord,
  isValidIsoUtcTimestamp,
  recordAttributionEvidence,
  VerifiedAttributionStatus as VerifiedEnum,
} from "@bonbon/contracts";

describe("P03-T06 Attribution Validation States — Unit State Transitions", () => {
  describe("Acceptance Criterion 1: Four distinct labels without conflation", () => {
    it("defines 4 distinct verified states and 1 unverified state", () => {
      const allStatuses: AttributionStatus[] = [
        StatusEnum.UNVERIFIED,
        StatusEnum.REDIRECT_TESTED,
        StatusEnum.DASHBOARD_CLICK_VERIFIED,
        StatusEnum.ORDER_VERIFIED,
        StatusEnum.COMMISSION_APPROVED,
      ];

      // Ensure all 5 values are unique
      const uniqueValues = new Set(allStatuses);
      expect(uniqueValues.size).toBe(5);

      // 4 verified states
      const verifiedList: VerifiedAttributionStatus[] = [
        VerifiedEnum.REDIRECT_TESTED,
        VerifiedEnum.DASHBOARD_CLICK_VERIFIED,
        VerifiedEnum.ORDER_VERIFIED,
        VerifiedEnum.COMMISSION_APPROVED,
      ];
      expect(verifiedList).toHaveLength(4);
      expect(new Set(verifiedList).size).toBe(4);
    });

    it("has unique Vietnamese and English labels and descriptions for all 4 verified states + unverified", () => {
      const statuses: AttributionStatus[] = [
        StatusEnum.UNVERIFIED,
        StatusEnum.REDIRECT_TESTED,
        StatusEnum.DASHBOARD_CLICK_VERIFIED,
        StatusEnum.ORDER_VERIFIED,
        StatusEnum.COMMISSION_APPROVED,
      ];

      const labelsVi = statuses.map((s) => ATTRIBUTION_STATUS_METADATA[s].labelVi);
      const labelsEn = statuses.map((s) => ATTRIBUTION_STATUS_METADATA[s].labelEn);
      const descVi = statuses.map((s) => ATTRIBUTION_STATUS_METADATA[s].descriptionVi);

      expect(new Set(labelsVi).size).toBe(5);
      expect(new Set(labelsEn).size).toBe(5);
      expect(new Set(descVi).size).toBe(5);

      // Verify specific expected Vietnamese labels
      expect(ATTRIBUTION_STATUS_METADATA[StatusEnum.UNVERIFIED].labelVi).toBe("Chưa xác minh");
      expect(ATTRIBUTION_STATUS_METADATA[StatusEnum.REDIRECT_TESTED].labelVi).toBe("Đã thử nghiệm chuyển hướng");
      expect(ATTRIBUTION_STATUS_METADATA[StatusEnum.DASHBOARD_CLICK_VERIFIED].labelVi).toBe("Đã xác minh click trên Shopee Dashboard");
      expect(ATTRIBUTION_STATUS_METADATA[StatusEnum.ORDER_VERIFIED].labelVi).toBe("Đã xác minh đơn hàng");
      expect(ATTRIBUTION_STATUS_METADATA[StatusEnum.COMMISSION_APPROVED].labelVi).toBe("Đã phê duyệt hoa hồng");
    });

    it("requires evidence strictly for the 4 verified states, but not for UNVERIFIED", () => {
      expect(ATTRIBUTION_STATUS_METADATA[StatusEnum.UNVERIFIED].requiresEvidence).toBe(false);
      expect(ATTRIBUTION_STATUS_METADATA[StatusEnum.REDIRECT_TESTED].requiresEvidence).toBe(true);
      expect(ATTRIBUTION_STATUS_METADATA[StatusEnum.DASHBOARD_CLICK_VERIFIED].requiresEvidence).toBe(true);
      expect(ATTRIBUTION_STATUS_METADATA[StatusEnum.ORDER_VERIFIED].requiresEvidence).toBe(true);
      expect(ATTRIBUTION_STATUS_METADATA[StatusEnum.COMMISSION_APPROVED].requiresEvidence).toBe(true);
    });

    it("enforces strict hierarchy levels from 0 (UNVERIFIED) to 4 (COMMISSION_APPROVED)", () => {
      expect(ATTRIBUTION_LEVELS[StatusEnum.UNVERIFIED]).toBe(0);
      expect(ATTRIBUTION_LEVELS[StatusEnum.REDIRECT_TESTED]).toBe(1);
      expect(ATTRIBUTION_LEVELS[StatusEnum.DASHBOARD_CLICK_VERIFIED]).toBe(2);
      expect(ATTRIBUTION_LEVELS[StatusEnum.ORDER_VERIFIED]).toBe(3);
      expect(ATTRIBUTION_LEVELS[StatusEnum.COMMISSION_APPROVED]).toBe(4);
    });
  });

  describe("Acceptance Criterion 2: Audit source and time for every verification", () => {
    it("starts in UNVERIFIED state with empty evidence trail and no timestamp/source", () => {
      const initial = createUnverifiedAttribution();
      expect(initial.status).toBe(StatusEnum.UNVERIFIED);
      expect(initial.evidenceTrail).toHaveLength(0);
      expect(initial.lastVerifiedAt).toBeUndefined();
      expect(initial.lastSource).toBeUndefined();
      expect(isAttributionVerified(initial)).toBe(false);
    });

    it("records both source and valid ISO UTC timestamp on transition", () => {
      const initial = createUnverifiedAttribution();
      const timestamp = "2026-11-17T07:15:00.000Z";

      const step1 = recordAttributionEvidence(initial, {
        status: VerifiedEnum.REDIRECT_TESTED,
        source: "probe://http-client",
        verifiedAt: timestamp,
        details: "HTTP 302 -> Shopee product",
      });

      expect(step1.ok).toBe(true);
      if (!step1.ok) return;

      expect(step1.data.status).toBe(StatusEnum.REDIRECT_TESTED);
      expect(step1.data.lastSource).toBe("probe://http-client");
      expect(step1.data.lastVerifiedAt).toBe(timestamp);
      expect(step1.data.evidenceTrail).toHaveLength(1);
      expect(step1.data.evidenceTrail[0]).toEqual({
        status: VerifiedEnum.REDIRECT_TESTED,
        source: "probe://http-client",
        verifiedAt: timestamp,
        details: "HTTP 302 -> Shopee product",
      });
      expect(isAttributionVerified(step1.data)).toBe(true);
    });

    it("generates a valid ISO UTC timestamp automatically if verifiedAt is omitted", () => {
      const initial = createUnverifiedAttribution();
      const result = recordAttributionEvidence(initial, {
        status: VerifiedEnum.REDIRECT_TESTED,
        source: "probe://default-timer",
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.data.lastVerifiedAt).toBeDefined();
      expect(isValidIsoUtcTimestamp(result.data.lastVerifiedAt!)).toBe(true);
      expect(result.data.evidenceTrail[0].verifiedAt).toBe(result.data.lastVerifiedAt);
    });

    it("rejects verification when source is missing or empty whitespace", () => {
      const initial = createUnverifiedAttribution();

      const missingSource = recordAttributionEvidence(initial, {
        status: VerifiedEnum.REDIRECT_TESTED,
        source: "",
      });
      expect(missingSource.ok).toBe(false);
      if (!missingSource.ok) {
        expect(missingSource.error.code).toBe("MISSING_SOURCE");
      }

      const whitespaceSource = recordAttributionEvidence(initial, {
        status: VerifiedEnum.REDIRECT_TESTED,
        source: "   ",
      });
      expect(whitespaceSource.ok).toBe(false);
      if (!whitespaceSource.ok) {
        expect(whitespaceSource.error.code).toBe("MISSING_SOURCE");
      }
    });

    it("rejects verification when verifiedAt is not a valid ISO UTC timestamp", () => {
      const initial = createUnverifiedAttribution();

      const invalidDate = recordAttributionEvidence(initial, {
        status: VerifiedEnum.REDIRECT_TESTED,
        source: "probe://test",
        verifiedAt: "not-a-date",
      });
      expect(invalidDate.ok).toBe(false);
      if (!invalidDate.ok) {
        expect(invalidDate.error.code).toBe("INVALID_TIMESTAMP");
      }

      // Non-UTC (missing Z or timezone)
      const localDate = recordAttributionEvidence(initial, {
        status: VerifiedEnum.REDIRECT_TESTED,
        source: "probe://test",
        verifiedAt: "2026-11-17 07:00:00",
      });
      expect(localDate.ok).toBe(false);
      if (!localDate.ok) {
        expect(localDate.error.code).toBe("INVALID_TIMESTAMP");
      }
    });

    it("preserves an immutable, chronological append-only audit trail across multiple transitions", () => {
      const initial = createUnverifiedAttribution();

      const r1 = recordAttributionEvidence(initial, {
        status: VerifiedEnum.REDIRECT_TESTED,
        source: "probe://step-1",
        verifiedAt: "2026-11-17T07:01:00Z",
      });
      expect(r1.ok).toBe(true);
      if (!r1.ok) return;

      const r2 = recordAttributionEvidence(r1.data, {
        status: VerifiedEnum.DASHBOARD_CLICK_VERIFIED,
        source: "dashboard://step-2",
        verifiedAt: "2026-11-17T07:02:00Z",
      });
      expect(r2.ok).toBe(true);
      if (!r2.ok) return;

      const r3 = recordAttributionEvidence(r2.data, {
        status: VerifiedEnum.ORDER_VERIFIED,
        source: "order://step-3",
        verifiedAt: "2026-11-17T07:03:00Z",
        details: "Order #987654",
      });
      expect(r3.ok).toBe(true);
      if (!r3.ok) return;

      const r4 = recordAttributionEvidence(r3.data, {
        status: VerifiedEnum.COMMISSION_APPROVED,
        source: "finance://step-4",
        verifiedAt: "2026-11-17T07:04:00Z",
        details: "Settlement period 2026-11",
      });
      expect(r4.ok).toBe(true);
      if (!r4.ok) return;

      expect(r4.data.status).toBe(StatusEnum.COMMISSION_APPROVED);
      expect(r4.data.evidenceTrail).toHaveLength(4);
      expect(r4.data.evidenceTrail.map((e) => e.status)).toEqual([
        StatusEnum.REDIRECT_TESTED,
        StatusEnum.DASHBOARD_CLICK_VERIFIED,
        StatusEnum.ORDER_VERIFIED,
        StatusEnum.COMMISSION_APPROVED,
      ]);
      expect(r4.data.evidenceTrail.map((e) => e.source)).toEqual([
        "probe://step-1",
        "dashboard://step-2",
        "order://step-3",
        "finance://step-4",
      ]);
      expect(r4.data.lastSource).toBe("finance://step-4");
      expect(r4.data.lastVerifiedAt).toBe("2026-11-17T07:04:00Z");
    });
  });

  describe("State progression and regression prevention", () => {
    it("allows progressive transitions up the hierarchy", () => {
      let state = createUnverifiedAttribution();

      const statuses: VerifiedAttributionStatus[] = [
        VerifiedEnum.REDIRECT_TESTED,
        VerifiedEnum.DASHBOARD_CLICK_VERIFIED,
        VerifiedEnum.ORDER_VERIFIED,
        VerifiedEnum.COMMISSION_APPROVED,
      ];

      for (const target of statuses) {
        const res = recordAttributionEvidence(state, {
          status: target,
          source: `source://${target.toLowerCase()}`,
        });
        expect(res.ok).toBe(true);
        if (res.ok) state = res.data;
      }

      expect(state.status).toBe(StatusEnum.COMMISSION_APPROVED);
    });

    it("rejects regressing to a lower status level", () => {
      const initial = createUnverifiedAttribution();
      const verified = recordAttributionEvidence(initial, {
        status: VerifiedEnum.ORDER_VERIFIED,
        source: "order://sync",
      });
      expect(verified.ok).toBe(true);
      if (!verified.ok) return;

      // Attempt to regress from ORDER_VERIFIED (level 3) to REDIRECT_TESTED (level 1)
      const regress1 = recordAttributionEvidence(verified.data, {
        status: VerifiedEnum.REDIRECT_TESTED,
        source: "probe://retry",
      });
      expect(regress1.ok).toBe(false);
      if (!regress1.ok) {
        expect(regress1.error.code).toBe("REGRESSION_NOT_ALLOWED");
      }

      // Attempt to regress from ORDER_VERIFIED (level 3) to DASHBOARD_CLICK_VERIFIED (level 2)
      const regress2 = recordAttributionEvidence(verified.data, {
        status: VerifiedEnum.DASHBOARD_CLICK_VERIFIED,
        source: "dashboard://late-click",
      });
      expect(regress2.ok).toBe(false);
      if (!regress2.ok) {
        expect(regress2.error.code).toBe("REGRESSION_NOT_ALLOWED");
      }
    });

    it("rejects unknown or invalid status strings", () => {
      const initial = createUnverifiedAttribution();
      const invalid = recordAttributionEvidence(initial, {
        status: "FAKE_STATUS" as unknown as VerifiedAttributionStatus,
        source: "some_source",
      });
      expect(invalid.ok).toBe(false);
      if (!invalid.ok) {
        expect(invalid.error.code).toBe("INVALID_STATUS");
      }
    });
  });

  describe("Runtime validation & hardened evidence verification (Linus Review finding)", () => {
    it("Linus Reproduction: rejects malformed runtime data {status:'COMMISSION_APPROVED', evidenceTrail:[{}]}", () => {
      const malformedData = {
        status: "COMMISSION_APPROVED",
        evidenceTrail: [{}],
      };

      // Must return false, not true
      expect(isAttributionVerified(malformedData)).toBe(false);
      expect(isValidAttributionRecord(malformedData)).toBe(false);
    });

    it("rejects verified status with empty evidenceTrail", () => {
      const emptyTrail = {
        status: "COMMISSION_APPROVED",
        evidenceTrail: [],
      };
      expect(isAttributionVerified(emptyTrail)).toBe(false);
      expect(isValidAttributionRecord(emptyTrail)).toBe(false);
    });

    it("rejects verified status when evidence trail level does not support current status", () => {
      const mismatchedLevel = {
        status: "COMMISSION_APPROVED", // Level 4
        evidenceTrail: [
          {
            status: "REDIRECT_TESTED", // Level 1 only
            source: "probe://test",
            verifiedAt: "2026-11-17T07:00:00Z",
          },
        ],
        lastSource: "probe://test",
        lastVerifiedAt: "2026-11-17T07:00:00Z",
      };
      expect(isAttributionVerified(mismatchedLevel)).toBe(false);
      expect(isValidAttributionRecord(mismatchedLevel)).toBe(false);
    });

    it("Ada Regression: rejects UNVERIFIED record carrying evidence in evidenceTrail", () => {
      const unverifiedWithEvidence = {
        status: "UNVERIFIED",
        evidenceTrail: [
          {
            status: "REDIRECT_TESTED",
            source: "probe://test",
            verifiedAt: "2026-11-17T07:00:00Z",
          },
        ],
      };
      expect(isValidAttributionRecord(unverifiedWithEvidence)).toBe(false);
      expect(isAttributionVerified(unverifiedWithEvidence)).toBe(false);
    });

    it("Ada Regression: rejects UNVERIFIED record with lastSource or lastVerifiedAt defined", () => {
      const unverifiedWithSource = {
        status: "UNVERIFIED",
        evidenceTrail: [],
        lastSource: "probe://ghost",
      };
      expect(isValidAttributionRecord(unverifiedWithSource)).toBe(false);

      const unverifiedWithTime = {
        status: "UNVERIFIED",
        evidenceTrail: [],
        lastVerifiedAt: "2026-11-17T07:00:00Z",
      };
      expect(isValidAttributionRecord(unverifiedWithTime)).toBe(false);
    });

    it("Ada Regression: rejects verified record when lastSource disagrees with final evidence entry", () => {
      const mismatchedSource = {
        status: "REDIRECT_TESTED",
        evidenceTrail: [
          {
            status: "REDIRECT_TESTED",
            source: "probe://actual-source",
            verifiedAt: "2026-11-17T07:00:00Z",
          },
        ],
        lastSource: "probe://tampered-source",
        lastVerifiedAt: "2026-11-17T07:00:00Z",
      };
      expect(isValidAttributionRecord(mismatchedSource)).toBe(false);
      expect(isAttributionVerified(mismatchedSource)).toBe(false);
    });

    it("Ada Regression: rejects verified record when lastVerifiedAt disagrees with final evidence entry", () => {
      const mismatchedTime = {
        status: "REDIRECT_TESTED",
        evidenceTrail: [
          {
            status: "REDIRECT_TESTED",
            source: "probe://test",
            verifiedAt: "2026-11-17T07:00:00Z",
          },
        ],
        lastSource: "probe://test",
        lastVerifiedAt: "2026-11-17T07:05:00Z", // differs from entry
      };
      expect(isValidAttributionRecord(mismatchedTime)).toBe(false);
      expect(isAttributionVerified(mismatchedTime)).toBe(false);
    });

    it("Ada Regression: rejects verified record when current status disagrees with final evidence entry", () => {
      const mismatchedStatus = {
        status: "COMMISSION_APPROVED",
        evidenceTrail: [
          {
            status: "ORDER_VERIFIED",
            source: "order://sync",
            verifiedAt: "2026-11-17T07:00:00Z",
          },
        ],
        lastSource: "order://sync",
        lastVerifiedAt: "2026-11-17T07:00:00Z",
      };
      expect(isValidAttributionRecord(mismatchedStatus)).toBe(false);
      expect(isAttributionVerified(mismatchedStatus)).toBe(false);
    });

    it("Ada Regression: rejects verified record when evidence entries violate append-order progression", () => {
      const regressingTrail = {
        status: "REDIRECT_TESTED",
        evidenceTrail: [
          {
            status: "ORDER_VERIFIED", // Level 3
            source: "order://sync",
            verifiedAt: "2026-11-17T07:00:00Z",
          },
          {
            status: "REDIRECT_TESTED", // Regressed to Level 1
            source: "probe://late",
            verifiedAt: "2026-11-17T07:05:00Z",
          },
        ],
        lastSource: "probe://late",
        lastVerifiedAt: "2026-11-17T07:05:00Z",
      };
      expect(isValidAttributionRecord(regressingTrail)).toBe(false);
      expect(isAttributionVerified(regressingTrail)).toBe(false);
    });

    it("validates well-formed serialized and deserialized records accurately", () => {
      const initial = createUnverifiedAttribution();
      expect(isValidAttributionRecord(initial)).toBe(true);
      expect(isAttributionVerified(initial)).toBe(false);

      const verified = recordAttributionEvidence(initial, {
        status: VerifiedEnum.REDIRECT_TESTED,
        source: "probe://test",
        verifiedAt: "2026-11-17T07:00:00Z",
      });
      expect(verified.ok).toBe(true);
      if (!verified.ok) return;

      // Round-trip through JSON serialization
      const json = JSON.stringify(verified.data);
      const parsed = JSON.parse(json);

      expect(isValidAttributionRecord(parsed)).toBe(true);
      expect(isAttributionVerified(parsed)).toBe(true);
    });

    it("validates individual AttributionEvidence objects strictly", () => {
      expect(isValidAttributionEvidence(null)).toBe(false);
      expect(isValidAttributionEvidence({})).toBe(false);
      expect(
        isValidAttributionEvidence({
          status: "REDIRECT_TESTED",
          source: "",
          verifiedAt: "2026-11-17T07:00:00Z",
        }),
      ).toBe(false);
      expect(
        isValidAttributionEvidence({
          status: "REDIRECT_TESTED",
          source: "probe",
          verifiedAt: "invalid-date",
        }),
      ).toBe(false);
      expect(
        isValidAttributionEvidence({
          status: "REDIRECT_TESTED",
          source: "probe",
          verifiedAt: "2026-11-17T07:00:00Z",
        }),
      ).toBe(true);
    });
  });

  describe("Acceptance Criterion 3: No fake dashboard click KPI", () => {
    it("does not include click counter, CTR, or conversion rates in AttributionRecord", () => {
      const initial = createUnverifiedAttribution();
      const keys = Object.keys(initial);

      // AttributionRecord must only contain verification structure, NO numeric KPIs
      expect(keys).not.toContain("clicks");
      expect(keys).not.toContain("clickCount");
      expect(keys).not.toContain("kpi");
      expect(keys).not.toContain("ctr");
      expect(keys).not.toContain("conversions");
      expect(keys).not.toContain("earnings");
    });

    it("does not store numeric click counters in AttributionEvidence", () => {
      const initial = createUnverifiedAttribution();
      const res = recordAttributionEvidence(initial, {
        status: VerifiedEnum.DASHBOARD_CLICK_VERIFIED,
        source: "shopee_dashboard://report.csv",
        details: "Export row matched sub_id",
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      const ev = res.data.evidenceTrail[0];
      const evKeys = Object.keys(ev);
      expect(evKeys).not.toContain("clicks");
      expect(evKeys).not.toContain("clickCount");
      expect(evKeys).not.toContain("kpi");
      expect(evKeys).not.toContain("rate");
    });
  });
});
