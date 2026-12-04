import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";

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
