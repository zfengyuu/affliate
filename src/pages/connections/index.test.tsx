import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelAccount } from "@bonbon/contracts";

const { connectionApi } = vi.hoisted(() => ({
  connectionApi: {
    listAccounts: vi.fn(),
    createZaloPersonalTestAccount: vi.fn(),
    getState: vi.fn(),
    startLogin: vi.fn(),
    startListening: vi.fn(),
    reconnect: vi.fn(),
    disconnect: vi.fn(),
    getEphemeralQr: vi.fn(),
    logoutAccount: vi.fn(),
  },
}));

vi.mock("@/pages/connections/connection-api", () => ({
  connectionApi,
  ConnectionApiError: class ConnectionApiError extends Error {},
}));

import { ConnectionsPage } from "@/pages/connections";
import { QrDialog } from "@/components/connections/qr-dialog";

const account: ChannelAccount = {
  id: "mock-account-1",
  channel: "MOCK",
  display_name: "Tài khoản mô phỏng",
  status: "DISCONNECTED",
  is_test_account: true,
  created_at: "2026-11-20T01:00:00.000Z" as ChannelAccount["created_at"],
};

function snapshot(
  state: "DISCONNECTED" | "QR_WAIT" | "CONNECTED" | "LISTENING" | "DEGRADED",
): Record<string, unknown> {
  const connected = state === "CONNECTED" || state === "LISTENING";
  return {
    schemaVersion: 1,
    accountId: account.id,
    channel: account.channel,
    state,
    connected,
    listening: state === "LISTENING",
    attempt: 0,
    retryLimit: 3,
    qrExpiresAt: null,
    lastError: null,
    updatedAt: new Date().toISOString(),
  };
}

function renderDesktopPage() {
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    configurable: true,
    value: {},
  });
  return render(<ConnectionsPage />);
}

beforeEach(() => {
  connectionApi.listAccounts.mockResolvedValue([account]);
  connectionApi.createZaloPersonalTestAccount.mockResolvedValue(account);
  connectionApi.getState.mockResolvedValue(snapshot("DISCONNECTED"));
  connectionApi.startLogin.mockResolvedValue(snapshot("QR_WAIT"));
  connectionApi.startListening.mockResolvedValue(snapshot("LISTENING"));
  connectionApi.reconnect.mockResolvedValue(snapshot("CONNECTED"));
  connectionApi.disconnect.mockResolvedValue(snapshot("DISCONNECTED"));
  connectionApi.getEphemeralQr.mockResolvedValue({ expiresInSeconds: 30 });
  connectionApi.logoutAccount.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  vi.clearAllMocks();
});

describe("ConnectionsPage", () => {
  it("requires an explicit numeric Zalo user ID when creating a test profile", async () => {
    renderDesktopPage();
    const user = userEvent.setup();
    const create = screen.getByRole("button", {
      name: "Thêm tài khoản Zalo thử nghiệm",
    });
    const identity = screen.getByLabelText("Mã người dùng Zalo thử nghiệm");
    expect(create).toHaveProperty("disabled", true);
    await user.type(identity, "not-an-id");
    expect(create).toHaveProperty("disabled", true);
    await user.clear(identity);
    await user.type(identity, "123456789");
    await user.click(create);
    await waitFor(() =>
      expect(connectionApi.createZaloPersonalTestAccount).toHaveBeenCalledWith(
        expect.stringContaining("Zalo cá nhân thử nghiệm"),
        "123456789",
      ),
    );
    await waitFor(() => expect(identity).toHaveProperty("value", ""));
  });

  it("does not read accounts or call the connector outside the desktop app", () => {
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    render(<ConnectionsPage />);

    expect(
      screen.getByRole("heading", { level: 2, name: "Cần ứng dụng desktop" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("checkbox", { name: /Tôi xác nhận tài khoản/ }),
    ).toBeNull();
    expect(screen.getByText("Bot Telegram mẫu")).toBeTruthy();
    expect(screen.getByText(/Dữ liệu mô phỏng/)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Bắt đầu kết nối" }),
    ).toBeNull();
    expect(connectionApi.listAccounts).not.toHaveBeenCalled();
    expect(connectionApi.startLogin).not.toHaveBeenCalled();
  });

  it("requires a keyboard-accessible permission acknowledgement before connecting", async () => {
    const user = userEvent.setup();
    renderDesktopPage();
    const connect = await screen.findByRole("button", {
      name: "Bắt đầu kết nối",
    });
    const permission = screen.getByRole("checkbox", {
      name: /Tôi xác nhận tài khoản thuộc về tôi/,
    }) as HTMLInputElement;

    expect(connect).toHaveProperty("disabled", true);
    permission.focus();
    await user.keyboard(" ");
    expect(permission.checked).toBe(true);

    connect.focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(connectionApi.startLogin).toHaveBeenCalledWith({
      account_id: account.id,
      channel: account.channel,
    });
    expect(connectionApi.getEphemeralQr).toHaveBeenCalledWith(account.id);
    expect(screen.getByText("Mã QR mô phỏng")).toBeTruthy();
  });

  it("requires the permission acknowledgement before opening saved QR or reconnecting", async () => {
    const user = userEvent.setup();
    connectionApi.getState.mockResolvedValue(snapshot("QR_WAIT"));
    renderDesktopPage();

    const openQr = await screen.findByRole("button", {
      name: "Mở mã ghép nối",
    });
    expect(openQr).toHaveProperty("disabled", true);
    await user.click(
      screen.getByRole("checkbox", {
        name: /Tôi xác nhận tài khoản thuộc về tôi/,
      }),
    );
    expect(openQr).toHaveProperty("disabled", false);
    await user.click(openQr);
    expect(await screen.findByRole("dialog")).toBeTruthy();

    cleanup();
    connectionApi.getState.mockResolvedValue(snapshot("DEGRADED"));
    renderDesktopPage();
    const reconnect = await screen.findByRole("button", {
      name: "Thử kết nối lại",
    });
    expect(reconnect).toHaveProperty("disabled", true);
    await user.click(
      screen.getByRole("checkbox", {
        name: /Tôi xác nhận tài khoản thuộc về tôi/,
      }),
    );
    expect(reconnect).toHaveProperty("disabled", false);
  });

  it("refreshes an ephemeral QR, expires old previews, and never renders its payload", async () => {
    const user = userEvent.setup();
    const privatePayload = "private-qr-session-value";
    connectionApi.getEphemeralQr
      .mockResolvedValueOnce({
        expiresInSeconds: 30,
        qr_payload: privatePayload,
      })
      .mockResolvedValueOnce({
        expiresInSeconds: 45,
        qr_payload: privatePayload,
      });
    renderDesktopPage();

    const permission = await screen.findByRole("checkbox", {
      name: /Tôi xác nhận tài khoản thuộc về tôi/,
    });
    await user.click(permission);
    await user.click(
      await screen.findByRole("button", { name: "Bắt đầu kết nối" }),
    );
    const dialog = await screen.findByRole("dialog");
    const previewName = "Mã QR mô phỏng; không thể quét để đăng nhập";
    const initialPattern = screen
      .getByRole("img", { name: previewName })
      .querySelector("svg")?.innerHTML;

    expect(dialog.textContent).not.toContain(privatePayload);
    expect(document.body.textContent).not.toContain(privatePayload);
    await user.click(screen.getByRole("button", { name: "Làm mới mã QR" }));
    await waitFor(() =>
      expect(connectionApi.getEphemeralQr).toHaveBeenCalledTimes(2),
    );
    const refreshedPattern = screen
      .getByRole("img", { name: previewName })
      .querySelector("svg")?.innerHTML;
    expect(refreshedPattern).not.toBe(initialPattern);
    expect(screen.getByText(/^Còn 0:/)).toBeTruthy();
  });

  it("shows updated listener state and supports one-click disconnect plus session deletion", async () => {
    const user = userEvent.setup();
    connectionApi.listAccounts.mockResolvedValue([
      { ...account, status: "ONLINE" },
    ]);
    connectionApi.getState.mockResolvedValue(snapshot("LISTENING"));
    renderDesktopPage();

    expect(
      (await screen.findAllByText("Đang lắng nghe")).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getByRole("button", { name: "Ngắt kết nối & xóa phiên" }),
    ).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: "Ngắt kết nối & xóa phiên" }),
    );

    await waitFor(() =>
      expect(connectionApi.logoutAccount).toHaveBeenCalledWith(account.id),
    );
    expect((await screen.findAllByText("Ngắt kết nối")).length).toBeGreaterThan(
      0,
    );
    expect(screen.getByRole("status").textContent).toContain(
      "Đã ngắt kết nối và xóa phiên cục bộ.",
    );
  });

  it("keeps session deletion available when the live runtime resets but saved account status is online", async () => {
    const user = userEvent.setup();
    connectionApi.listAccounts.mockResolvedValue([
      { ...account, status: "ONLINE" },
    ]);
    connectionApi.getState.mockResolvedValue(snapshot("DISCONNECTED"));
    renderDesktopPage();

    await screen.findByRole("heading", {
      level: 2,
      name: account.display_name,
    });
    const deleteSession = screen.getByRole("button", {
      name: "Ngắt kết nối & xóa phiên",
    });
    await user.click(deleteSession);

    await waitFor(() =>
      expect(connectionApi.logoutAccount).toHaveBeenCalledWith(account.id),
    );
  });

  it("shows a safe error while keeping the last account record after refresh fails", async () => {
    const user = userEvent.setup();
    renderDesktopPage();
    await screen.findByRole("heading", {
      level: 2,
      name: account.display_name,
    });
    connectionApi.listAccounts.mockRejectedValue(
      new Error("session secret should be hidden"),
    );

    await user.click(
      screen.getByRole("button", { name: "Làm mới trạng thái" }),
    );

    expect(
      await screen.findByText(
        "Không thể hoàn tất thao tác kết nối. Hãy thử lại.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("heading", { level: 2, name: account.display_name }),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain(
      "session secret should be hidden",
    );
  });

  it("removes the expired QR preview and exposes a refresh action", () => {
    render(
      <QrDialog
        error=""
        loading={false}
        onOpenChange={() => undefined}
        onRefresh={() => undefined}
        open
        refreshing={false}
        session={{
          accountId: account.id,
          accountName: account.display_name,
          expiresAt: Date.now() - 1_000,
          generation: 1,
        }}
      />,
    );

    expect(screen.getByText("Mã ghép nối đã hết hạn")).toBeTruthy();
    expect(screen.queryByRole("img", { name: /Mã QR mô phỏng/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Làm mới mã QR" })).toBeTruthy();
  });

  it("refreshes connection state and records a state transition", async () => {
    const user = userEvent.setup();
    renderDesktopPage();
    await screen.findByRole("heading", {
      level: 2,
      name: account.display_name,
    });
    connectionApi.getState.mockResolvedValue(snapshot("LISTENING"));

    await user.click(
      screen.getByRole("button", { name: "Làm mới trạng thái" }),
    );

    await waitFor(() => {
      expect(screen.getAllByText("Đang lắng nghe").length).toBeGreaterThan(0);
      expect(screen.getByRole("status").textContent).toContain(
        "Đã làm mới trạng thái các kết nối.",
      );
    });
  });

  it("does not let an older state refresh overwrite a newer connection action", async () => {
    const user = userEvent.setup();
    renderDesktopPage();
    await screen.findByRole("heading", {
      level: 2,
      name: account.display_name,
    });

    let resolveOlderState!: (value: Record<string, unknown>) => void;
    connectionApi.getState.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveOlderState = resolve;
      }),
    );
    await user.click(
      screen.getByRole("button", { name: "Làm mới trạng thái" }),
    );
    await waitFor(() =>
      expect(connectionApi.getState).toHaveBeenCalledTimes(2),
    );

    await user.click(
      screen.getByRole("checkbox", {
        name: /Tôi xác nhận tài khoản thuộc về tôi/,
      }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Bắt đầu kết nối" }),
    );
    await screen.findByRole("dialog");
    resolveOlderState(snapshot("DISCONNECTED"));

    const card = screen.getByTestId(`connection-card-${account.id}`);
    await waitFor(() => {
      expect(card.querySelector('[data-slot="badge"]')?.textContent).toBe(
        "Chờ quét mã",
      );
    });
  });
});
