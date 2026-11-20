import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createIsoUtcTimestamp } from "@bonbon/contracts";

const { tauriClient } = vi.hoisted(() => ({
  tauriClient: {
    listAccounts: vi.fn(),
    listGroups: vi.fn(),
    syncGroups: vi.fn(),
    setGroupPermission: vi.fn(),
  },
}));

vi.mock("@/lib/tauri-client", () => ({
  tauriClient,
  TauriClientError: class TauriClientError extends Error {
    constructor(appError: { message: string }) {
      super(appError.message);
    }
  },
}));

import { GroupsPage } from "@/pages/groups";
import { TauriClientError } from "@/lib/tauri-client";

const account = {
  id: "mock-account-1",
  channel: "MOCK" as const,
  display_name: "Mock account",
  status: "DISCONNECTED" as const,
  is_test_account: true,
  created_at: "2026-11-18T10:00:00Z",
};

const discoveredGroup = {
  id: "local-group-row-1",
  channel: "MOCK" as const,
  account_id: account.id,
  group_id: "external-group-1",
  group_name: "Community",
  role: "UNAUTHORIZED" as const,
  enabled: false,
};

function renderDesktopGroups() {
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    configurable: true,
    value: {},
  });
  return render(<GroupsPage />);
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  vi.clearAllMocks();
});

describe("GroupsPage", () => {
  it("does not auto-enable discovered groups", async () => {
    const user = userEvent.setup();
    tauriClient.listAccounts.mockResolvedValue([account]);
    tauriClient.listGroups.mockResolvedValue([discoveredGroup]);
    renderDesktopGroups();

    expect(await screen.findByRole("row", { name: /Community/ })).toBeTruthy();
    expect(
      screen.getByText(
        /Nhóm xuất hiện trong danh sách không đồng nghĩa với sự đồng ý/,
      ),
    ).toBeTruthy();
    expect(screen.getAllByText("Chưa cấp quyền")).toHaveLength(2);
    expect(tauriClient.setGroupPermission).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("button", { name: "Chi tiết Community" }),
    );
    expect((screen.getByLabelText("Vai trò") as HTMLSelectElement).value).toBe(
      "UNAUTHORIZED",
    );
    expect(
      (
        screen.getByLabelText(
          "Cho phép ứng dụng sử dụng nhóm theo vai trò này",
        ) as HTMLInputElement
      ).checked,
    ).toBe(false);
  });

  it("requires a justification and an explicit save before granting a source role", async () => {
    const user = userEvent.setup();
    const authorizedGroup = {
      ...discoveredGroup,
      role: "SOURCE" as const,
      enabled: true,
      authorized_at: "2026-11-18T10:05:00Z",
      expires_at: "2030-01-01T12:00:00Z",
      source_access_reason: null,
      notes: "The group owner approved source intake",
    };
    tauriClient.listAccounts.mockResolvedValue([account]);
    tauriClient.listGroups.mockResolvedValue([discoveredGroup]);
    tauriClient.setGroupPermission.mockResolvedValue(authorizedGroup);
    renderDesktopGroups();

    await screen.findByRole("row", { name: /Community/ });
    await user.click(
      screen.getByRole("button", { name: "Chi tiết Community" }),
    );
    await user.selectOptions(screen.getByLabelText("Vai trò"), "SOURCE");
    const saveButton = screen.getByRole("button", { name: "Lưu quyền" });
    expect((saveButton as HTMLButtonElement).disabled).toBe(true);
    expect(
      (
        screen.getByLabelText(
          "Cho phép ứng dụng sử dụng nhóm theo vai trò này",
        ) as HTMLInputElement
      ).disabled,
    ).toBe(true);

    await user.type(
      screen.getByLabelText("Lý do cấp quyền"),
      "The group owner approved source intake",
    );
    expect((saveButton as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Hạn đồng ý nguồn"), {
      target: { value: "2030-01-01T12:00" },
    });
    await user.click(
      screen.getByLabelText("Cho phép ứng dụng sử dụng nhóm theo vai trò này"),
    );
    await user.click(saveButton);

    await waitFor(() =>
      expect(tauriClient.setGroupPermission).toHaveBeenCalledWith({
        account_id: account.id,
        group_id: "external-group-1",
        role: "SOURCE",
        enabled: true,
        notes: "The group owner approved source intake",
        expires_at: new Date("2030-01-01T12:00").toISOString(),
      }),
    );
    expect(
      await screen.findByText("Đã lưu quyền cho nhóm Community."),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("dialog")).getByText("Đang được phép sử dụng"),
    ).toBeTruthy();
    expect(screen.getByText(/Vai trò được cấp lúc:/)).toBeTruthy();
  });

  it("shows the stable blocked reason when source consent has expired", async () => {
    const user = userEvent.setup();
    const expiredGroup = {
      ...discoveredGroup,
      role: "SOURCE" as const,
      enabled: true,
      authorized_at: "2026-11-18T10:05:00Z",
      expires_at: "2026-11-19T10:05:00Z",
      source_access_reason: "SOURCE_CONSENT_EXPIRED" as const,
      notes: "The group owner approved source intake",
    };
    tauriClient.listAccounts.mockResolvedValue([account]);
    tauriClient.listGroups.mockResolvedValue([expiredGroup]);
    renderDesktopGroups();

    expect(
      await screen.findByText(
        "Quyền nhận tin nguồn đang bị chặn: Đồng ý nhận tin nguồn đã hết hạn.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Nguồn đang bị chặn")).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: "Chi tiết Community" }),
    );
    expect(
      (
        screen.getByLabelText(
          "Cho phép ứng dụng sử dụng nhóm theo vai trò này",
        ) as HTMLInputElement
      ).checked,
    ).toBe(false);
  });

  it("does not save a source role with an expired consent deadline", async () => {
    const user = userEvent.setup();
    tauriClient.listAccounts.mockResolvedValue([account]);
    tauriClient.listGroups.mockResolvedValue([discoveredGroup]);
    renderDesktopGroups();

    await screen.findByRole("row", { name: /Community/ });
    await user.click(
      screen.getByRole("button", { name: "Chi tiết Community" }),
    );
    await user.selectOptions(screen.getByLabelText("Vai trò"), "SOURCE");
    await user.type(
      screen.getByLabelText("Lý do cấp quyền"),
      "The group owner approved source intake",
    );
    fireEvent.change(screen.getByLabelText("Hạn đồng ý nguồn"), {
      target: { value: "2000-01-01T12:00" },
    });
    await user.click(screen.getByRole("button", { name: "Lưu quyền" }));

    expect(
      await screen.findByText(
        "Thời điểm hết hạn đồng ý nguồn phải nằm trong tương lai.",
      ),
    ).toBeTruthy();
    expect(tauriClient.setGroupPermission).not.toHaveBeenCalled();
  });

  it("shows connector unavailability without replacing the saved group list", async () => {
    const user = userEvent.setup();
    tauriClient.listAccounts.mockResolvedValue([account]);
    tauriClient.listGroups.mockResolvedValue([discoveredGroup]);
    tauriClient.syncGroups.mockRejectedValue(
      new TauriClientError({
        code: "CONNECTOR_UNAVAILABLE",
        message:
          "Đồng bộ nhóm chưa khả dụng vì connector chưa được triển khai.",
        retryable: true,
        timestamp: createIsoUtcTimestamp(new Date("2026-11-18T10:00:00Z")),
      }),
    );
    renderDesktopGroups();

    await screen.findByRole("row", { name: /Community/ });
    await user.click(screen.getByRole("button", { name: "Làm mới nhóm" }));

    expect(
      await screen.findByText(
        "Đồng bộ nhóm chưa khả dụng vì connector chưa được triển khai.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("row", { name: /Community/ })).toBeTruthy();
    expect(tauriClient.listGroups).toHaveBeenCalledTimes(1);
  });

  it("ignores a stale sync result after switching accounts", async () => {
    const user = userEvent.setup();
    const accountB = {
      ...account,
      id: "mock-account-2",
      display_name: "Mock account B",
    };
    const groupB = {
      ...discoveredGroup,
      id: "local-group-row-2",
      account_id: accountB.id,
      group_id: "external-group-2",
      group_name: "Account B group",
    };
    let resolveSync: (groups: (typeof discoveredGroup)[]) => void = () =>
      undefined;
    tauriClient.listAccounts.mockResolvedValue([account, accountB]);
    tauriClient.listGroups
      .mockResolvedValueOnce([discoveredGroup])
      .mockResolvedValueOnce([groupB]);
    tauriClient.syncGroups.mockReturnValue(
      new Promise((resolve) => {
        resolveSync = resolve;
      }),
    );
    renderDesktopGroups();

    expect(await screen.findByRole("row", { name: /Community/ })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Làm mới nhóm" }));
    await waitFor(() =>
      expect(tauriClient.syncGroups).toHaveBeenCalledWith({
        account_id: account.id,
      }),
    );

    await user.selectOptions(screen.getByLabelText("Tài khoản"), accountB.id);
    expect(
      await screen.findByRole("row", { name: /Account B group/ }),
    ).toBeTruthy();

    await act(async () => resolveSync([discoveredGroup]));

    expect(screen.getByRole("row", { name: /Account B group/ })).toBeTruthy();
    expect(screen.queryByRole("row", { name: /Community/ })).toBeNull();
    expect(screen.queryByText(/Đã cập nhật danh sách nhóm/)).toBeNull();
  });

  it("filters rows by group text and source/destination role", async () => {
    const user = userEvent.setup();
    const destinationGroup = {
      ...discoveredGroup,
      id: "local-group-row-2",
      group_id: "external-group-2",
      group_name: "Family Chat",
      role: "DESTINATION" as const,
      enabled: false,
      notes: "Destination explicitly selected by the operator",
    };
    tauriClient.listAccounts.mockResolvedValue([account]);
    tauriClient.listGroups.mockResolvedValue([
      discoveredGroup,
      destinationGroup,
    ]);
    renderDesktopGroups();

    expect(await screen.findByRole("row", { name: /Community/ })).toBeTruthy();
    expect(screen.getByRole("row", { name: /Family Chat/ })).toBeTruthy();

    const search = screen.getByRole("searchbox", { name: "Tìm nhóm" });
    await user.type(search, "đích");

    expect(screen.getByRole("row", { name: /Family Chat/ })).toBeTruthy();
    expect(screen.queryByRole("row", { name: /Community/ })).toBeNull();
  });

  it("opens the details drawer from the keyboard and restores focus on Escape", async () => {
    tauriClient.listAccounts.mockResolvedValue([account]);
    tauriClient.listGroups.mockResolvedValue([discoveredGroup]);
    renderDesktopGroups();

    const trigger = await screen.findByRole("button", {
      name: "Chi tiết Community",
    });
    trigger.focus();
    await userEvent.keyboard("{Enter}");
    expect(
      await screen.findByRole("dialog", { name: "Community" }),
    ).toBeTruthy();

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  it("saves an explicit destination role and supports permission revocation", async () => {
    const user = userEvent.setup();
    const destinationGroup = {
      ...discoveredGroup,
      role: "DESTINATION" as const,
      enabled: true,
      authorized_at: "2026-11-18T10:05:00Z",
      notes: "Destination explicitly selected by the operator",
    };
    tauriClient.listAccounts.mockResolvedValue([account]);
    tauriClient.listGroups.mockResolvedValue([discoveredGroup]);
    tauriClient.setGroupPermission
      .mockResolvedValueOnce(destinationGroup)
      .mockResolvedValueOnce(discoveredGroup);
    renderDesktopGroups();

    await screen.findByRole("row", { name: /Community/ });
    await user.click(
      screen.getByRole("button", { name: "Chi tiết Community" }),
    );
    await user.selectOptions(screen.getByLabelText("Vai trò"), "DESTINATION");
    await user.type(
      screen.getByLabelText("Lý do cấp quyền"),
      "Destination explicitly selected by the operator",
    );
    await user.click(
      screen.getByLabelText("Cho phép ứng dụng sử dụng nhóm theo vai trò này"),
    );
    await user.click(screen.getByRole("button", { name: "Lưu quyền" }));

    await waitFor(() =>
      expect(tauriClient.setGroupPermission).toHaveBeenNthCalledWith(1, {
        account_id: account.id,
        group_id: "external-group-1",
        role: "DESTINATION",
        enabled: true,
        notes: "Destination explicitly selected by the operator",
        expires_at: undefined,
      }),
    );
    await user.click(screen.getByRole("button", { name: "Đóng" }));
    expect(
      screen.getByRole("row", { name: /Community.*Đang được phép sử dụng/ }),
    ).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: "Chi tiết Community" }),
    );
    await user.selectOptions(screen.getByLabelText("Vai trò"), "UNAUTHORIZED");
    await user.click(screen.getByRole("button", { name: "Thu hồi quyền" }));
    await waitFor(() =>
      expect(tauriClient.setGroupPermission).toHaveBeenNthCalledWith(2, {
        account_id: account.id,
        group_id: "external-group-1",
        role: "UNAUTHORIZED",
        enabled: false,
        notes: undefined,
        expires_at: undefined,
      }),
    );
    await user.click(screen.getByRole("button", { name: "Đóng" }));
    expect(
      screen.getByRole("row", { name: /Community.*Chưa cấp quyền/ }),
    ).toBeTruthy();
  });

  it("shows loading, empty, and retryable group-load error states", async () => {
    let resolveAccounts: (result: (typeof account)[]) => void = () => undefined;
    tauriClient.listAccounts.mockReturnValue(
      new Promise((resolve) => {
        resolveAccounts = resolve;
      }),
    );
    renderDesktopGroups();

    expect(
      screen.getByRole("status", {
        name: "Đang tải tài khoản và danh sách nhóm",
      }),
    ).toBeTruthy();

    tauriClient.listGroups
      .mockRejectedValueOnce(
        new TauriClientError({
          code: "DATABASE_ERROR",
          message: "Không thể đọc danh sách nhóm cục bộ.",
          retryable: true,
          timestamp: createIsoUtcTimestamp(new Date("2026-11-18T10:00:00Z")),
        }),
      )
      .mockResolvedValueOnce([]);
    await act(async () => resolveAccounts([account]));

    expect(
      await screen.findByText("Không thể đọc danh sách nhóm cục bộ."),
    ).toBeTruthy();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Thử tải lại" }));
    expect(await screen.findByText("Chưa có nhóm được lưu")).toBeTruthy();
  });

  it("does not show sample groups or query local commands outside the desktop app", () => {
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    render(<GroupsPage />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Nhóm và quyền" }),
    ).toBeTruthy();
    expect(screen.getByText("Cần ứng dụng desktop")).toBeTruthy();
    expect(screen.getByText(/không dùng dữ liệu mẫu/)).toBeTruthy();
    expect(tauriClient.listAccounts).not.toHaveBeenCalled();
    expect(tauriClient.listGroups).not.toHaveBeenCalled();
  });
});
