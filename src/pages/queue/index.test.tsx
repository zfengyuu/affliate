import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  AttributionStatus,
  ChannelType,
  JobStatus,
  type Deal,
  type IsoUtcTimestamp,
  type Job,
} from "@bonbon/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

const { tauriClient } = vi.hoisted(() => ({
  tauriClient: {
    listDeals: vi.fn(),
    listJobs: vi.fn(),
    updateDeal: vi.fn(),
    approveDeal: vi.fn(),
    rejectDeal: vi.fn(),
    undoSkipDeal: vi.fn(),
    scheduleDeal: vi.fn(),
    simulateMockSend: vi.fn(),
  },
}));

vi.mock("@/lib/tauri-client", () => ({
  tauriClient,
  TauriClientError: class extends Error {
    appError: { message: string };

    constructor(appError: { message: string }) {
      super(appError.message);
      this.appError = appError;
    }
  },
}));

import { QueuePage } from "@/pages/queue";

const timestamp = "2026-11-21T10:00:00.000Z" as IsoUtcTimestamp;
const deal: Deal = {
  id: "deal-1",
  raw_url: "https://shopee.vn/product/100/200",
  canonical_url: "https://shopee.vn/product/100/200",
  affiliate_url: "https://s.shopee.vn/affiliate/200",
  shop_id: "shop-100",
  item_id: "item-200",
  title: "Áo len cổ tròn",
  original_caption: "Bản nháp có link liên kết",
  attribution: AttributionStatus.UNVERIFIED,
  status: JobStatus.NEEDS_REVIEW,
  variant_warning: "Màu sắc cần kiểm tra trước khi đăng.",
  created_at: timestamp,
  updated_at: timestamp,
};

const secondDeal: Deal = {
  ...deal,
  id: "deal-duplicate",
  title: "Sản phẩm có thể trùng",
  variant_warning: undefined,
};

const makeJob = (overrides: Partial<Job> = {}): Job => ({
  id: "job-1",
  deal_id: deal.id,
  route_id: "route-1",
  destination_channel: ChannelType.MOCK,
  destination_account_id: "mock-account",
  destination_group_id: "mock-group-a",
  status: JobStatus.PENDING_REVIEW,
  payload_text: "Bản nháp có link liên kết",
  scheduled_at: null,
  schedule_timezone: null,
  lease_until: null,
  attempts: 0,
  last_error: null,
  sent_at: null,
  external_sent_message_id: null,
  created_at: timestamp,
  updated_at: timestamp,
  ...overrides,
});

const jobs = [
  makeJob(),
  makeJob({ id: "job-2", destination_group_id: "mock-group-b" }),
];

function renderDesktop() {
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    configurable: true,
    value: {},
  });
  return render(<QueuePage />);
}

function mockQueue(jobRows: Job[] = jobs, dealRows: Deal[] = [deal]) {
  tauriClient.listDeals.mockResolvedValue({
    items: dealRows,
    total: dealRows.length,
    limit: 100,
    offset: 0,
    has_more: false,
  });
  tauriClient.listJobs.mockResolvedValue({
    items: jobRows,
    total: jobRows.length,
    limit: 100,
    offset: 0,
    has_more: false,
  });
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  vi.resetAllMocks();
});

describe("QueuePage", () => {
  it("does not call local queue APIs outside the Tauri WebView", () => {
    render(<QueuePage />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Hàng đợi duyệt" }),
    ).toBeTruthy();
    expect(screen.getByText(/không tạo dữ liệu mẫu/)).toBeTruthy();
    expect(tauriClient.listDeals).not.toHaveBeenCalled();
    expect(tauriClient.listJobs).not.toHaveBeenCalled();
  });

  it("renders a two-column review with destination, variant, duplicate, and attribution details", async () => {
    mockQueue(jobs, [deal, secondDeal]);
    renderDesktop();

    expect(
      await screen.findByRole("heading", { name: "Đích nhận nội dung" }),
    ).toBeTruthy();
    expect(screen.getByText("Kiểm tra biến thể trước khi duyệt")).toBeTruthy();
    expect(screen.getByText("Có thể trùng sản phẩm")).toBeTruthy();
    expect(screen.getByText(/Trạng thái attribution: UNVERIFIED/)).toBeTruthy();
    expect(screen.getAllByText("MOCK · mock-group-a")).toHaveLength(2);
  });

  it("shows an actionable empty state when no queue jobs exist", async () => {
    mockQueue([], []);
    renderDesktop();

    expect(
      await screen.findByText("Chưa có nội dung ở trạng thái này"),
    ).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Chọn một mục để xem chi tiết" }),
    ).toBeTruthy();
  });

  it("requires explicit permission, queues only after approval, then supports mock-only send", async () => {
    const user = userEvent.setup();
    mockQueue();
    tauriClient.approveDeal.mockResolvedValue({
      deal: { ...deal, status: JobStatus.QUEUED },
      jobs_queued: 2,
    });
    tauriClient.simulateMockSend.mockResolvedValue(
      makeJob({ status: JobStatus.SENT }),
    );
    renderDesktop();

    await user.click(
      await screen.findByRole("button", { name: "Duyệt & xếp hàng" }),
    );
    const approve = screen.getByRole("button", { name: "Đồng ý xếp hàng" });
    expect(approve.getAttribute("disabled")).not.toBeNull();
    expect(tauriClient.approveDeal).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("checkbox", { name: /Tôi đã xem nội dung/ }),
    );
    await user.click(approve);
    await waitFor(() =>
      expect(tauriClient.approveDeal).toHaveBeenCalledWith({
        id: deal.id,
        allow_publish: true,
      }),
    );
    expect(await screen.findByText(/Chưa có tin nào được gửi/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Đang chờ/ }));
    await user.click(
      await screen.findByRole("button", { name: "Mô phỏng gửi MOCK" }),
    );
    await waitFor(() =>
      expect(tauriClient.simulateMockSend).toHaveBeenCalledWith({
        id: "job-1",
      }),
    );
    expect(screen.getByRole("status").textContent).toContain(
      "Đã mô phỏng trạng thái gửi MOCK cục bộ",
    );
  });

  it("saves and undoes a caption edit across pending destination previews", async () => {
    const user = userEvent.setup();
    mockQueue();
    tauriClient.updateDeal
      .mockResolvedValueOnce({ ...deal, edited_caption: "Nội dung đã sửa" })
      .mockResolvedValueOnce({
        ...deal,
        edited_caption: "Bản nháp có link liên kết",
      });
    renderDesktop();

    await user.click(
      await screen.findByRole("button", { name: "Sửa nội dung" }),
    );
    const textarea = screen.getByRole("textbox", { name: "Chú thích gửi" });
    await user.clear(textarea);
    await user.type(textarea, "Nội dung đã sửa");
    await user.click(screen.getByRole("button", { name: "Lưu nội dung" }));
    await waitFor(() =>
      expect(tauriClient.updateDeal).toHaveBeenCalledWith({
        id: deal.id,
        edited_caption: "Nội dung đã sửa",
      }),
    );
    expect(screen.getByText("Nội dung đã sửa")).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: "Hoàn tác sửa nội dung" }),
    );
    await waitFor(() =>
      expect(tauriClient.updateDeal).toHaveBeenLastCalledWith({
        id: deal.id,
        edited_caption: "Bản nháp có link liên kết",
      }),
    );
    expect(screen.getByText("Bản nháp có link liên kết")).toBeTruthy();
  });

  it("skips only after confirmation and restores the same decision with an undo token", async () => {
    const user = userEvent.setup();
    const skipped = {
      ...deal,
      status: JobStatus.SKIPPED,
      updated_at: "2026-11-21T10:05:00.000Z" as IsoUtcTimestamp,
    };
    mockQueue();
    tauriClient.rejectDeal.mockResolvedValue(skipped);
    tauriClient.undoSkipDeal.mockResolvedValue({
      ...deal,
      status: JobStatus.NEEDS_REVIEW,
    });
    renderDesktop();

    await user.click(await screen.findByRole("button", { name: /^Bỏ qua$/ }));
    expect(tauriClient.rejectDeal).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Bỏ qua mục này" }));
    await user.click(
      await screen.findByRole("button", { name: "Hoàn tác bỏ qua" }),
    );

    await waitFor(() =>
      expect(tauriClient.undoSkipDeal).toHaveBeenCalledWith({
        id: deal.id,
        expected_updated_at: skipped.updated_at,
      }),
    );
  });

  it("requires explicit confirmation for a future Vietnam-time schedule", async () => {
    const user = userEvent.setup();
    mockQueue();
    tauriClient.scheduleDeal.mockResolvedValue({
      deal: { ...deal, status: JobStatus.QUEUED },
      jobs_queued: 2,
    });
    renderDesktop();

    await user.click(await screen.findByRole("button", { name: /^Lên lịch$/ }));
    const scheduleTime = screen.getByLabelText(
      "Thời điểm gửi · giờ Việt Nam (UTC+7)",
    );
    await user.type(scheduleTime, "2099-01-01T12:00");
    const confirm = screen.getByRole("button", { name: "Xác nhận lịch" });
    expect(confirm.getAttribute("disabled")).not.toBeNull();
    await user.click(
      screen.getByRole("checkbox", { name: /Tôi đã xem nội dung/ }),
    );
    expect(confirm.getAttribute("disabled")).toBeNull();
    await user.click(confirm);

    await waitFor(() =>
      expect(tauriClient.scheduleDeal).toHaveBeenCalledWith({
        id: deal.id,
        scheduled_at: "2099-01-01T05:00:00.000Z",
        schedule_timezone: "Asia/Ho_Chi_Minh",
        allow_publish: true,
      }),
    );
  });

  it("keeps mock-send unavailable until a scheduled job is due", async () => {
    const user = userEvent.setup();
    const scheduledAt = "2099-01-01T05:00:00.000Z" as IsoUtcTimestamp;
    mockQueue(
      [
        makeJob({
          status: JobStatus.QUEUED,
          scheduled_at: scheduledAt,
          schedule_timezone: "Asia/Ho_Chi_Minh",
        }),
      ],
      [{ ...deal, status: JobStatus.QUEUED }],
    );
    renderDesktop();

    await user.click(
      await screen.findByRole("button", { name: /Đã lên lịch/ }),
    );
    expect(
      await screen.findByText(/Đã lên lịch .* theo giờ Việt Nam/),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Mô phỏng gửi MOCK" }),
    ).toBeNull();
    expect(tauriClient.simulateMockSend).not.toHaveBeenCalled();
  });

  it("exposes keyboard-operable filters and keeps loading failures actionable", async () => {
    const user = userEvent.setup();
    mockQueue();
    renderDesktop();
    const allFilter = await screen.findByRole("button", { name: /Tất cả/ });
    allFilter.focus();
    await user.keyboard("{Enter}");
    expect(allFilter.getAttribute("aria-pressed")).toBe("true");

    cleanup();
    tauriClient.listDeals.mockRejectedValueOnce(
      new Error("local database unavailable"),
    );
    renderDesktop();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Thử lại" })).toBeTruthy();
  });

  it("opens and dismisses the approval dialog by keyboard with focus returned to its trigger", async () => {
    const user = userEvent.setup();
    mockQueue();
    renderDesktop();

    const trigger = await screen.findByRole("button", {
      name: "Duyệt & xếp hàng",
    });
    trigger.focus();
    await user.keyboard("{Enter}");
    expect(
      await screen.findByRole("heading", { name: "Duyệt và đưa vào hàng chờ" }),
    ).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "Duyệt và đưa vào hàng chờ" }),
      ).toBeNull(),
    );
    expect(document.activeElement).toBe(trigger);
  });
});
