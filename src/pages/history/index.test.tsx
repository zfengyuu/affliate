import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createIsoUtcTimestamp,
  type ActivityEvent,
  type HistoryDetail,
  type HistoryRecord,
  type PaginatedResponse,
} from "@bonbon/contracts";

const { tauriClient } = vi.hoisted(() => ({
  tauriClient: {
    listJobs: vi.fn(),
    getJob: vi.fn(),
    exportActivity: vi.fn(),
  },
}));

vi.mock("@/lib/tauri-client", () => ({ tauriClient }));

import { HistoryPage } from "@/pages/history";

function record(overrides: Partial<HistoryRecord> = {}): HistoryRecord {
  const timestamp = createIsoUtcTimestamp(new Date("2026-11-21T10:00:00.000Z"));
  return {
    id: "job-1",
    deal_id: "deal-1",
    route_id: "route-1",
    source_channel: "TELEGRAM",
    source_account_id: "source-account",
    source_group_id: "source-group",
    destination_channel: "MOCK",
    destination_account_id: "destination-account",
    destination_group_id: "destination-group",
    status: "FAILED",
    payload_text: "RAW_PAYLOAD_SECRET",
    last_error: "RAW_LAST_ERROR_SECRET",
    sub_id: "sub-123",
    scheduled_at: null,
    schedule_timezone: null,
    lease_until: null,
    attempts: 1,
    sent_at: null,
    external_sent_message_id: null,
    created_at: timestamp,
    updated_at: timestamp,
    ...overrides,
  };
}

function event(
  id: string,
  createdAt: string,
  overrides: Partial<ActivityEvent> = {},
): ActivityEvent {
  return {
    id,
    severity: "ERROR",
    component: "queue",
    event_type: "JOB_STATUS_TRANSITION",
    message: "Lỗi đã được làm sạch.",
    cause: "DESTINATION_UNAVAILABLE",
    phase: "dispatch",
    route_id: "route-1",
    job_id: "job-1",
    correlation_id: "correlation-safe",
    trace_id: "trace-safe-123",
    details: { secret: "RAW_EVENT_SECRET", stack: "RAW_STACK_SECRET" },
    created_at: createIsoUtcTimestamp(new Date(createdAt)),
    ...overrides,
  };
}

function detail(overrides: Partial<HistoryDetail> = {}): HistoryDetail {
  return {
    ...record(),
    timeline: [],
    timeline_truncated: false,
    ...overrides,
  };
}

function page(
  items: HistoryRecord[],
  total = items.length,
  offset = 0,
  limit = 25,
  hasMore = false,
): PaginatedResponse<HistoryRecord> {
  return { items, total, offset, limit, has_more: hasMore };
}

function renderDesktopPage() {
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    configurable: true,
    value: {},
  });
  return render(<HistoryPage />);
}

beforeEach(() => {
  tauriClient.listJobs.mockResolvedValue(page([record()]));
  tauriClient.getJob.mockResolvedValue(detail());
  tauriClient.exportActivity.mockResolvedValue({
    csv_path: "/Users/private/AppData/history-2026.csv",
    row_count: 1,
    truncated: false,
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  vi.clearAllMocks();
});

describe("HistoryPage", () => {
  it("shows loading before the typed list response and then renders local rows", async () => {
    let resolveList!: (value: PaginatedResponse<HistoryRecord>) => void;
    tauriClient.listJobs.mockReturnValue(
      new Promise((resolve) => {
        resolveList = resolve;
      }),
    );
    renderDesktopPage();

    expect(
      screen.getByRole("status", { name: "Đang tải lịch sử" }),
    ).toBeTruthy();
    await act(async () => resolveList(page([record({ sub_id: null })])));

    expect(
      await screen.findByRole("button", { name: "Chi tiết job-1" }),
    ).toBeTruthy();
    expect(screen.getByText("source-group")).toBeTruthy();
    expect(screen.getByText("Không có dữ liệu")).toBeTruthy();
    expect(screen.queryByText("RAW_PAYLOAD_SECRET")).toBeNull();
  });

  it("clears the previous result announcement while refreshing", async () => {
    const user = userEvent.setup();
    renderDesktopPage();
    await screen.findByRole("button", { name: "Chi tiết job-1" });
    expect(screen.getByTestId("history-status").textContent).toContain(
      "1 bản ghi lịch sử",
    );

    let resolveList!: (value: PaginatedResponse<HistoryRecord>) => void;
    tauriClient.listJobs.mockReturnValue(
      new Promise((resolve) => {
        resolveList = resolve;
      }),
    );
    await user.click(screen.getByRole("button", { name: "Tải lại" }));
    expect(screen.getByTestId("history-status").textContent).toBe("");

    await act(async () => resolveList(page([record()])));
    expect(await screen.findByText("1 bản ghi lịch sử.")).toBeTruthy();
  });

  it("distinguishes first-use empty from filtered-empty and can retry/reset", async () => {
    const user = userEvent.setup();
    tauriClient.listJobs.mockResolvedValue(page([]));
    renderDesktopPage();
    expect(await screen.findByText("Chưa có lịch sử cục bộ")).toBeTruthy();

    await user.type(screen.getByLabelText("Mã phụ"), "sub-missing");
    await user.click(screen.getByRole("button", { name: "Áp dụng bộ lọc" }));
    expect(await screen.findByText("Không tìm thấy bản ghi")).toBeTruthy();
    expect(tauriClient.listJobs).toHaveBeenLastCalledWith({
      sub_id: "sub-missing",
      limit: 25,
      offset: 0,
    });

    await user.click(screen.getByRole("button", { name: "Xóa bộ lọc" }));
    await waitFor(() => expect(tauriClient.listJobs).toHaveBeenCalledTimes(3));
    expect(screen.getByText("Chưa có lịch sử cục bộ")).toBeTruthy();
  });

  it("submits source, destination, status, sub_id, and inclusive Vietnam-day filters", async () => {
    const user = userEvent.setup();
    renderDesktopPage();
    await screen.findByRole("button", { name: "Chi tiết job-1" });

    await user.type(screen.getByLabelText("Mã tài khoản nguồn"), "src-1");
    await user.selectOptions(screen.getByLabelText("Kênh nguồn"), "TELEGRAM");
    await user.type(screen.getByLabelText("Mã nhóm nguồn"), "group-src");
    await user.type(screen.getByLabelText("Mã tài khoản đích"), "dst-1");
    await user.selectOptions(screen.getByLabelText("Kênh đích"), "MOCK");
    await user.type(screen.getByLabelText("Mã nhóm đích"), "group-dst");
    await user.selectOptions(screen.getByLabelText("Trạng thái"), "SENT");
    await user.type(screen.getByLabelText("Mã phụ"), "sub-42");
    fireEvent.change(screen.getByLabelText("Từ ngày (giờ VN)"), {
      target: { value: "2026-03-01" },
    });
    fireEvent.change(screen.getByLabelText("Đến ngày (giờ VN)"), {
      target: { value: "2026-03-02" },
    });
    await user.click(screen.getByRole("button", { name: "Áp dụng bộ lọc" }));

    await waitFor(() => {
      expect(tauriClient.listJobs).toHaveBeenLastCalledWith({
        source_account_id: "src-1",
        source_channel: "TELEGRAM",
        source_group_id: "group-src",
        destination_account_id: "dst-1",
        destination_channel: "MOCK",
        destination_group_id: "group-dst",
        status: "SENT",
        sub_id: "sub-42",
        from: createIsoUtcTimestamp(new Date("2026-02-28T17:00:00.000Z")),
        to: createIsoUtcTimestamp(new Date("2026-03-02T16:59:59.999Z")),
        limit: 25,
        offset: 0,
      });
    });
  });

  it("fails closed for unscoped group IDs and reversed dates without querying or exporting", async () => {
    const user = userEvent.setup();
    renderDesktopPage();
    await screen.findByRole("button", { name: "Chi tiết job-1" });
    const initialListCalls = tauriClient.listJobs.mock.calls.length;

    await user.type(screen.getByLabelText("Mã nhóm nguồn"), "same-group");
    await user.click(screen.getByRole("button", { name: "Áp dụng bộ lọc" }));
    expect(
      await screen.findByText(
        "Nhập mã tài khoản nguồn để lọc theo nhóm nguồn.",
      ),
    ).toBeTruthy();
    expect(tauriClient.listJobs).toHaveBeenCalledTimes(initialListCalls);

    await user.type(screen.getByLabelText("Mã tài khoản nguồn"), "src-1");
    fireEvent.change(screen.getByLabelText("Từ ngày (giờ VN)"), {
      target: { value: "2026-03-03" },
    });
    fireEvent.change(screen.getByLabelText("Đến ngày (giờ VN)"), {
      target: { value: "2026-03-02" },
    });
    await user.click(screen.getByRole("button", { name: "Xuất CSV" }));
    expect(
      await screen.findByText(
        "Ngày bắt đầu phải trước hoặc trùng ngày kết thúc.",
      ),
    ).toBeTruthy();
    expect(tauriClient.exportActivity).not.toHaveBeenCalled();
    expect(tauriClient.listJobs).toHaveBeenCalledTimes(initialListCalls);
  });

  it("uses bounded stable offset pagination and disables controls at page limits", async () => {
    const user = userEvent.setup();
    const firstPage = Array.from({ length: 25 }, (_, index) =>
      record({ id: `job-${index + 1}` }),
    );
    tauriClient.listJobs.mockImplementation(({ offset = 0 }) =>
      Promise.resolve(
        offset === 0
          ? page(firstPage, 26, 0, 25, true)
          : page([record({ id: "job-26" })], 26, 25, 25, false),
      ),
    );
    renderDesktopPage();
    await screen.findByRole("button", { name: "Chi tiết job-1" });
    expect(
      screen
        .getByRole("button", { name: "Trang trước" })
        .hasAttribute("disabled"),
    ).toBe(true);

    await user.click(screen.getByRole("button", { name: "Trang kế tiếp" }));
    await screen.findByRole("button", { name: "Chi tiết job-26" });
    expect(tauriClient.listJobs).toHaveBeenLastCalledWith({
      limit: 25,
      offset: 25,
    });
    expect(screen.getByText("Trang 2 / 2 · 26 bản ghi")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Trang kế tiếp" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("opens a keyboard-accessible detail drawer with ordered safe events and focus restore", async () => {
    const user = userEvent.setup();
    tauriClient.getJob.mockResolvedValue(
      detail({
        sub_id: null,
        timeline: [
          event("event-new", "2026-11-21T11:00:00.000Z"),
          event("event-old", "2026-11-21T09:00:00.000Z", {
            event_type: "JOB_CREATED",
            trace_id: null,
          }),
        ],
        timeline_truncated: true,
      }),
    );
    renderDesktopPage();
    const trigger = await screen.findByRole("button", {
      name: "Chi tiết job-1",
    });
    trigger.focus();
    await user.keyboard("{Enter}");

    const dialog = await screen.findByRole("dialog", {
      name: "Chi tiết lịch sử",
    });
    expect(tauriClient.getJob).toHaveBeenCalledWith({ id: "job-1" });
    expect(
      within(dialog).getByText("Dòng thời gian đã được giới hạn"),
    ).toBeTruthy();
    expect(
      within(dialog).getByText("Mã phụ").parentElement?.textContent,
    ).toContain("Không có dữ liệu (bản ghi cũ)");
    expect(within(dialog).queryByText("RAW_LAST_ERROR_SECRET")).toBeNull();
    expect(within(dialog).queryByText("RAW_PAYLOAD_SECRET")).toBeNull();
    expect(within(dialog).queryByText("RAW_EVENT_SECRET")).toBeNull();
    expect(within(dialog).queryByText("RAW_STACK_SECRET")).toBeNull();
    expect(
      within(dialog).getByText("Mã theo dõi: trace-safe-123"),
    ).toBeTruthy();
    const eventNodes = within(dialog).getAllByTestId("history-timeline-event");
    expect(eventNodes[0].textContent).toContain("JOB_CREATED");
    expect(eventNodes[1].textContent).toContain("JOB_STATUS_TRANSITION");

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("retries a detail failure without exposing raw client error text", async () => {
    const user = userEvent.setup();
    tauriClient.getJob
      .mockRejectedValueOnce(new Error("RAW_CLIENT_STACK_SECRET"))
      .mockResolvedValueOnce(detail());
    renderDesktopPage();
    await user.click(
      await screen.findByRole("button", { name: "Chi tiết job-1" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Chi tiết lịch sử",
    });
    await user.click(
      await within(dialog).findByRole("button", {
        name: "Thử tải lại chi tiết",
      }),
    );
    expect(
      await within(dialog).findByText("Dòng thời gian sự kiện"),
    ).toBeTruthy();
    expect(within(dialog).queryByText("RAW_CLIENT_STACK_SECRET")).toBeNull();
  });

  it("exports the current draft filters through the HISTORY API and reports only the filename", async () => {
    const user = userEvent.setup();
    renderDesktopPage();
    await screen.findByRole("button", { name: "Chi tiết job-1" });
    await user.type(screen.getByLabelText("Mã tài khoản nguồn"), "src-1");
    await user.type(screen.getByLabelText("Mã nhóm nguồn"), "group-src");
    await user.type(screen.getByLabelText("Mã phụ"), "sub-42");
    await user.click(screen.getByRole("button", { name: "Xuất CSV" }));

    await waitFor(() => {
      expect(tauriClient.exportActivity).toHaveBeenCalledWith({
        kind: "HISTORY",
        source_account_id: "src-1",
        source_group_id: "group-src",
        sub_id: "sub-42",
      });
    });
    expect(
      await screen.findByText(/Đã xuất 1 bản ghi vào history-2026\.csv/),
    ).toBeTruthy();
    expect(screen.getByTestId("history-status").textContent).not.toContain(
      "/Users/private",
    );
  });

  it("reports a safe export failure without exposing client details", async () => {
    const user = userEvent.setup();
    tauriClient.exportActivity.mockRejectedValue(
      new Error("RAW_EXPORT_PATH_OR_STACK_SECRET"),
    );
    renderDesktopPage();
    await screen.findByRole("button", { name: "Chi tiết job-1" });

    await user.click(screen.getByRole("button", { name: "Xuất CSV" }));

    expect(
      await screen.findByText("Không thể xuất CSV lịch sử. Hãy thử lại."),
    ).toBeTruthy();
    expect(screen.queryByText("RAW_EXPORT_PATH_OR_STACK_SECRET")).toBeNull();
  });

  it("shows an actionable retry state when listing fails", async () => {
    const user = userEvent.setup();
    tauriClient.listJobs
      .mockRejectedValueOnce(new Error("RAW_LIST_ERROR_SECRET"))
      .mockResolvedValueOnce(page([record()]));
    renderDesktopPage();
    expect(await screen.findByText("Không thể tải lịch sử")).toBeTruthy();
    expect(screen.queryByText("RAW_LIST_ERROR_SECRET")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Thử tải lại" }));
    expect(
      await screen.findByRole("button", { name: "Chi tiết job-1" }),
    ).toBeTruthy();
  });

  it("does not query the local database in a browser build", async () => {
    render(<HistoryPage />);
    expect(await screen.findByText("Cần ứng dụng desktop")).toBeTruthy();
    expect(tauriClient.listJobs).not.toHaveBeenCalled();
    expect(screen.queryByText("RAW_PAYLOAD_SECRET")).toBeNull();
  });
});
