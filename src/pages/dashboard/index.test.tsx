import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import {
  JobStatus,
  type ActivityEvent,
  type AppStatusDto,
  type ChannelAccount,
  type DryRunResultDto,
  type IsoUtcTimestamp,
  type RouteRule,
} from "@bonbon/contracts";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

const { tauriClient, connectionApi } = vi.hoisted(() => ({
  tauriClient: {
    getAppStatus: vi.fn(),
    listAccounts: vi.fn(),
    listRoutes: vi.fn(),
    listJobs: vi.fn(),
    listActivity: vi.fn(),
    listAffiliateProfiles: vi.fn(),
    listDeals: vi.fn(),
    dryRunRoute: vi.fn(),
  },
  connectionApi: { getState: vi.fn() },
}));

vi.mock("@/lib/tauri-client", () => ({
  tauriClient,
  TauriClientError: class TauriClientError extends Error {
    appError: { message: string };

    constructor(message: string) {
      super(message);
      this.appError = { message };
    }
  },
}));

vi.mock("@/pages/connections/connection-api", () => ({ connectionApi }));

import { DashboardPage } from "@/pages/dashboard";

const timestamp = "2026-11-20T10:00:00.000Z" as IsoUtcTimestamp;

const appStatus: AppStatusDto = {
  schema_version: 1,
  is_paused: false,
  operating_mode: "MANUAL_REVIEW",
  active_accounts_count: 1,
  queued_jobs_count: 2,
  unreviewed_deals_count: 4,
  last_activity_at: timestamp,
};

const accounts: ChannelAccount[] = [
  {
    id: "account-a",
    channel: "MOCK",
    display_name: "Tài khoản thử nghiệm A",
    status: "ONLINE",
    is_test_account: true,
    last_heartbeat: timestamp,
    created_at: timestamp,
  },
  {
    id: "account-b",
    channel: "TELEGRAM",
    display_name: "Tài khoản thử nghiệm B",
    status: "DISCONNECTED",
    is_test_account: true,
    created_at: timestamp,
  },
];

const route: RouteRule = {
  id: "route-a",
  name: "Khuyến mãi thử nghiệm",
  source_channel: "MOCK",
  source_group_id: "source-a",
  destination_channel: "MOCK",
  destination_group_id: "destination-a",
  mode: "CROSS_GROUP_REPUBLISH",
  enabled: true,
  requires_approval: true,
  send_pacing_seconds: 5,
  max_posts_per_hour: 10,
  keyword_filters: ["khuyến mãi"],
  created_at: timestamp,
  updated_at: timestamp,
};

const alternateRoute: RouteRule = {
  ...route,
  id: "route-b",
  name: "Quy tắc thử nghiệm B",
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

const activities: ActivityEvent[] = Array.from({ length: 11 }, (_, index) => ({
  id: `event-${index}`,
  severity: "INFO",
  component: "dashboard.test",
  event_type: "LOCAL_TEST_EVENT",
  message: `Sự kiện mẫu ${index}`,
  created_at: timestamp,
}));

function renderDesktop() {
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    configurable: true,
    value: {},
  });
  return render(
    <MemoryRouter>
      <DashboardPage />
    </MemoryRouter>,
  );
}

function mockDashboard(
  options: {
    accounts?: ChannelAccount[];
    routes?: RouteRule[];
    paused?: boolean;
    activities?: ActivityEvent[];
    activityTotal?: number;
  } = {},
) {
  const selectedAccounts = options.accounts ?? accounts;
  tauriClient.getAppStatus.mockResolvedValue({
    ...appStatus,
    is_paused: options.paused ?? false,
  });
  tauriClient.listAccounts.mockResolvedValue(selectedAccounts);
  tauriClient.listRoutes.mockResolvedValue(options.routes ?? [route]);
  tauriClient.listActivity.mockResolvedValue({
    items: options.activities ?? activities,
    total: options.activityTotal ?? (options.activities ?? activities).length,
    limit: 10,
    offset: 0,
    has_more: false,
  });
  tauriClient.listAffiliateProfiles.mockResolvedValue({
    items: [],
    total: 1,
    limit: 1,
    offset: 0,
    has_more: false,
  });
  tauriClient.listDeals.mockResolvedValue({
    items: [{ status: JobStatus.DETECTED }, { status: JobStatus.PARSED }],
    total: 7,
    limit: 200,
    offset: 0,
    has_more: false,
  });
  tauriClient.listJobs.mockImplementation(({ status }: { status: string }) =>
    Promise.resolve({
      items: [],
      total:
        status === JobStatus.SENT
          ? 3
          : status === JobStatus.SENDING
            ? 1
            : status === JobStatus.FAILED
              ? 2
              : 0,
      limit: 1,
      offset: 0,
      has_more: false,
    }),
  );
  connectionApi.getState.mockImplementation(
    ({ account_id }: { account_id: string }) =>
      Promise.resolve({
        schemaVersion: 1,
        accountId: account_id,
        channel: "MOCK",
        state: account_id === "account-a" ? "LISTENING" : "DISCONNECTED",
        connected: account_id === "account-a",
        listening: account_id === "account-a",
        attempt: 0,
        retryLimit: 3,
        updatedAt: timestamp,
      }),
  );
  tauriClient.dryRunRoute.mockResolvedValue({
    matched: true,
    reason: "Nội dung khớp bộ lọc mẫu.",
    parsed_urls: ["https://example.invalid/item"],
    would_queue: true,
  });
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  vi.resetAllMocks();
});

describe("DashboardPage", () => {
  it("renders distinct runtime states, local metrics, VN activity and unavailable Shopee metrics", async () => {
    mockDashboard({ activityTotal: 63 });
    renderDesktop();

    expect(await screen.findAllByText("1/2")).toHaveLength(2);
    expect(screen.getAllByText("Một phần hoạt động")).toHaveLength(2);
    expect(
      screen.getByText(
        "1 phát hiện · 1 đã phân tích trong 2/7 bản ghi mới nhất.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Đang gửi")).toBeTruthy();
    expect(screen.getByText("Chỉ số Shopee")).toBeTruthy();
    expect(screen.getByText("Chưa liên kết API Shopee")).toBeTruthy();
    expect(
      screen.getByText(
        /không đại diện cho click, đơn hàng hoặc hoa hồng Shopee/i,
      ),
    ).toBeTruthy();
    expect(screen.getByText("Sự kiện mẫu 0")).toBeTruthy();
    expect(screen.queryByText("Sự kiện mẫu 10")).toBeNull();
    expect(screen.getByText(/tổng kho: 63/)).toBeTruthy();
    expect(screen.getAllByText(/17:00/)).toHaveLength(11);
  });

  it("shows the first-run setup and honest empty activity state", async () => {
    mockDashboard({
      accounts: [],
      routes: [],
      activities: [],
      activityTotal: 0,
    });
    renderDesktop();

    expect(
      await screen.findByText("Bắt đầu thiết lập không gian của bạn"),
    ).toBeTruthy();
    expect(
      screen.getByText("Chưa có sự kiện cục bộ được ghi nhận."),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: /Thiết lập kết nối/ })
        .getAttribute("href"),
    ).toBe("/connections");
    expect(connectionApi.getState).not.toHaveBeenCalled();
  });

  it("announces the loading skeleton before local responses complete", async () => {
    mockDashboard();
    renderDesktop();

    expect(
      screen.getByRole("status", { name: "Đang tải tổng quan" }),
    ).toBeTruthy();
    expect(await screen.findByText("Trạng thái hệ thống")).toBeTruthy();
  });

  it("announces a paused state and links health and local KPI cards to real screens", async () => {
    mockDashboard({ paused: true });
    renderDesktop();

    expect(await screen.findByText("Ứng dụng đang tạm dừng")).toBeTruthy();
    expect(screen.getAllByText("Tạm dừng")).toHaveLength(3);
    expect(
      screen.getByRole("link", { name: /Kết nối/ }).getAttribute("href"),
    ).toBe("/connections");
    expect(
      screen
        .getByRole("link", { name: /Bản nháp cần duyệt/ })
        .getAttribute("href"),
    ).toBe("/queue");
    expect(
      screen.getByRole("link", { name: /Tin đã gửi/ }).getAttribute("href"),
    ).toBe("/history");
    expect(
      screen
        .getByRole("link", { name: /URL đã phân tích/ })
        .getAttribute("href"),
    ).toBe("/converter");
  });

  it("links every health and local metric card to a concrete destination", async () => {
    mockDashboard();
    renderDesktop();

    await screen.findByText("Trạng thái hệ thống");
    const healthLinks = Array.from(
      screen
        .getByTestId("dashboard-health-grid")
        .querySelectorAll<HTMLAnchorElement>("a"),
    )
      .map((link) => link.getAttribute("href"))
      .sort();
    const metricLinks = Array.from(
      screen
        .getByTestId("dashboard-local-metrics")
        .querySelectorAll<HTMLAnchorElement>("a"),
    )
      .map((link) => link.getAttribute("href"))
      .sort();

    expect(healthLinks).toEqual([
      "/connections",
      "/connections",
      "/converter",
      "/queue",
      "/queue",
      "/routes",
    ]);
    expect(metricLinks).toEqual([
      "/converter",
      "/converter",
      "/history",
      "/history",
      "/queue",
      "/queue",
    ]);
    expect(
      screen.getByRole("link", { name: /Xem lịch sử/ }).getAttribute("href"),
    ).toBe("/history");
  });

  it("keeps dashboard actions reachable in keyboard order", async () => {
    const user = userEvent.setup();
    mockDashboard();
    renderDesktop();
    await screen.findByText("Trạng thái hệ thống");

    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Làm mới tổng quan" }),
    );
    await user.tab();
    expect(document.activeElement?.getAttribute("href")).toBe("/connections");
  });

  it("has no axe violations in the loaded local dashboard", async () => {
    mockDashboard();
    const { container } = renderDesktop();
    await screen.findByText("Trạng thái hệ thống");

    const results = await axe.run(container, {
      rules: { "color-contrast": { enabled: false } },
    });
    expect(results.violations.map(({ id }) => id)).toEqual([]);
  });

  it("runs only an explicit local dry-run and shows the evaluator explanation", async () => {
    const user = userEvent.setup();
    mockDashboard();
    renderDesktop();

    const input = await screen.findByRole("textbox", { name: "Nội dung mẫu" });
    await user.type(input, "Khuyến mãi https://example.invalid/item");
    await user.click(screen.getByRole("button", { name: "Chạy thử" }));

    expect(tauriClient.dryRunRoute).toHaveBeenCalledWith({
      route_id: route.id,
      sample_text: "Khuyến mãi https://example.invalid/item",
    });
    expect(await screen.findByText("Quy tắc khớp")).toBeTruthy();
    expect(screen.getByText(/1 URL đã nhận diện/)).toBeTruthy();
    expect(tauriClient.listJobs).toHaveBeenCalled();
    expect(tauriClient.dryRunRoute).toHaveBeenCalledTimes(1);
  });

  it("discards a pending result when refresh removes its selected route", async () => {
    const user = userEvent.setup();
    mockDashboard({ routes: [route, alternateRoute] });
    const staleDryRun = deferred<DryRunResultDto>();
    tauriClient.dryRunRoute.mockReturnValueOnce(staleDryRun.promise);
    renderDesktop();

    const input = await screen.findByRole("textbox", { name: "Nội dung mẫu" });
    await user.type(input, "Nội dung gắn với route A");
    await user.click(screen.getByRole("button", { name: "Chạy thử" }));
    await waitFor(() =>
      expect(tauriClient.dryRunRoute).toHaveBeenCalledTimes(1),
    );

    tauriClient.listRoutes.mockResolvedValueOnce([alternateRoute]);
    await user.click(screen.getByRole("button", { name: "Làm mới tổng quan" }));
    await waitFor(() =>
      expect(
        (screen.getByRole("combobox", { name: "Quy tắc" }) as HTMLSelectElement)
          .value,
      ).toBe(alternateRoute.id),
    );
    expect(screen.queryByText("Quy tắc khớp")).toBeNull();

    await act(async () => {
      staleDryRun.resolve({
        matched: true,
        reason: "Kết quả cũ của route A.",
        parsed_urls: [],
        would_queue: true,
      });
      await staleDryRun.promise;
    });

    expect(screen.queryByText("Kết quả cũ của route A.")).toBeNull();
    expect(screen.queryByText("Quy tắc khớp")).toBeNull();
    expect(screen.getByRole("button", { name: "Chạy thử" })).toBeTruthy();
  });

  it("shows an API error with a retry that reloads local data", async () => {
    const user = userEvent.setup();
    mockDashboard();
    tauriClient.getAppStatus
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(appStatus);
    renderDesktop();

    expect(await screen.findByText("Không thể tải tổng quan")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Thử lại" }));
    expect(await screen.findByText("Trạng thái hệ thống")).toBeTruthy();
    expect(tauriClient.getAppStatus).toHaveBeenCalledTimes(2);
  });

  it("does not call local APIs in a regular browser", () => {
    render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>,
    );

    expect(screen.getByText("Cần ứng dụng desktop")).toBeTruthy();
    expect(tauriClient.getAppStatus).not.toHaveBeenCalled();
    expect(tauriClient.listAccounts).not.toHaveBeenCalled();
  });

  it.each([1280, 1440])(
    "keeps the six health cards in the responsive grid at %i px",
    async (width) => {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: width,
      });
      mockDashboard();
      renderDesktop();

      await screen.findByText("Trạng thái hệ thống");
      const grid = screen.getByTestId("dashboard-health-grid");
      expect(grid.className).toContain("sm:grid-cols-2");
      expect(grid.className).toContain("xl:grid-cols-3");
      expect(window.innerWidth).toBe(width);
    },
  );
});
