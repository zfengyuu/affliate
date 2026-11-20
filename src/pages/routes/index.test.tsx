import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  ChannelType,
  RouteMode,
  type DryRunResultDto,
  type GroupPermission,
  type IsoUtcTimestamp,
  type RouteRule,
} from "@bonbon/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

const { tauriClient } = vi.hoisted(() => ({
  tauriClient: {
    listRoutes: vi.fn(),
    listGroups: vi.fn(),
    saveRoute: vi.fn(),
    deleteRoute: vi.fn(),
    dryRunRoute: vi.fn(),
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

import { RoutesPage } from "@/pages/routes";

const timestamp = "2026-11-20T10:00:00.000Z" as IsoUtcTimestamp;
const future = "2099-01-01T00:00:00.000Z" as IsoUtcTimestamp;

const sourcePermission: GroupPermission = {
  id: "permission-source",
  channel: ChannelType.MOCK,
  account_id: "account-a",
  group_id: "source-group",
  group_name: "Source community",
  role: "SOURCE",
  enabled: true,
  authorized_at: timestamp,
  expires_at: future,
  notes: "Owner approved source intake",
};

const destinationPermission: GroupPermission = {
  id: "permission-destination",
  channel: ChannelType.MOCK,
  account_id: "account-a",
  group_id: "destination-group",
  group_name: "Destination community",
  role: "DESTINATION",
  enabled: true,
  authorized_at: timestamp,
  notes: "Owner approved destination use",
};

const bidirectionalPermission: GroupPermission = {
  id: "permission-reply",
  channel: ChannelType.MOCK,
  account_id: "account-b",
  group_id: "reply-group",
  group_name: "Reply community",
  role: "BIDIRECTIONAL",
  enabled: true,
  authorized_at: timestamp,
  expires_at: future,
  notes: "Owner approved both directions",
};

const republishRoute: RouteRule = {
  id: "route-republish",
  name: "Mode A republish",
  source_channel: ChannelType.MOCK,
  source_group_id: sourcePermission.group_id,
  destination_channel: ChannelType.MOCK,
  destination_group_id: destinationPermission.group_id,
  mode: RouteMode.CROSS_GROUP_REPUBLISH,
  enabled: false,
  requires_approval: true,
  send_pacing_seconds: 5,
  max_posts_per_hour: 20,
  keyword_filters: ["coupon"],
  created_at: timestamp,
  updated_at: timestamp,
};

const replyRoute: RouteRule = {
  ...republishRoute,
  id: "route-reply",
  name: "Mode B reply",
  source_group_id: bidirectionalPermission.group_id,
  destination_group_id: bidirectionalPermission.group_id,
  mode: RouteMode.IN_GROUP_REPLY,
};

const groups = [
  sourcePermission,
  destinationPermission,
  bidirectionalPermission,
];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

function renderDesktopRoutes() {
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    configurable: true,
    value: {},
  });
  return render(<RoutesPage />);
}

function mockBase(routes: RouteRule[] = []) {
  tauriClient.listRoutes.mockResolvedValue(routes);
  tauriClient.listGroups.mockResolvedValue(groups);
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  vi.resetAllMocks();
});

describe("RoutesPage", () => {
  it("does not call the local route API outside the Tauri desktop app", () => {
    render(<RoutesPage />);

    expect(screen.getByText("Cần ứng dụng desktop")).toBeTruthy();
    expect(tauriClient.listRoutes).not.toHaveBeenCalled();
    expect(tauriClient.listGroups).not.toHaveBeenCalled();
  });

  it("shows persisted routes and an honest empty state", async () => {
    mockBase([republishRoute, replyRoute]);
    renderDesktopRoutes();

    expect(
      await screen.findByRole("row", { name: /Mode A republish/ }),
    ).toBeTruthy();
    expect(screen.getByRole("row", { name: /Mode B reply/ })).toBeTruthy();

    cleanup();
    tauriClient.listRoutes.mockResolvedValueOnce([]);
    renderDesktopRoutes();
    expect(await screen.findByText("Chưa có quy tắc")).toBeTruthy();
  });

  it("requires a name, source and destination before the wizard can advance", async () => {
    const user = userEvent.setup();
    mockBase();
    renderDesktopRoutes();

    await user.click(
      await screen.findByRole("button", { name: "Tạo quy tắc" }),
    );
    await user.type(screen.getByLabelText("Tên quy tắc"), "Campaign route");
    await user.click(screen.getByRole("button", { name: "Tiếp tục xem lại" }));

    expect(screen.getByRole("alert").textContent).toContain("Chọn nhóm nguồn");
    expect(tauriClient.saveRoute).not.toHaveBeenCalled();
  });

  it.each([
    [
      "Mode A",
      RouteMode.CROSS_GROUP_REPUBLISH,
      sourcePermission,
      destinationPermission,
      republishRoute,
    ],
    [
      "Mode B",
      RouteMode.IN_GROUP_REPLY,
      bidirectionalPermission,
      bidirectionalPermission,
      replyRoute,
    ],
  ])(
    "validates and saves %s fixtures with explicit endpoints",
    async (_label, mode, source, destination, savedRoute) => {
      const user = userEvent.setup();
      mockBase();
      tauriClient.saveRoute.mockResolvedValue(savedRoute);
      renderDesktopRoutes();

      await user.click(
        await screen.findByRole("button", { name: "Tạo quy tắc" }),
      );
      await user.type(screen.getByLabelText("Tên quy tắc"), "Fixture route");
      await user.selectOptions(screen.getByLabelText("Chế độ"), mode);
      await user.selectOptions(screen.getByLabelText("Nhóm nguồn"), source.id);
      if (mode === RouteMode.CROSS_GROUP_REPUBLISH) {
        await user.selectOptions(
          screen.getByLabelText("Nhóm đích"),
          destination.id,
        );
      } else {
        expect(
          screen.getByLabelText("Nhóm đích").getAttribute("disabled"),
        ).not.toBeNull();
      }
      await user.type(screen.getByLabelText("Từ khóa bắt buộc"), "coupon");
      expect(
        screen.getByText(/Mọi từ khóa phải xuất hiện trong nội dung mẫu/),
      ).toBeTruthy();
      await user.click(
        screen.getByRole("button", { name: "Tiếp tục xem lại" }),
      );

      expect(
        screen.getByRole("heading", { name: "Kiểm tra quy tắc" }),
      ).toBeTruthy();
      await user.click(screen.getByRole("button", { name: "Lưu quy tắc" }));

      await waitFor(() =>
        expect(tauriClient.saveRoute).toHaveBeenCalledWith(
          expect.objectContaining({
            name: "Fixture route",
            source_channel: ChannelType.MOCK,
            source_group_id: source.group_id,
            destination_channel: ChannelType.MOCK,
            destination_group_id: destination.group_id,
            mode,
            enabled: false,
            requires_approval: true,
            keyword_filters: ["coupon"],
          }),
        ),
      );
      expect(screen.getByRole("status").textContent).toContain(
        "Đã lưu quy tắc",
      );
    },
  );

  it("rejects a same-endpoint Mode A rule without calling save", async () => {
    const user = userEvent.setup();
    mockBase();
    renderDesktopRoutes();

    await user.click(
      await screen.findByRole("button", { name: "Tạo quy tắc" }),
    );
    await user.type(screen.getByLabelText("Tên quy tắc"), "Invalid route");
    await user.selectOptions(
      screen.getByLabelText("Chế độ"),
      RouteMode.CROSS_GROUP_REPUBLISH,
    );
    await user.selectOptions(
      screen.getByLabelText("Nhóm nguồn"),
      bidirectionalPermission.id,
    );
    await user.selectOptions(
      screen.getByLabelText("Nhóm đích"),
      bidirectionalPermission.id,
    );
    await user.click(screen.getByRole("button", { name: "Tiếp tục xem lại" }));

    expect(screen.getByRole("alert").textContent).toContain(
      "không được trùng nhau",
    );
    expect(tauriClient.saveRoute).not.toHaveBeenCalled();
  });

  it("explains dry-run inclusion and exclusion from Mode A/B fixtures", async () => {
    const user = userEvent.setup();
    mockBase([republishRoute, replyRoute]);
    const included: DryRunResultDto = {
      matched: true,
      reason: "[WOULD_QUEUE] Nội dung khớp trong mô phỏng.",
      parsed_urls: ["https://example.invalid/item"],
      output_caption_preview: "Coupon sample",
      would_queue: true,
    };
    const excluded: DryRunResultDto = {
      matched: false,
      reason: "[KEYWORD_FILTER_MISMATCH] Nội dung thiếu coupon.",
      parsed_urls: [],
      would_queue: false,
    };
    tauriClient.dryRunRoute
      .mockResolvedValueOnce(included)
      .mockResolvedValueOnce(excluded);
    renderDesktopRoutes();

    await user.click(
      await screen.findByRole("button", { name: "Chạy thử Mode A republish" }),
    );
    await user.type(screen.getByLabelText("Nội dung mẫu"), "coupon item");
    await user.click(screen.getByRole("button", { name: "Chạy thử" }));
    expect(
      await screen.findByText(
        "Bao gồm: nội dung khớp; mô phỏng cho biết có thể đưa vào hàng chờ.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(/\[WOULD_QUEUE\] Nội dung khớp trong mô phỏng/),
    ).toBeTruthy();
    expect(tauriClient.dryRunRoute).toHaveBeenNthCalledWith(1, {
      route_id: republishRoute.id,
      sample_text: "coupon item",
    });

    await user.click(screen.getByRole("button", { name: "Đóng" }));
    await user.click(
      screen.getByRole("button", { name: "Chạy thử Mode B reply" }),
    );
    await user.type(screen.getByLabelText("Nội dung mẫu"), "no matching term");
    await user.click(screen.getByRole("button", { name: "Chạy thử" }));

    expect(
      await screen.findByText(
        "Loại trừ: nội dung không đủ điều kiện cho quy tắc này.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(/\[KEYWORD_FILTER_MISMATCH\] Nội dung thiếu coupon/),
    ).toBeTruthy();
    expect(tauriClient.dryRunRoute).toHaveBeenNthCalledWith(2, {
      route_id: replyRoute.id,
      sample_text: "no matching term",
    });
  });

  it("ignores a late successful dry-run after another route is opened", async () => {
    const user = userEvent.setup();
    mockBase([republishRoute, replyRoute]);
    const firstRequest = deferred<DryRunResultDto>();
    tauriClient.dryRunRoute
      .mockReturnValueOnce(firstRequest.promise)
      .mockResolvedValueOnce({
        matched: false,
        reason: "Route B current result.",
        parsed_urls: [],
        would_queue: false,
      });
    renderDesktopRoutes();

    await user.click(
      await screen.findByRole("button", { name: "Chạy thử Mode A republish" }),
    );
    await user.type(screen.getByLabelText("Nội dung mẫu"), "Route A sample");
    await user.click(screen.getByRole("button", { name: "Chạy thử" }));
    await waitFor(() =>
      expect(tauriClient.dryRunRoute).toHaveBeenCalledTimes(1),
    );
    await user.click(screen.getByRole("button", { name: "Đóng" }));

    await user.click(
      screen.getByRole("button", { name: "Chạy thử Mode B reply" }),
    );
    await user.type(screen.getByLabelText("Nội dung mẫu"), "Route B sample");
    await user.click(screen.getByRole("button", { name: "Chạy thử" }));
    expect(await screen.findByText(/Route B current result/)).toBeTruthy();

    await act(async () => {
      firstRequest.resolve({
        matched: true,
        reason: "Route A stale result.",
        parsed_urls: [],
        would_queue: true,
      });
      await firstRequest.promise;
    });

    expect(screen.getByText(/Route B current result/)).toBeTruthy();
    expect(screen.queryByText(/Route A stale result/)).toBeNull();
    expect(screen.getByRole("button", { name: "Chạy thử" }).textContent).toBe(
      "Chạy thử",
    );
  });

  it("ignores a late dry-run error after its dialog is closed", async () => {
    const user = userEvent.setup();
    mockBase([republishRoute]);
    const firstRequest = deferred<DryRunResultDto>();
    tauriClient.dryRunRoute.mockReturnValueOnce(firstRequest.promise);
    renderDesktopRoutes();

    await user.click(
      await screen.findByRole("button", { name: "Chạy thử Mode A republish" }),
    );
    await user.type(screen.getByLabelText("Nội dung mẫu"), "Route A sample");
    await user.click(screen.getByRole("button", { name: "Chạy thử" }));
    await waitFor(() =>
      expect(tauriClient.dryRunRoute).toHaveBeenCalledTimes(1),
    );
    await user.click(screen.getByRole("button", { name: "Đóng" }));

    await act(async () => {
      firstRequest.reject(new Error("Stale route failure"));
      try {
        await firstRequest.promise;
      } catch {
        // The request is deliberately rejected after the dialog closes.
      }
    });

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/Stale route failure/)).toBeNull();
  });

  it("discards duplicate endpoint choices across accounts", async () => {
    const duplicateSource = {
      ...sourcePermission,
      id: "permission-source-account-b",
      account_id: "account-b",
    };
    mockBase();
    tauriClient.listGroups.mockResolvedValue([...groups, duplicateSource]);
    const user = userEvent.setup();
    renderDesktopRoutes();

    await user.click(
      await screen.findByRole("button", { name: "Tạo quy tắc" }),
    );
    expect(
      screen.getByText(/Một số nhóm bị ẩn để chặn định tuyến mơ hồ/),
    ).toBeTruthy();
    expect(
      screen.queryByRole("option", { name: /Source community/ }),
    ).toBeNull();
  });
});
