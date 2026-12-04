import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createIsoUtcTimestamp,
  type AffiliateProfile,
  type ShopeeApiReportStatus,
} from "@bonbon/contracts";

import { tauriClient } from "@/lib/tauri-client";

import { AnalyticsPage } from ".";
import { SHOPEE_CSV_HEADER } from "./model";

function reportFile(...lines: string[]) {
  return new File([lines.join("\r\n")], "doi-soat.csv", { type: "text/csv" });
}

function applyRange(from: string, to: string) {
  fireEvent.change(screen.getByLabelText("Từ ngày"), {
    target: { value: from },
  });
  fireEvent.change(screen.getByLabelText("Đến ngày"), {
    target: { value: to },
  });
  fireEvent.click(screen.getByRole("button", { name: "Áp dụng" }));
}

const profile: AffiliateProfile = {
  id: "profile-a",
  name: "Hồ sơ đối soát",
  marketplace: "SHOPEE",
  affiliate_id: "9001",
  default_sub_id: "default",
  converter_mode: "DRAFT_AN_REDIR",
  enabled: true,
  is_default: true,
  created_at: createIsoUtcTimestamp(new Date("2026-12-01T00:00:00Z")),
};

beforeEach(() => {
  vi.spyOn(tauriClient, "listAffiliateProfiles").mockResolvedValue({
    items: [],
    total: 0,
    offset: 0,
    limit: 200,
    has_more: false,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AnalyticsPage", () => {
  it("shows Shopee KPIs only from imported rows and keeps the previous report after a malformed replacement", async () => {
    const user = userEvent.setup();
    const readAnalytics = vi.spyOn(tauriClient, "getLocalActivitySummary");
    render(<AnalyticsPage />);
    applyRange("2026-12-02", "2026-12-02");
    const shopee = within(
      screen.getByRole("region", { name: "Đối soát Shopee" }),
    );
    const fileInput = shopee.getByLabelText("Nhập báo cáo Shopee CSV");

    expect(screen.getByText("Cần ứng dụng desktop")).toBeTruthy();
    expect(shopee.getAllByText("Chưa có dữ liệu")).toHaveLength(3);
    expect(readAnalytics).not.toHaveBeenCalled();

    await user.upload(
      fileInput,
      reportFile(
        SHOPEE_CSV_HEADER,
        "2026-12-02,campaign-1,17,2,300",
        "2026-12-03,another-day,900,3,100",
      ),
    );
    expect(await shopee.findByText("Báo cáo Shopee nhập từ CSV")).toBeTruthy();
    expect(
      shopee.getByText(/Tệp doi-soat.csv.*Asia\/Ho_Chi_Minh/u),
    ).toBeTruthy();
    expect(
      shopee.getByText("Lượt nhấp", { selector: "dt" }).closest("div")
        ?.textContent,
    ).toBe("Lượt nhấp17");
    expect(
      shopee.getByRole("table", { name: "Số liệu Shopee theo ngày và mã phụ" }),
    ).toBeTruthy();
    expect(shopee.queryByText("another-day")).toBeNull();

    await user.upload(
      fileInput,
      reportFile(SHOPEE_CSV_HEADER, "2026-02-30,campaign-1,99,1,100"),
    );
    expect((await shopee.findByRole("alert")).textContent).toContain(
      "Báo cáo trước vẫn được giữ.",
    );
    expect(
      shopee.getByText("Lượt nhấp", { selector: "dt" }).closest("div")
        ?.textContent,
    ).toBe("Lượt nhấp17");

    applyRange("2026-12-01", "2026-12-01");
    expect(shopee.getAllByText("Chưa có dữ liệu")).toHaveLength(3);
    expect(
      shopee.getByText("Không có dòng Shopee trong khoảng ngày này."),
    ).toBeTruthy();
  });

  it("shows separate local activity counters and leaves Shopee KPIs unavailable", async () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    vi.spyOn(tauriClient, "getLocalActivitySummary").mockResolvedValue({
      approved: 2,
      sent: 1,
      simulated: 1,
      failed: 0,
      unknown: 1,
    });

    render(<AnalyticsPage />);
    applyRange("2026-12-02", "2026-12-02");
    const local = within(screen.getByRole("region", { name: "Kết quả gửi" }));
    expect(await local.findByText("Hoạt động cục bộ")).toBeTruthy();
    expect(
      (await local.findByText("Lượt gửi thành công")).closest("div")
        ?.textContent,
    ).toBe("Lượt gửi thành công1");
    expect(
      local.getByText("Lượt gửi mô phỏng").closest("div")?.textContent,
    ).toBe("Lượt gửi mô phỏng1");
    expect(
      local.getByText("Lượt chưa rõ kết quả").closest("div")?.textContent,
    ).toBe("Lượt chưa rõ kết quả1");
    expect(
      within(
        screen.getByRole("region", { name: "Đối soát Shopee" }),
      ).getAllByText("Chưa có dữ liệu"),
    ).toHaveLength(3);
  });

  it("keeps the applied range on invalid date filters and permits retry after a local failure", async () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    const getSummary = vi
      .spyOn(tauriClient, "getLocalActivitySummary")
      .mockRejectedValueOnce(new Error("fixture"))
      .mockResolvedValue({
        approved: 0,
        sent: 0,
        simulated: 0,
        failed: 0,
        unknown: 0,
      });

    render(<AnalyticsPage />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Chưa đọc được nhật ký",
    );
    applyRange("2026-12-04", "2026-12-02");
    expect(screen.getByText(/Chọn đủ hai ngày/u)).toBeTruthy();
    expect(getSummary).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Tải lại nhật ký" }));
    expect(await screen.findByText("Lượt gửi thành công")).toBeTruthy();
    expect(getSummary).toHaveBeenCalledTimes(2);
  });

  it("downloads only the applied rows and carries their source and range", async () => {
    const user = userEvent.setup();
    const createObjectURL = vi
      .fn<(blob: Blob) => string>()
      .mockReturnValue("blob:fixture");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = createObjectURL;
        static revokeObjectURL = revokeObjectURL;
      },
    );
    const links: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      links.push(this.download);
    });
    render(<AnalyticsPage />);
    applyRange("2026-12-02", "2026-12-02");
    const button = screen.getByRole<HTMLButtonElement>("button", {
      name: "Xuất báo cáo CSV",
    });
    expect(button.disabled).toBe(true);
    await user.upload(
      screen.getByLabelText("Nhập báo cáo Shopee CSV"),
      reportFile(
        SHOPEE_CSV_HEADER,
        "2026-12-02,campaign-1,17,2,300",
        "2026-12-03,outside-range,900,3,100",
      ),
    );
    await screen.findByText("Báo cáo Shopee nhập từ CSV");
    await user.click(button);
    expect(links).toEqual(["bonbon-analytics-2026-12-02-2026-12-02.csv"]);
    const [blob] = createObjectURL.mock.calls[0];
    const exported = await blob.text();
    expect(exported).toContain(
      '"IMPORTED_SHOPEE_CSV","2026-12-02","2026-12-02","Asia/Ho_Chi_Minh"',
    );
    expect(exported).toContain(
      '"doi-soat.csv","2026-12-02","campaign-1","clicks",17',
    );
    expect(exported).not.toContain("outside-range");
  });

  it("keeps grant, manual sync and revocation desktop-only and separate from the CSV report", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    vi.mocked(tauriClient.listAffiliateProfiles).mockResolvedValue({
      items: [profile],
      total: 1,
      offset: 0,
      limit: 200,
      has_more: false,
    });
    vi.spyOn(tauriClient, "getLocalActivitySummary").mockResolvedValue({
      approved: 0,
      sent: 0,
      simulated: 0,
      failed: 0,
      unknown: 0,
    });
    let grant: ShopeeApiReportStatus["grant"] = "OFF";
    let rows: ShopeeApiReportStatus["rows"] = [];
    const timestamp = createIsoUtcTimestamp(new Date("2026-12-02T02:00:00Z"));
    vi.spyOn(tauriClient, "shopeeReportStatus").mockImplementation(
      async () => ({
        grant,
        rows,
        has_more: false,
      }),
    );
    const save = vi
      .spyOn(tauriClient, "grantShopeeReport")
      .mockImplementation(async () => {
        grant = "ACTIVE";
        return { success: true };
      });
    const revoke = vi
      .spyOn(tauriClient, "revokeShopeeReport")
      .mockImplementation(async () => {
        grant = "OFF";
        return { success: true };
      });
    const sync = vi
      .spyOn(tauriClient, "syncShopeeReport")
      .mockImplementation(async () => {
        rows = [
          {
            source: "CONVERSION",
            affiliate_id: "9001",
            conversion_id: "9223372036854775807",
            purchase_at: timestamp,
            net_commission: "9007199254740993.125000000001",
            imported_at: timestamp,
            range_from: createIsoUtcTimestamp(new Date("2026-12-01T17:00:00Z")),
            range_to: createIsoUtcTimestamp(new Date("2026-12-02T17:00:00Z")),
            validation_id: null,
          },
        ];
        return { received: 1, changed: 1 };
      });
    render(<AnalyticsPage />);
    applyRange("2026-12-02", "2026-12-02");
    const api = within(
      screen.getByRole("region", { name: "Báo cáo qua API Shopee" }),
    );
    const grantButton = await api.findByRole<HTMLButtonElement>("button", {
      name: "Cấp quyền đọc báo cáo",
    });
    expect(grantButton.disabled).toBe(true);
    expect(
      api.queryByRole("button", { name: "Đồng bộ báo cáo Shopee" }),
    ).toBeNull();
    const secret = api.getByLabelText<HTMLInputElement>("Shopee App Secret");
    expect(secret.type).toBe("password");
    await user.type(api.getByLabelText("Shopee App ID"), "123");
    await user.type(secret, "synthetic-fixture");
    await user.click(api.getByRole("checkbox"));
    await user.click(grantButton);
    expect(save).toHaveBeenCalledExactlyOnceWith({
      profile_id: "profile-a",
      app_id: "123",
      app_secret: "synthetic-fixture",
      consent: true,
    });
    expect(secret.value).toBe("");
    const syncButton = await api.findByRole("button", {
      name: "Đồng bộ báo cáo Shopee",
    });
    expect(sync).not.toHaveBeenCalled();
    await user.click(syncButton);
    expect(sync).toHaveBeenCalledExactlyOnceWith({
      profile_id: "profile-a",
      source: "CONVERSION",
      from: "2026-12-01T17:00:00.000Z",
      to: "2026-12-02T17:00:00.000Z",
    });
    expect(
      await api.findByText("9.007.199.254.740.993,125000000001"),
    ).toBeTruthy();
    expect(api.getByText(/Nhập lúc/u)).toBeTruthy();
    expect(api.getByText(/Affiliate ID của hồ sơ 9001/u)).toBeTruthy();
    expect(
      within(
        screen.getByRole("region", { name: "Đối soát Shopee" }),
      ).getAllByText("Chưa có dữ liệu"),
    ).toHaveLength(3);

    applyRange("2026-01-01", "2026-12-02");
    expect(api.getByText(/Chọn khoảng tối đa 90 ngày/u)).toBeTruthy();
    expect(
      api.queryByRole("button", { name: "Đồng bộ báo cáo Shopee" }),
    ).toBeNull();
    await user.click(
      await api.findByRole("button", { name: "Thu hồi quyền Shopee" }),
    );
    expect(revoke).toHaveBeenCalledExactlyOnceWith({ profile_id: "profile-a" });
    expect(
      (await api.findByLabelText<HTMLInputElement>("Shopee App Secret")).value,
    ).toBe("");
  });

  it("makes no report or profile IPC calls in an ordinary browser", () => {
    const sync = vi.spyOn(tauriClient, "syncShopeeReport");
    render(<AnalyticsPage />);
    const api = within(
      screen.getByRole("region", { name: "Báo cáo qua API Shopee" }),
    );
    expect(api.getByText(/Mở ứng dụng desktop/u)).toBeTruthy();
    expect(api.queryByLabelText("Shopee App Secret")).toBeNull();
    expect(tauriClient.listAffiliateProfiles).not.toHaveBeenCalled();
    expect(sync).not.toHaveBeenCalled();
  });

  it("has labelled controls and passes the page accessibility smoke check", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const { container } = render(
      <main>
        <AnalyticsPage />
      </main>,
    );
    const results = await axe.run(container);
    expect(results.violations.map(({ id }) => id)).toEqual([]);
  });
});
