import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { tauriClient, setTheme } = vi.hoisted(() => ({
  setTheme: vi.fn(),
  tauriClient: {
    getAppStatus: vi.fn(),
    setKillSwitch: vi.fn(),
    listAccounts: vi.fn(),
    logoutAccount: vi.fn(),
    purgeData: vi.fn(),
    listBackups: vi.fn(),
    backupDatabase: vi.fn(),
    restoreDatabase: vi.fn(),
    getRetentionPolicy: vi.fn(),
    setRetentionPolicy: vi.fn(),
    runRetentionCleanup: vi.fn(),
    cleanupActivityExports: vi.fn(),
    exportActivity: vi.fn(),
    listAffiliateProfiles: vi.fn(),
    createAffiliateProfile: vi.fn(),
    updateAffiliateProfile: vi.fn(),
    deleteAffiliateProfile: vi.fn(),
  },
}));

vi.mock("@/lib/tauri-client", () => ({
  tauriClient,
  TauriClientError: class TauriClientError extends Error {},
}));
vi.mock("@/components/theme-provider", () => ({
  useTheme: () => ({ theme: "system", setTheme }),
}));
vi.mock("@/components/shell/close-to-tray-setting", () => ({
  CloseToTraySetting: () => <div>Close to tray test control</div>,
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
const status = {
  schema_version: 1,
  is_paused: false,
  operating_mode: "SAFE",
  active_accounts_count: 1,
  queued_jobs_count: 0,
  unreviewed_deals_count: 0,
  last_activity_at: "2026-11-20T10:00:00Z",
};
const account = {
  id: "account-one",
  channel: "TELEGRAM",
  display_name: "Local test account",
  status: "ONLINE",
  is_test_account: true,
  created_at: "2026-11-17T00:00:00Z",
};
const profile = {
  id: "profile-one",
  name: "Main profile",
  marketplace: "SHOPEE" as const,
  affiliate_id: "123456",
  default_sub_id: "campaign_a",
  converter_mode: "DRAFT_AN_REDIR" as const,
  enabled: true,
  is_default: true,
  created_at: "2026-11-17T00:00:00Z",
};

function renderSettings() {
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    configurable: true,
    value: {},
  });
  return render(<SettingsPage />);
}

beforeEach(() => {
  vi.clearAllMocks();
  tauriClient.getAppStatus.mockResolvedValue(status);
  tauriClient.setKillSwitch.mockResolvedValue({ ...status, is_paused: true });
  tauriClient.listAccounts.mockResolvedValue([account]);
  tauriClient.logoutAccount.mockResolvedValue({ success: true });
  tauriClient.purgeData.mockResolvedValue({
    rows_deleted: 4,
    vacuum_completed: true,
  });
  tauriClient.listBackups.mockResolvedValue([backup]);
  tauriClient.backupDatabase.mockResolvedValue({
    ...backup,
    id: "backup-new",
    size_bytes: 8192,
  });
  tauriClient.restoreDatabase.mockResolvedValue({
    restored: true,
    accounts_disconnected: 1,
  });
  tauriClient.getRetentionPolicy.mockResolvedValue(policy);
  tauriClient.setRetentionPolicy.mockResolvedValue({
    ...policy,
    is_default: false,
  });
  tauriClient.runRetentionCleanup.mockResolvedValue({
    policy,
    completed_at: "2026-11-20T10:00:00Z",
    jobs_deleted: 1,
    deals_deleted: 1,
    source_messages_deleted: 1,
    activity_events_deleted: 1,
  });
  tauriClient.exportActivity.mockResolvedValue({
    csv_path: "/local/activity.csv",
    row_count: 2,
  });
  tauriClient.cleanupActivityExports.mockResolvedValue({
    deleted_files: ["activity-1.csv"],
    deleted_count: 1,
    bytes_freed: 1024,
  });
  tauriClient.listAffiliateProfiles.mockResolvedValue({
    items: [profile],
    total: 1,
    limit: 100,
    offset: 0,
  });
  tauriClient.createAffiliateProfile.mockImplementation(async (input) => ({
    ...input,
    id: "profile-new",
    created_at: "2026-11-20T10:00:00Z",
  }));
  tauriClient.updateAffiliateProfile.mockImplementation(async (input) => ({
    ...input,
    created_at: profile.created_at,
  }));
  tauriClient.deleteAffiliateProfile.mockResolvedValue({ success: true });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  vi.unstubAllEnvs();
});

describe("SettingsPage", () => {
  it("hydrates saved local status, accounts, backup, retention, and affiliate profile", async () => {
    renderSettings();

    expect(await screen.findByText("Đang hoạt động")).toBeTruthy();
    expect(await screen.findByText("Local test account")).toBeTruthy();
    expect(await screen.findByText("4.0 KB")).toBeTruthy();
    expect(
      (screen.getByLabelText("Tin nhắn nguồn (ngày)") as HTMLInputElement)
        .value,
    ).toBe("7");
    expect(await screen.findByText("Main profile")).toBeTruthy();
    expect(tauriClient.getAppStatus).toHaveBeenCalledOnce();
    expect(tauriClient.listAffiliateProfiles).toHaveBeenCalledWith({
      limit: 100,
      offset: 0,
      marketplace: "SHOPEE",
    });
  });

  it("distinguishes Shopee draft support from planned marketplaces", async () => {
    renderSettings();
    await screen.findByText("Main profile");

    const marketplaces = within(
      screen.getByRole("list", { name: "Sàn tiếp thị" }),
    );
    const [shopee, ...planned] = marketplaces.getAllByRole("listitem");
    expect(within(shopee).getByText("Shopee")).toBeTruthy();
    expect(within(shopee).getByText("Được hỗ trợ")).toBeTruthy();
    expect(within(shopee).getByText("Link nháp · Chưa xác minh")).toBeTruthy();
    expect(planned).toHaveLength(3);
    for (const [index, name] of [
      "TikTok Shop",
      "Lazada",
      "Bách Hóa Xanh",
    ].entries()) {
      const row = within(planned[index]);
      expect(row.getByText(name)).toBeTruthy();
      expect(row.getByText("Dự kiến")).toBeTruthy();
      expect(row.queryByRole("button")).toBeNull();
      expect(row.queryByRole("link")).toBeNull();
    }
    expect(marketplaces.queryByText(/hoa hồng/i)).toBeNull();
  });

  it("creates a local backup and adds it to the visible list", async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(
      await screen.findByRole("button", { name: "Tạo bản sao lưu" }),
    );

    await waitFor(() =>
      expect(tauriClient.backupDatabase).toHaveBeenCalledOnce(),
    );
    expect(
      await screen.findByText(
        "Đã tạo bản sao lưu SQLite nhất quán. Tài khoản được khôi phục sẽ cần kết nối lại.",
      ),
    ).toBeTruthy();
    expect(await screen.findByText("8.0 KB")).toBeTruthy();
  });

  it("toggles global pause using the typed local kill-switch API", async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(
      await screen.findByRole("switch", { name: "Tạm dừng tự động" }),
    );

    await waitFor(() =>
      expect(tauriClient.setKillSwitch).toHaveBeenCalledWith({ paused: true }),
    );
    expect(
      await screen.findByText("Đã tạm dừng xử lý và gửi tự động."),
    ).toBeTruthy();
  });

  it("uses the existing theme provider and discloses unsupported OS auto-start", async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.selectOptions(screen.getByLabelText("Chế độ màu"), "dark");
    expect(setTheme).toHaveBeenCalledWith("dark");
    expect(
      screen.getByText(/API desktop để cấu hình tự khởi động/),
    ).toBeTruthy();
    expect(screen.getByText("Close to tray test control")).toBeTruthy();
  });

  it("validates retention values before saving", async () => {
    const user = userEvent.setup();
    renderSettings();
    const days = await screen.findByLabelText("Tin nhắn nguồn (ngày)");
    await user.clear(days);
    await user.type(days, "0");
    await user.click(screen.getByRole("button", { name: "Lưu thời hạn" }));

    expect(
      await screen.findByText(
        "Mỗi thời hạn lưu trữ phải là số nguyên từ 1 đến 3650 ngày.",
      ),
    ).toBeTruthy();
    expect(tauriClient.setRetentionPolicy).not.toHaveBeenCalled();
  });

  it("saves validated retention values and the selected cleanup cadence", async () => {
    const user = userEvent.setup();
    renderSettings();
    const sourceMessages = await screen.findByLabelText(
      "Tin nhắn nguồn (ngày)",
    );
    await user.clear(sourceMessages);
    await user.type(sourceMessages, "10");
    await user.selectOptions(
      screen.getByLabelText("Lịch dọn dữ liệu tự động"),
      "WEEKLY",
    );
    await user.click(screen.getByRole("button", { name: "Lưu thời hạn" }));

    await waitFor(() =>
      expect(tauriClient.setRetentionPolicy).toHaveBeenCalledWith({
        source_messages_days: 10,
        deals_days: 30,
        completed_jobs_days: 14,
        activity_events_days: 30,
        schedule: "WEEKLY",
      }),
    );
    expect(
      await screen.findByText("Đã lưu thời hạn và lịch dọn dữ liệu."),
    ).toBeTruthy();
  });

  it("creates an affiliate profile only after validating all public fields", async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(screen.getByRole("button", { name: "Thêm hồ sơ" }));
    expect(
      await screen.findByText("Tên hồ sơ phải có từ 1 đến 200 ký tự."),
    ).toBeTruthy();
    expect(tauriClient.createAffiliateProfile).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText("Tên hồ sơ"), "Campaign profile");
    await user.type(screen.getByLabelText("Affiliate ID"), "987654");
    await user.type(screen.getByLabelText("Sub ID mặc định"), "spring_sale");
    await user.click(screen.getByRole("button", { name: "Thêm hồ sơ" }));

    await waitFor(() =>
      expect(tauriClient.createAffiliateProfile).toHaveBeenCalledWith({
        name: "Campaign profile",
        marketplace: "SHOPEE",
        affiliate_id: "987654",
        default_sub_id: "spring_sale",
        converter_mode: "DRAFT_AN_REDIR",
        enabled: true,
        is_default: false,
      }),
    );
    expect(await screen.findByText("Đã tạo hồ sơ tiếp thị.")).toBeTruthy();
  });

  it("edits profiles and requires confirmation before deleting them", async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(await screen.findByRole("button", { name: "Sửa" }));
    const name = screen.getByLabelText("Tên hồ sơ");
    await user.clear(name);
    await user.type(name, "Updated profile");
    await user.click(screen.getByRole("button", { name: "Lưu thay đổi" }));
    await waitFor(() =>
      expect(tauriClient.updateAffiliateProfile).toHaveBeenCalledWith({
        id: profile.id,
        name: "Updated profile",
        marketplace: "SHOPEE",
        affiliate_id: profile.affiliate_id,
        default_sub_id: profile.default_sub_id,
        converter_mode: profile.converter_mode,
        enabled: profile.enabled,
        is_default: profile.is_default,
      }),
    );

    await user.click(await screen.findByRole("button", { name: "Xóa" }));
    expect(tauriClient.deleteAffiliateProfile).not.toHaveBeenCalled();
    const dialog = screen.getByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Xóa hồ sơ" }));
    await waitFor(() =>
      expect(tauriClient.deleteAffiliateProfile).toHaveBeenCalledWith({
        id: profile.id,
      }),
    );
  });

  it("prevents profile-list edits from overwriting a pending profile save", async () => {
    const user = userEvent.setup();
    let resolveUpdate: ((value: typeof profile) => void) | undefined;
    tauriClient.updateAffiliateProfile.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUpdate = resolve;
        }),
    );
    renderSettings();

    await user.click(await screen.findByRole("button", { name: "Sửa" }));
    const name = screen.getByLabelText("Tên hồ sơ");
    await user.clear(name);
    await user.type(name, "Pending update");
    await user.click(screen.getByRole("button", { name: "Lưu thay đổi" }));

    expect(
      await screen.findByRole("button", { name: "Đang lưu…" }),
    ).toBeTruthy();
    const editButton = screen.getByRole("button", { name: "Sửa" });
    expect((editButton as HTMLButtonElement).disabled).toBe(true);
    await user.click(editButton);
    expect((name as HTMLInputElement).value).toBe("Pending update");

    await act(async () => {
      resolveUpdate?.({ ...profile, name: "Pending update" });
    });
    expect(await screen.findByText("Đã cập nhật hồ sơ tiếp thị.")).toBeTruthy();
  });

  it("requires explicit confirmation for purge and Escape cancels safely with focus restoration", async () => {
    const user = userEvent.setup();
    renderSettings();
    const trigger = await screen.findByRole("button", {
      name: "Xóa toàn bộ lịch sử",
    });

    await user.click(trigger);
    const dialog = screen.getByRole("alertdialog");
    expect(
      within(dialog).getByText(/Xóa toàn bộ công việc, deal, tin nhắn nguồn/),
    ).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(dialog).getByRole("button", { name: "Hủy" }),
      ),
    );
    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(tauriClient.purgeData).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(trigger));

    await user.click(trigger);
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Xóa vĩnh viễn",
      }),
    );
    await waitFor(() =>
      expect(tauriClient.purgeData).toHaveBeenCalledWith({
        target: "ALL_HISTORY",
      }),
    );
  });

  it("requires confirmation before running the saved retention cleanup", async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(
      await screen.findByRole("button", { name: "Dọn dữ liệu quá hạn" }),
    );
    const dialog = screen.getByRole("alertdialog");
    expect(
      within(dialog).getByText(/theo chính sách lưu trữ đã lưu sẽ bị xóa/),
    ).toBeTruthy();
    expect(tauriClient.runRetentionCleanup).not.toHaveBeenCalled();
    await user.click(
      within(dialog).getByRole("button", { name: "Dọn dữ liệu" }),
    );

    await waitFor(() =>
      expect(tauriClient.runRetentionCleanup).toHaveBeenCalledOnce(),
    );
    expect(
      await screen.findByText(
        "Đã dọn 4 bản ghi quá hạn theo chính sách đã lưu.",
      ),
    ).toBeTruthy();
  });

  it("requires confirmation before disconnecting a saved account", async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(
      await screen.findByRole("button", { name: "Ngắt kết nối" }),
    );
    expect(tauriClient.logoutAccount).not.toHaveBeenCalled();
    const dialog = screen.getByRole("alertdialog");
    expect(
      within(dialog).getByText(
        /Phiên đăng nhập của Local test account sẽ bị xóa/,
      ),
    ).toBeTruthy();
    await user.click(
      within(dialog).getByRole("button", { name: "Ngắt kết nối" }),
    );

    await waitFor(() =>
      expect(tauriClient.logoutAccount).toHaveBeenCalledWith({
        account_id: account.id,
      }),
    );
    expect(
      await screen.findByText("Đã ngắt kết nối Local test account."),
    ).toBeTruthy();
  });

  it("requires confirmation before restore", async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(await screen.findByRole("button", { name: "Khôi phục" }));
    expect(tauriClient.restoreDatabase).not.toHaveBeenCalled();
    const dialog = screen.getByRole("alertdialog");
    expect(
      within(dialog).getByText(/thay thế dữ liệu cục bộ hiện tại/),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Khôi phục" }));

    await waitFor(() =>
      expect(tauriClient.restoreDatabase).toHaveBeenCalledWith({
        backup_id: backup.id,
      }),
    );
  });

  it("does not export an invalid or reversed date range", async () => {
    const user = userEvent.setup();
    renderSettings();
    await screen.findByText("Main profile");
    await user.clear(screen.getByLabelText("Từ ngày"));
    await user.type(screen.getByLabelText("Từ ngày"), "2026-11-20");
    await user.clear(screen.getByLabelText("Đến ngày"));
    await user.type(screen.getByLabelText("Đến ngày"), "2026-11-19");

    expect(
      (screen.getByRole("button", { name: "Xuất CSV" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(tauriClient.exportActivity).not.toHaveBeenCalled();
  });

  it("exports activity for a valid inclusive calendar range", async () => {
    const user = userEvent.setup();
    vi.stubEnv("TZ", "America/Los_Angeles");
    renderSettings();
    await screen.findByText("Main profile");
    await user.clear(screen.getByLabelText("Từ ngày"));
    await user.type(screen.getByLabelText("Từ ngày"), "2026-11-01");
    await user.clear(screen.getByLabelText("Đến ngày"));
    await user.type(screen.getByLabelText("Đến ngày"), "2026-11-02");
    await user.click(screen.getByRole("button", { name: "Xuất CSV" }));

    await waitFor(() =>
      expect(tauriClient.exportActivity).toHaveBeenCalledWith({
        from: new Date(2026, 10, 1, 0, 0, 0, 0).toISOString(),
        to: new Date(2026, 10, 2, 23, 59, 59, 999).toISOString(),
      }),
    );
    expect(
      await screen.findByText(/Đã xuất 2 dòng nhật ký đã che dữ liệu nhạy cảm/),
    ).toBeTruthy();
  });

  it("reports loading errors and lets the user retry", async () => {
    const user = userEvent.setup();
    tauriClient.getRetentionPolicy.mockRejectedValueOnce(new Error("offline"));
    renderSettings();

    expect(
      await screen.findByText(
        "Không thể tải chính sách lưu trữ. Hãy thử làm mới.",
      ),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Làm mới" }));
    await waitFor(() =>
      expect(tauriClient.getRetentionPolicy).toHaveBeenCalledTimes(2),
    );
    await waitFor(() =>
      expect(
        screen.queryByText(
          "Không thể tải chính sách lưu trữ. Hãy thử làm mới.",
        ),
      ).toBeNull(),
    );
    expect(screen.getByLabelText("Tin nhắn nguồn (ngày)")).toBeTruthy();
  });

  it("shows clear empty states and makes local data actions unavailable outside Tauri", async () => {
    tauriClient.listAccounts.mockResolvedValue([]);
    tauriClient.listBackups.mockResolvedValue([]);
    tauriClient.listAffiliateProfiles.mockResolvedValue({
      items: [],
      total: 0,
      limit: 100,
      offset: 0,
    });
    renderSettings();
    expect(await screen.findByText("Chưa có tài khoản được lưu.")).toBeTruthy();
    expect(
      await screen.findByText(
        "Chưa có bản sao lưu trong thư mục dữ liệu ứng dụng.",
      ),
    ).toBeTruthy();
    expect(
      await screen.findByText(
        "Chưa có hồ sơ tiếp thị. Tạo một hồ sơ để lưu Affiliate ID và Sub ID của bạn.",
      ),
    ).toBeTruthy();
    cleanup();
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    render(<SettingsPage />);

    expect(screen.getByText("Cần ứng dụng desktop")).toBeTruthy();
    expect(
      (
        screen.getByRole("button", {
          name: "Tạo bản sao lưu",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(tauriClient.listBackups).toHaveBeenCalledOnce();
  });

  it("triggers activity CSV export cleanup via explicit confirmation dialog", async () => {
    const user = userEvent.setup();
    renderSettings();

    const cleanupBtn = await screen.findByRole("button", {
      name: "Xóa tệp CSV đã xuất",
    });
    await user.click(cleanupBtn);

    expect(screen.getByText("Xóa các tệp CSV xuất nhật ký?")).toBeTruthy();
    expect(
      screen.getByText(
        "Thao tác sẽ xóa tất cả các tệp activity-*.csv đã xuất trong thư mục exports. Cơ sở dữ liệu và các cấu hình khác không bị ảnh hưởng.",
      ),
    ).toBeTruthy();

    const confirmActionBtn = screen.getByRole("button", {
      name: "Xóa tệp CSV đã xuất",
    });
    await user.click(confirmActionBtn);

    await waitFor(() => {
      expect(tauriClient.cleanupActivityExports).toHaveBeenCalledOnce();
      expect(
        screen.getByText("Đã xóa 1 tệp CSV xuất nhật ký (giải phóng 1.0 KB)."),
      ).toBeTruthy();
    });
  });
});
