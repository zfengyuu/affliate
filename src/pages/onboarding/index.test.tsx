import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  AffiliateConverterMode,
  ChannelStatus,
  ChannelType,
  GroupRole,
  RouteMode,
  createIsoUtcTimestamp,
  type AffiliateProfile,
  type ChannelAccount,
  type DryRunResultDto,
  type GroupPermission,
  type RouteRule,
} from "@bonbon/contracts";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { tauriClient } = vi.hoisted(() => ({
  tauriClient: {
    listAccounts: vi.fn(),
    listAffiliateProfiles: vi.fn(),
    createAffiliateProfile: vi.fn(),
    updateAffiliateProfile: vi.fn(),
    listRoutes: vi.fn(),
    listGroups: vi.fn(),
    syncGroups: vi.fn(),
    setGroupPermission: vi.fn(),
    saveRoute: vi.fn(),
    dryRunRoute: vi.fn(),
    enqueueJob: vi.fn(),
    sendMessage: vi.fn(),
  },
}));

vi.mock("@/lib/tauri-client", () => ({
  tauriClient,
  TauriClientError: class TauriClientError extends Error {},
}));

import {
  OnboardingPage,
  ONBOARDING_PROGRESS_STORAGE_KEY,
} from "@/pages/onboarding";

const timestamp = createIsoUtcTimestamp(new Date("2026-01-01T00:00:00.000Z"));
const mockAccount: ChannelAccount = {
  id: "mock-account-1",
  channel: ChannelType.MOCK,
  display_name: "Tài khoản MOCK thử nghiệm",
  status: ChannelStatus.DISCONNECTED,
  is_test_account: true,
  created_at: timestamp,
};

const discoveredGroups: GroupPermission[] = [
  {
    id: "source-permission-1",
    channel: ChannelType.MOCK,
    account_id: mockAccount.id,
    group_id: "source-group",
    group_name: "Nhóm nguồn",
    role: GroupRole.UNAUTHORIZED,
    enabled: false,
    source_access_reason: null,
  },
  {
    id: "destination-permission-1",
    channel: ChannelType.MOCK,
    account_id: mockAccount.id,
    group_id: "destination-group",
    group_name: "Nhóm đích",
    role: GroupRole.UNAUTHORIZED,
    enabled: false,
    source_access_reason: null,
  },
];

const profile: AffiliateProfile = {
  id: "profile-1",
  name: "Hồ sơ chính",
  marketplace: "SHOPEE",
  affiliate_id: "123456",
  default_sub_id: "campaign_a",
  converter_mode: AffiliateConverterMode.DRAFT_AN_REDIR,
  enabled: true,
  is_default: true,
  created_at: timestamp,
};

const route: RouteRule = {
  id: "route-1",
  name: "Chuyển tiếp deal Shopee (A → B)",
  source_channel: ChannelType.MOCK,
  source_group_id: "source-group",
  destination_channel: ChannelType.MOCK,
  destination_group_id: "destination-group",
  mode: RouteMode.CROSS_GROUP_REPUBLISH,
  enabled: false,
  requires_approval: true,
  send_pacing_seconds: 5,
  max_posts_per_hour: 20,
  keyword_filters: [],
  created_at: timestamp,
  updated_at: timestamp,
};

const dryRunResult: DryRunResultDto = {
  matched: true,
  parsed_urls: ["https://shopee.vn/product/123/456"],
  output_caption_preview: "Bản xem trước cục bộ",
  would_queue: true,
};

type ProfileInput = Omit<AffiliateProfile, "created_at" | "id"> & {
  id?: string;
};
type PermissionInput = {
  account_id: string;
  group_id: string;
  role: GroupRole;
  enabled: boolean;
  notes?: string;
  expires_at?: AffiliateProfile["created_at"];
};
type RouteInput = Omit<RouteRule, "created_at" | "id" | "updated_at"> & {
  id?: string;
};

function renderWizard(path = "/onboarding", desktop = false) {
  if (desktop) {
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      configurable: true,
      value: {},
    });
  }

  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route element={<OnboardingPage />} path="/onboarding" />
        <Route element={<h1>Trang Tổng quan kiểm thử</h1>} path="/dashboard" />
      </Routes>
    </MemoryRouter>,
  );
}

function setSavedProgress(progress: Record<string, unknown>) {
  window.localStorage.setItem(
    ONBOARDING_PROGRESS_STORAGE_KEY,
    JSON.stringify({
      version: 1,
      step: 1,
      setupAcknowledged: false,
      profileId: "",
      profileName: "Hồ sơ chính",
      affiliateId: "",
      subId: "",
      profileDirty: false,
      connectorChoice: "MOCK",
      connectorReviewed: false,
      mockAccountId: "",
      sourceGroupId: "",
      destinationGroupId: "",
      permissionReason: "",
      sourceExpiresAt: "2030-01-01T12:00",
      routeName: route.name,
      routeId: "",
      sampleText: "Mẫu Shopee https://shopee.vn/product/123/456",
      dryRunCompleted: false,
      ...progress,
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");

  tauriClient.listAccounts.mockResolvedValue([mockAccount]);
  tauriClient.listAffiliateProfiles.mockResolvedValue({
    items: [],
    total: 0,
    limit: 100,
    offset: 0,
    has_more: false,
  });
  tauriClient.listRoutes.mockResolvedValue([]);
  tauriClient.listGroups.mockResolvedValue([]);
  tauriClient.syncGroups.mockResolvedValue(discoveredGroups);
  tauriClient.setGroupPermission.mockImplementation(
    async (input: PermissionInput) => {
      const group = discoveredGroups.find(
        (item) => item.group_id === input.group_id,
      );
      if (!group) throw new Error("Unknown local group");
      return {
        ...group,
        role: input.role,
        enabled: input.enabled,
        authorized_at: timestamp,
        expires_at: input.expires_at ?? null,
        source_access_reason: null,
        notes: input.notes,
      };
    },
  );
  tauriClient.createAffiliateProfile.mockImplementation(
    async (input: ProfileInput) => ({
      ...input,
      id: "profile-1",
      created_at: timestamp,
    }),
  );
  tauriClient.updateAffiliateProfile.mockImplementation(
    async (input: AffiliateProfile) => input,
  );
  tauriClient.saveRoute.mockImplementation(async (input: RouteInput) => ({
    ...route,
    ...input,
    id: input.id ?? route.id,
    created_at: timestamp,
    updated_at: timestamp,
  }));
  tauriClient.dryRunRoute.mockResolvedValue(dryRunResult);
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe("OnboardingPage", () => {
  it("opens at step one and restores the saved step after reopening", () => {
    const firstVisit = renderWizard();
    expect(
      screen.getByRole("heading", { level: 2, name: "Thiết lập cục bộ" }),
    ).toBeTruthy();
    firstVisit.unmount();

    setSavedProgress({
      step: 4,
      mockAccountId: mockAccount.id,
      sourceGroupId: "source-group",
    });
    const firstOpen = renderWizard();

    expect(
      screen.getByRole("heading", { level: 2, name: "Quyền nhóm" }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: /Bước 4 trên 6/ })
        .getAttribute("aria-current"),
    ).toBe("step");
    firstOpen.unmount();

    renderWizard();
    expect(
      screen.getByRole("heading", { level: 2, name: "Quyền nhóm" }),
    ).toBeTruthy();
    expect(tauriClient.listAccounts).not.toHaveBeenCalled();
  });

  it("announces loading while the local settings query is pending", () => {
    let resolveProfiles!: (value: {
      items: AffiliateProfile[];
      total: number;
      limit: number;
      offset: number;
      has_more: boolean;
    }) => void;
    tauriClient.listAffiliateProfiles.mockReturnValue(
      new Promise((resolve) => {
        resolveProfiles = resolve;
      }),
    );
    const view = renderWizard("/onboarding", true);

    expect(
      screen.getByRole("status", { name: "Đang tải cấu hình cục bộ" }),
    ).toBeTruthy();
    view.unmount();
    resolveProfiles({
      items: [],
      total: 0,
      limit: 100,
      offset: 0,
      has_more: false,
    });
  });

  it("preserves affiliate drafts when navigating back and forward", async () => {
    const user = userEvent.setup();
    renderWizard();
    await user.click(screen.getByRole("button", { name: /Bước 2 trên 6/ }));
    const affiliateId = screen.getByLabelText(
      "Affiliate ID · 1–20 chữ số",
    ) as HTMLInputElement;
    const subId = screen.getByLabelText(
      "Sub ID · chữ, số, _ hoặc -",
    ) as HTMLInputElement;
    await user.type(affiliateId, "12345");
    await user.type(subId, "spring_sale");

    await user.click(screen.getByRole("button", { name: /Bước 4 trên 6/ }));
    await user.click(screen.getByRole("button", { name: /Bước 2 trên 6/ }));

    expect(affiliateId.value).toBe("12345");
    expect(subId.value).toBe("spring_sale");
    expect(
      window.localStorage.getItem(ONBOARDING_PROGRESS_STORAGE_KEY),
    ).toContain("spring_sale");
  });

  it("moves keyboard focus to the selected step heading and updates aria-current", async () => {
    const user = userEvent.setup();
    renderWizard();
    const nextStep = screen.getByRole("button", { name: /Bước 3 trên 6/ });
    nextStep.focus();
    await user.keyboard("{Enter}");

    const heading = await screen.findByRole("heading", {
      level: 2,
      name: "Kết nối thử nghiệm",
    });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(nextStep.getAttribute("aria-current")).toBe("step");
  });

  it("keeps profile and connector operations unavailable outside the desktop app", async () => {
    const user = userEvent.setup();
    renderWizard();
    expect(
      screen.getByText(/Các thao tác lưu, cấp quyền và chạy thử bị tắt/),
    ).toBeTruthy();
    expect(tauriClient.listAccounts).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /Bước 2 trên 6/ }));
    expect(
      (
        screen.getByRole("button", {
          name: "Lưu hồ sơ và tiếp tục",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    await user.click(screen.getByRole("button", { name: /Bước 3 trên 6/ }));
    const zalo = screen.getByRole("radio", {
      name: /Zalo cá nhân thử nghiệm · không nằm trong thiết lập MOCK/,
    }) as HTMLInputElement;
    expect(zalo.disabled).toBe(true);
    expect(
      screen.getByText(/API chưa chính thức; thiết lập live bị khóa/),
    ).toBeTruthy();
    expect(tauriClient.syncGroups).not.toHaveBeenCalled();
  });

  it("blocks invalid affiliate identifiers before calling the local profile API", async () => {
    const user = userEvent.setup();
    renderWizard("/onboarding", true);
    await user.click(screen.getByRole("button", { name: /Bước 2 trên 6/ }));
    await user.type(
      screen.getByLabelText("Affiliate ID · 1–20 chữ số"),
      "123abc",
    );
    await user.type(
      screen.getByLabelText("Sub ID · chữ, số, _ hoặc -"),
      "bad sub id",
    );
    await user.click(
      screen.getByRole("button", { name: "Lưu hồ sơ và tiếp tục" }),
    );

    expect(screen.getByText(/Affiliate ID chỉ được gồm/)).toBeTruthy();
    await user.clear(screen.getByLabelText("Affiliate ID · 1–20 chữ số"));
    await user.type(
      screen.getByLabelText("Affiliate ID · 1–20 chữ số"),
      "123456",
    );
    await user.click(
      screen.getByRole("button", { name: "Lưu hồ sơ và tiếp tục" }),
    );
    expect(screen.getByText(/Sub ID chỉ được gồm/)).toBeTruthy();
    expect(tauriClient.createAffiliateProfile).not.toHaveBeenCalled();
    expect(tauriClient.updateAffiliateProfile).not.toHaveBeenCalled();
  });

  it("loads an existing profile and updates it instead of creating a duplicate", async () => {
    const user = userEvent.setup();
    tauriClient.listAffiliateProfiles.mockResolvedValue({
      items: [profile],
      total: 1,
      limit: 100,
      offset: 0,
      has_more: false,
    });
    renderWizard("/onboarding", true);
    await user.click(
      await screen.findByRole("button", { name: /Bước 2 trên 6/ }),
    );
    await user.clear(screen.getByLabelText("Affiliate ID · 1–20 chữ số"));
    await user.type(
      screen.getByLabelText("Affiliate ID · 1–20 chữ số"),
      "654321",
    );
    await user.click(
      screen.getByRole("button", { name: "Lưu hồ sơ và tiếp tục" }),
    );

    await screen.findByRole("heading", {
      level: 2,
      name: "Kết nối thử nghiệm",
    });
    expect(tauriClient.updateAffiliateProfile).toHaveBeenCalledWith({
      id: profile.id,
      name: profile.name,
      marketplace: "SHOPEE",
      affiliate_id: "654321",
      default_sub_id: profile.default_sub_id,
      converter_mode: AffiliateConverterMode.DRAFT_AN_REDIR,
      enabled: true,
      is_default: true,
    });
    expect(tauriClient.createAffiliateProfile).not.toHaveBeenCalled();
  });

  it("blocks profile creation when existing profiles failed to load and offers retry", async () => {
    const user = userEvent.setup();
    tauriClient.listAffiliateProfiles.mockRejectedValueOnce(
      new Error("local read failed"),
    );
    renderWizard("/onboarding", true);

    const retry = await screen.findByRole("button", { name: "Thử tải lại" });
    await user.click(retry);
    await waitFor(() =>
      expect(tauriClient.listAffiliateProfiles).toHaveBeenCalledTimes(2),
    );
    await user.click(screen.getByRole("button", { name: /Bước 2 trên 6/ }));

    expect(
      (
        screen.getByRole("button", {
          name: "Lưu hồ sơ và tiếp tục",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it("shows empty groups, discovers MOCK groups without granting them, and handles sync failure", async () => {
    const user = userEvent.setup();
    tauriClient.syncGroups.mockRejectedValueOnce(
      new Error("mock sync unavailable"),
    );
    setSavedProgress({ step: 4, mockAccountId: mockAccount.id });
    renderWizard("/onboarding", true);

    expect(await screen.findByText(/Chưa phát hiện nhóm/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Tải nhóm MOCK" }));
    expect(await screen.findByText("Không thể tải nhóm MOCK")).toBeTruthy();
    expect(tauriClient.syncGroups).toHaveBeenCalledWith({
      account_id: mockAccount.id,
    });
    expect(tauriClient.setGroupPermission).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Tải nhóm MOCK" }));
    expect(
      await screen.findByLabelText("Nhóm nguồn · đọc nội dung"),
    ).toBeTruthy();
    expect(
      screen.getAllByRole("option", { name: /Nhóm nguồn.*chưa cấp quyền/ }),
    ).toHaveLength(2);
    expect(tauriClient.setGroupPermission).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /Bước 5 trên 6/ }));
    expect(
      screen.getByText(/Chưa thể tạo quy tắc: Cấp quyền nguồn/),
    ).toBeTruthy();
    expect(
      (
        screen.getByRole("button", {
          name: "Lưu quy tắc và chạy thử",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("saves explicit account-scoped permissions and a disabled approval-required route, then runs a no-send dry-run", async () => {
    const user = userEvent.setup();
    renderWizard("/onboarding", true);
    await user.click(screen.getByRole("button", { name: "Bắt đầu thiết lập" }));
    await user.type(
      screen.getByLabelText("Affiliate ID · 1–20 chữ số"),
      "123456",
    );
    await user.type(
      screen.getByLabelText("Sub ID · chữ, số, _ hoặc -"),
      "campaign_a",
    );
    await user.click(
      screen.getByRole("button", { name: "Lưu hồ sơ và tiếp tục" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Tiếp tục với MOCK" }),
    );

    expect(await screen.findByText(/Chưa phát hiện nhóm/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Tải nhóm MOCK" }));
    await screen.findByLabelText("Nhóm nguồn · đọc nội dung");
    await user.selectOptions(
      screen.getByLabelText("Nhóm nguồn · đọc nội dung"),
      "source-group",
    );
    await user.selectOptions(
      screen.getByLabelText("Nhóm đích · nơi đăng bản nháp"),
      "destination-group",
    );
    await user.type(
      screen.getByLabelText("Lý do cấp quyền · ít nhất 8 ký tự"),
      "Được chủ nhóm đồng ý thử nghiệm.",
    );
    await user.click(
      screen.getByRole("button", { name: "Lưu quyền nguồn và đích" }),
    );

    await screen.findByRole("heading", {
      level: 2,
      name: "Quy tắc chuyển tiếp",
    });
    expect(tauriClient.setGroupPermission).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        account_id: mockAccount.id,
        group_id: "source-group",
        role: GroupRole.SOURCE,
        enabled: true,
      }),
    );
    expect(tauriClient.setGroupPermission).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        account_id: mockAccount.id,
        group_id: "destination-group",
        role: GroupRole.DESTINATION,
        enabled: true,
      }),
    );

    await user.click(
      screen.getByRole("button", { name: "Lưu quy tắc và chạy thử" }),
    );
    await screen.findByRole("heading", { level: 2, name: "Chạy thử" });
    expect(tauriClient.saveRoute).toHaveBeenCalledWith(
      expect.objectContaining({
        source_channel: ChannelType.MOCK,
        source_group_id: "source-group",
        destination_channel: ChannelType.MOCK,
        destination_group_id: "destination-group",
        mode: RouteMode.CROSS_GROUP_REPUBLISH,
        enabled: false,
        requires_approval: true,
      }),
    );

    await user.click(screen.getByRole("button", { name: "Chạy thử cục bộ" }));
    expect(
      await screen.findByText(
        "Chạy thử cục bộ hoàn tất. Không có tin nhắn nào được gửi hoặc đưa vào hàng đợi.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Không gửi")).toBeTruthy();
    expect(screen.getByText("6/6 bước đã xác nhận")).toBeTruthy();
    expect(tauriClient.dryRunRoute).toHaveBeenCalledWith({
      route_id: route.id,
      sample_text:
        "Mẫu chạy thử · kiểm tra một liên kết Shopee: https://shopee.vn/product/123/456",
    });
    expect(tauriClient.enqueueJob).not.toHaveBeenCalled();
    expect(tauriClient.sendMessage).not.toHaveBeenCalled();

    await user.click(screen.getByRole("link", { name: "Mở Tổng quan" }));
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Trang Tổng quan kiểm thử",
      }),
    ).toBeTruthy();
  });

  it("does not mark a dry-run complete when its saved route is missing", () => {
    setSavedProgress({
      step: 6,
      routeId: "removed-route",
      dryRunCompleted: true,
    });
    renderWizard("/onboarding", true);

    expect(screen.getByText("0/6 bước đã xác nhận")).toBeTruthy();
    expect(screen.getByText(/Chưa có quy tắc cục bộ đang tắt/)).toBeTruthy();
    expect(
      (
        screen.getByRole("button", {
          name: "Chạy thử cục bộ",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("keeps the dry-run incomplete and explains an evaluation failure", async () => {
    const user = userEvent.setup();
    const authorizedGroups = discoveredGroups.map((group, index) => ({
      ...group,
      role: index === 0 ? GroupRole.SOURCE : GroupRole.DESTINATION,
      enabled: true,
      authorized_at: timestamp,
      expires_at:
        index === 0
          ? createIsoUtcTimestamp(new Date("2030-01-01T00:00:00.000Z"))
          : null,
      source_access_reason: null,
      notes: "Đồng ý kiểm thử tại chỗ.",
    }));
    tauriClient.listGroups.mockResolvedValue(authorizedGroups);
    tauriClient.listRoutes.mockResolvedValue([route]);
    tauriClient.dryRunRoute.mockRejectedValueOnce(new Error("dry run failed"));
    setSavedProgress({
      step: 6,
      mockAccountId: mockAccount.id,
      sourceGroupId: "source-group",
      destinationGroupId: "destination-group",
      routeId: route.id,
    });
    renderWizard("/onboarding", true);

    const runButton = await screen.findByRole("button", {
      name: "Chạy thử cục bộ",
    });
    await waitFor(() =>
      expect((runButton as HTMLButtonElement).disabled).toBe(false),
    );
    await user.click(runButton);

    expect(await screen.findByText("Thao tác chưa hoàn tất")).toBeTruthy();
    expect(screen.getByText(/Không thể hoàn tất thao tác cục bộ/)).toBeTruthy();
    expect(screen.queryByText(/Chạy thử cục bộ hoàn tất/)).toBeNull();
    expect(tauriClient.dryRunRoute).toHaveBeenCalledOnce();
    expect(tauriClient.enqueueJob).not.toHaveBeenCalled();
    expect(tauriClient.sendMessage).not.toHaveBeenCalled();
  });
});
