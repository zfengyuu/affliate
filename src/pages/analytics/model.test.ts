import { describe, expect, it, vi } from "vitest";

import { tauriClient } from "@/lib/tauri-client";

import {
  defaultRange,
  exportAnalytics,
  formatShopeeCommission,
  isShopeeApiRange,
  loadLocalMetrics,
  parseShopeeCsv,
  SHOPEE_CSV_HEADER,
  summarizeShopee,
} from "./model";

const range = { from: "2026-12-02", to: "2026-12-02" };
const sourceRow = "2026-12-02,example-1,36,2,32";
const olderRow = "2026-12-01,never-export-this,100,2,32";

describe("Shopee CSV", () => {
  it.each([
    ["wrong header", "Date,clicks\n2026-12-02,10"],
    ["missing rows", SHOPEE_CSV_HEADER],
    [
      "unfinished quoting",
      `${SHOPEE_CSV_HEADER}\n"2026-12-02,example-1,36,2,32`,
    ],
    [
      "trailing data after quotes",
      `${SHOPEE_CSV_HEADER}\n2026-12-02,"abc"x,1,0,0`,
    ],
    ["impossible date", `${SHOPEE_CSV_HEADER}\n2026-02-29,example-1,36,2,32`],
    ["negative clicks", `${SHOPEE_CSV_HEADER}\n2026-12-02,example-1,-1,2,32`],
    ["partial row", `${SHOPEE_CSV_HEADER}\n2026-12-02,example-1,36,2`],
    ["duplicate", [SHOPEE_CSV_HEADER, sourceRow, sourceRow].join("\n")],
    [
      "outside exact integer range",
      `${SHOPEE_CSV_HEADER}\n2026-12-02,example-1,9007199254740992,2,32`,
    ],
    [
      "unsafe sum",
      [SHOPEE_CSV_HEADER, "2026-12-02,x,9007199254740991,0,0", sourceRow].join(
        "\n",
      ),
    ],
  ])("rejects %s", (_label, input) => {
    expect(() => parseShopeeCsv(input)).toThrow();
  });

  it("accepts BOM, CRLF, quoted fields and signed VND adjustments", () => {
    expect(
      parseShopeeCsv(
        `\uFEFF${SHOPEE_CSV_HEADER}\r\n"2026-12-02",example-1,"36",2,-32\r\n`,
      ),
    ).toEqual([
      {
        date: "2026-12-02",
        subId: "example-1",
        clicks: 36,
        orders: 2,
        commission: -32,
      },
    ]);
  });

  it("exports the same bytes for the same report range and preserves distinct provenance", () => {
    const thirdRow = "2026-12-02,-example-2,0,0,-2";
    const toReport = (lines: string[]) => ({
      filename: "=unsafe.csv",
      importedAt: "2026-12-05T00:00:00.000Z",
      rows: parseShopeeCsv([SHOPEE_CSV_HEADER, ...lines].join("\n")),
    });
    const local = { approved: 7, sent: 2, simulated: 0, failed: 0, unknown: 1 };
    const report = toReport([sourceRow, olderRow, thirdRow]);
    expect(summarizeShopee(report.rows.slice(1))).toEqual({
      clicks: 36,
      orders: 2,
      commission: 30,
    });

    const csv = exportAnalytics(range, local, report);
    expect(csv).toEqual(
      exportAnalytics(range, local, toReport([thirdRow, sourceRow, olderRow])),
    );
    expect(csv).toContain(
      '"LOCAL_ACTIVITY","2026-12-02","2026-12-02","Asia/Ho_Chi_Minh"',
    );
    expect(csv).toContain(
      '"IMPORTED_SHOPEE_CSV","2026-12-02","2026-12-02","Asia/Ho_Chi_Minh"',
    );
    expect(csv).toContain('"\'=unsafe.csv"');
    expect(csv).toContain('"commission_vnd",-2');
    expect(csv).not.toContain("never-export-this");
    expect(exportAnalytics(range, local, null)).not.toMatch(
      /clicks|commission|orders/u,
    );
  });
});

describe("local activity", () => {
  const summary = {
    approved: 201,
    sent: 0,
    simulated: 1,
    failed: 0,
    unknown: 0,
  };

  it("sets the initial range using the Vietnam calendar, including at UTC day boundaries", () => {
    expect(defaultRange(new Date("2026-12-01T17:00:00Z"))).toEqual({
      from: "2026-11-03",
      to: "2026-12-02",
    });
  });

  it("uses one summary request for the full interval between Vietnam midnights", async () => {
    const summarize = vi
      .spyOn(tauriClient, "getLocalActivitySummary")
      .mockResolvedValue(summary);
    const paginatedRead = vi.spyOn(tauriClient, "listActivity");
    await expect(
      loadLocalMetrics(range, new AbortController().signal),
    ).resolves.toEqual(summary);
    expect(summarize).toHaveBeenCalledExactlyOnceWith({
      from: "2026-12-01T17:00:00.000Z",
      to: "2026-12-02T17:00:00.000Z",
    });
    expect(paginatedRead).not.toHaveBeenCalled();
  });

  it("drops a summary if its range request was cancelled while IPC was running", async () => {
    const request = new AbortController();
    vi.spyOn(tauriClient, "getLocalActivitySummary").mockImplementation(
      async () => {
        request.abort();
        return summary;
      },
    );
    await expect(loadLocalMetrics(range, request.signal)).rejects.toMatchObject(
      {
        name: "AbortError",
      },
    );
  });
});

it("formats API commissions without converting decimals or large integers to Number", () => {
  expect(formatShopeeCommission("-9007199254740993.000000000001")).toBe(
    "-9.007.199.254.740.993,000000000001",
  );
  expect(formatShopeeCommission("0")).toBe("0");
  expect(isShopeeApiRange({ from: "2026-01-01", to: "2026-03-31" })).toBe(true);
  expect(isShopeeApiRange({ from: "2026-01-01", to: "2026-04-01" })).toBe(
    false,
  );
});
