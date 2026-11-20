import {
  cleanup,
  fireEvent,
  render,
  screen,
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
    tauriClient.listAccounts.mockResolvedValue([account]);
    tauriClient.listGroups.mockResolvedValue([discoveredGroup]);
    renderDesktopGroups();

    expect(
      await screen.findByRole("heading", { level: 2, name: "Community" }),
    ).toBeTruthy();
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
    expect(screen.getAllByText("Chưa cấp quyền")).toHaveLength(2);
    expect(tauriClient.setGroupPermission).not.toHaveBeenCalled();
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

    await screen.findByRole("heading", { level: 2, name: "Community" });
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
    expect(screen.getByText("Đang được phép sử dụng")).toBeTruthy();
    expect(screen.getByText(/Vai trò được cấp lúc:/)).toBeTruthy();
  });

  it("shows the stable blocked reason when source consent has expired", async () => {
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
        "Nguồn bị chặn: Đồng ý nhận tin nguồn đã hết hạn.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Nguồn đang bị chặn")).toBeTruthy();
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

    await screen.findByRole("heading", { level: 2, name: "Community" });
    await user.click(screen.getByRole("button", { name: "Làm mới nhóm" }));

    expect(
      await screen.findByText(
        "Đồng bộ nhóm chưa khả dụng vì connector chưa được triển khai.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("heading", { level: 2, name: "Community" }),
    ).toBeTruthy();
    expect(tauriClient.listGroups).toHaveBeenCalledTimes(1);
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
