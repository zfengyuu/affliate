import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CloseToTraySetting } from "@/components/shell/close-to-tray-setting";

const { invokeMock, isTauriMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  isTauriMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: isTauriMock,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("close-to-tray desktop preference", () => {
  it("defaults off and is unavailable in a browser preview", () => {
    isTauriMock.mockReturnValue(false);
    render(<CloseToTraySetting />);

    const toggle = screen.getByRole("switch", {
      name: "Ẩn ứng dụng vào khay khi đóng cửa sổ",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toggle.hasAttribute("disabled")).toBe(true);
    expect(
      screen.getByText("Lựa chọn này chỉ dùng được trong ứng dụng máy tính."),
    ).toBeTruthy();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("requires an explicit enable action and sends it through typed invoke", async () => {
    isTauriMock.mockReturnValue(true);
    invokeMock.mockImplementation(
      async (command: string, payload?: unknown) => {
        if (command === "get_close_to_tray_enabled") return false;
        if (command === "set_close_to_tray_enabled") {
          return (payload as { enabled: boolean }).enabled;
        }
        throw new Error("Unexpected command");
      },
    );
    render(<CloseToTraySetting />);
    const toggle = await screen.findByRole("switch", {
      name: "Ẩn ứng dụng vào khay khi đóng cửa sổ",
    });
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );

    await userEvent.click(toggle);

    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("true"),
    );
    expect(invokeMock).toHaveBeenCalledWith("set_close_to_tray_enabled", {
      enabled: true,
    });
  });
});
