import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const { tauriClient } = vi.hoisted(() => ({
  tauriClient: {
    listBackups: vi.fn(),
    getRetentionPolicy: vi.fn(),
    backupDatabase: vi.fn(),
    restoreDatabase: vi.fn(),
    setRetentionPolicy: vi.fn(),
    runRetentionCleanup: vi.fn(),
    exportActivity: vi.fn(),
  },
}));

vi.mock("@/lib/tauri-client", () => ({
  tauriClient,
  TauriClientError: class TauriClientError extends Error {},
}));

import { SettingsPage } from "@/pages/settings";

const policy = {
  source_messages_days: 7,
  deals_days: 30,
  completed_jobs_days: 14,
  activity_events_days: 30,
  schedule: "MANUAL" as const,
  is_default: true,
  last_cleanup_at: null,
};
const backup = {
  id: "a4a51c23-050f-46cb-b542-83f734707c48",
  created_at: "2026-11-17T00:00:00Z",
  size_bytes: 4096,
};

function renderSettings() {
  Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: {} });
  return render(<SettingsPage />);
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  vi.clearAllMocks();
});

describe("SettingsPage backup and retention controls", () => {
  it("defaults automatic cleanup to off and saves the chosen cadence with retention days", async () => {
    const user = userEvent.setup();
    tauriClient.listBackups.mockResolvedValue([]);
    tauriClient.getRetentionPolicy.mockResolvedValue(policy);
    tauriClient.setRetentionPolicy.mockResolvedValue({ ...policy, source_messages_days: 10, schedule: "DAILY", is_default: false });
    renderSettings();

    const sourceMessages = await screen.findByLabelText("Tin nhắn nguồn (ngày)");
    expect((sourceMessages as HTMLInputElement).value).toBe("7");
    const schedule = screen.getByLabelText("Lịch dọn dữ liệu tự động") as HTMLSelectElement;
    expect(schedule.value).toBe("MANUAL");
    await user.clear(sourceMessages);
    await user.type(sourceMessages, "10");
    await user.selectOptions(schedule, "DAILY");
    await user.click(screen.getByRole("button", { name: "Lưu thời hạn" }));

    await waitFor(() => expect(tauriClient.setRetentionPolicy).toHaveBeenCalledWith({
      source_messages_days: 10,
      deals_days: 30,
      completed_jobs_days: 14,
      activity_events_days: 30,
      schedule: "DAILY",
    }));
    expect(screen.getByRole("status").textContent).toContain("Đã lưu thời hạn và lịch dọn dữ liệu");
  });

  it("requires confirmation before restoring an existing backup", async () => {
    const user = userEvent.setup();
    tauriClient.listBackups.mockResolvedValue([backup]);
    tauriClient.getRetentionPolicy.mockResolvedValue(policy);
    tauriClient.restoreDatabase.mockResolvedValue({ restored: true, accounts_disconnected: 2 });
    renderSettings();

    await screen.findByText("4.0 KB");
    await user.click(screen.getByRole("button", { name: "Khôi phục" }));
    expect(tauriClient.restoreDatabase).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(screen.getByText(/thay thế dữ liệu cục bộ hiện tại/)).toBeTruthy();

    const confirmButtons = screen.getAllByRole("button", { name: "Khôi phục" });
    await user.click(confirmButtons[confirmButtons.length - 1]);
    await waitFor(() => expect(tauriClient.restoreDatabase).toHaveBeenCalledWith({ backup_id: backup.id }));
  });

  it("shows no fabricated backup state outside the Tauri WebView", () => {
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    render(<SettingsPage />);

    expect(screen.getByText("Cần ứng dụng desktop")).toBeTruthy();
    expect(screen.getByText(/Trang này không dùng dữ liệu mẫu/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /Tạo bản sao lưu/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(tauriClient.listBackups).not.toHaveBeenCalled();
  });
});
