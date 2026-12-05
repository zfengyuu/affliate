import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AffiliateConverterMode,
  ChannelType,
  GroupRole,
  RouteMode,
  createIsoUtcTimestamp,
  validateRouteSafety,
  type AffiliateProfile,
  type ChannelAccount,
  type DryRunResultDto,
  type GroupPermission,
  type RouteRule,
} from "@bonbon/contracts";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CircleHelp,
  RefreshCw,
} from "lucide-react";
import { Link } from "react-router";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { tauriClient, TauriClientError } from "@/lib/tauri-client";

export const ONBOARDING_PROGRESS_STORAGE_KEY = "bonbon_onboarding_progress";
const ONBOARDING_PROGRESS_VERSION = 1;
const STEP_COUNT = 6;
const sampleMessage =
  "Mẫu chạy thử · kiểm tra một liên kết Shopee: https://shopee.vn/product/123/456";

type StepNumber = 1 | 2 | 3 | 4 | 5 | 6;
type WizardProgress = {
  version: 1;
  step: StepNumber;
  setupAcknowledged: boolean;
  profileId: string;
  profileName: string;
  affiliateId: string;
  subId: string;
  profileDirty: boolean;
  connectorChoice: "MOCK" | "SKIP";
  connectorReviewed: boolean;
  mockAccountId: string;
  sourceGroupId: string;
  destinationGroupId: string;
  permissionReason: string;
  sourceExpiresAt: string;
  routeName: string;
  routeId: string;
  sampleText: string;
  dryRunCompleted: boolean;
};

type DataState = "loading" | "ready" | "error" | "unavailable";
type GroupState = "loading" | "ready" | "empty" | "error" | "unavailable";

const steps: Array<{ number: StepNumber; title: string; hint: string }> = [
  {
    number: 1,
    title: "Thiết lập cục bộ",
    hint: "Quyền riêng tư và trạng thái an toàn",
  },
  { number: 2, title: "Hồ sơ affiliate", hint: "Mã Shopee và sub_id" },
  { number: 3, title: "Kết nối thử nghiệm", hint: "MOCK hoặc để sau" },
  { number: 4, title: "Quyền nhóm", hint: "Chọn nguồn và đích rõ ràng" },
  { number: 5, title: "Quy tắc chuyển tiếp", hint: "Tắt và yêu cầu duyệt" },
  { number: 6, title: "Chạy thử", hint: "Xem trước, không gửi tin" },
];

function newProgress(): WizardProgress {
  return {
    version: ONBOARDING_PROGRESS_VERSION,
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
    sourceExpiresAt: defaultSourceExpiry(),
    routeName: "Chuyển tiếp deal Shopee (A → B)",
    routeId: "",
    sampleText: sampleMessage,
    dryRunCompleted: false,
  };
}

function defaultSourceExpiry() {
  const date = new Date();
  date.setDate(date.getDate() + 30);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function restoreProgress(): WizardProgress {
  const fallback = newProgress();
  if (typeof window === "undefined") return fallback;
  try {
    const stored = window.localStorage.getItem(ONBOARDING_PROGRESS_STORAGE_KEY);
    if (!stored) return fallback;
    const parsed: unknown = JSON.parse(stored);
    if (typeof parsed !== "object" || parsed === null) return fallback;
    const value = parsed as Partial<WizardProgress>;
    if (
      value.version !== ONBOARDING_PROGRESS_VERSION ||
      !Number.isInteger(value.step) ||
      (value.step ?? 0) < 1 ||
      (value.step ?? 0) > STEP_COUNT
    ) {
      return fallback;
    }
    const stringValue = (candidate: unknown, defaultValue: string) =>
      typeof candidate === "string" ? candidate.slice(0, 4000) : defaultValue;
    return {
      ...fallback,
      step: value.step as StepNumber,
      setupAcknowledged: value.setupAcknowledged === true,
      profileId: stringValue(value.profileId, ""),
      profileName: stringValue(value.profileName, fallback.profileName),
      affiliateId: stringValue(value.affiliateId, ""),
      subId: stringValue(value.subId, ""),
      profileDirty: value.profileDirty === true,
      connectorChoice: value.connectorChoice === "SKIP" ? "SKIP" : "MOCK",
      connectorReviewed: value.connectorReviewed === true,
      mockAccountId: stringValue(value.mockAccountId, ""),
      sourceGroupId: stringValue(value.sourceGroupId, ""),
      destinationGroupId: stringValue(value.destinationGroupId, ""),
      permissionReason: stringValue(value.permissionReason, ""),
      sourceExpiresAt: stringValue(
        value.sourceExpiresAt,
        fallback.sourceExpiresAt,
      ),
      routeName: stringValue(value.routeName, fallback.routeName),
      routeId: stringValue(value.routeId, ""),
      sampleText: stringValue(value.sampleText, sampleMessage),
      dryRunCompleted: value.dryRunCompleted === true,
    };
  } catch {
    return fallback;
  }
}

function isDesktopWebView() {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function isMockTestAccount(account: ChannelAccount) {
  return account.channel === ChannelType.MOCK && account.is_test_account;
}

function errorMessage(error: unknown) {
  return error instanceof TauriClientError
    ? error.message
    : "Không thể hoàn tất thao tác cục bộ. Hãy thử tải lại.";
}

function profileValidation(progress: WizardProgress) {
  if (
    !progress.profileName.trim() ||
    progress.profileName.trim().length > 200
  ) {
    return "Tên hồ sơ phải có từ 1 đến 200 ký tự.";
  }
  if (!/^[0-9]{1,20}$/.test(progress.affiliateId.trim())) {
    return "Affiliate ID chỉ được gồm 1–20 chữ số.";
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(progress.subId.trim())) {
    return "Sub ID chỉ được gồm 1–64 chữ cái, chữ số, dấu gạch dưới hoặc gạch ngang.";
  }
  return "";
}

function groupHasRole(
  group: GroupPermission | undefined,
  role: "SOURCE" | "DESTINATION",
) {
  if (!group || !group.enabled || group.source_access_reason) return false;
  if (role === "SOURCE") {
    return (
      (group.role === GroupRole.SOURCE ||
        group.role === GroupRole.BIDIRECTIONAL) &&
      Boolean(group.expires_at) &&
      Date.parse(group.expires_at ?? "") > Date.now()
    );
  }
  return (
    group.role === GroupRole.DESTINATION ||
    group.role === GroupRole.BIDIRECTIONAL
  );
}

function hasFutureExpiry(value: string) {
  const expiry = Date.parse(value);
  return Number.isFinite(expiry) && expiry > Date.now();
}

function fieldClassName() {
  return "h-10 w-full";
}

export function OnboardingPage() {
  const [desktop] = useState(isDesktopWebView);
  const [progress, setProgress] = useState<WizardProgress>(restoreProgress);
  const progressRef = useRef(progress);
  const [dataState, setDataState] = useState<DataState>(
    desktop ? "loading" : "unavailable",
  );
  const [profileState, setProfileState] = useState<DataState>(
    desktop ? "loading" : "unavailable",
  );
  const [accounts, setAccounts] = useState<ChannelAccount[]>([]);
  const [profiles, setProfiles] = useState<AffiliateProfile[]>([]);
  const [routes, setRoutes] = useState<RouteRule[]>([]);
  const [groups, setGroups] = useState<GroupPermission[]>([]);
  const [groupState, setGroupState] = useState<GroupState>(
    desktop ? "loading" : "unavailable",
  );
  const [pageError, setPageError] = useState("");
  const [groupError, setGroupError] = useState("");
  const [actionError, setActionError] = useState("");
  const [profileError, setProfileError] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<
    "profile" | "groups" | "permissions" | "route" | "dry-run" | null
  >(null);
  const [dryRunResult, setDryRunResult] = useState<DryRunResultDto | null>(
    null,
  );
  const [storageError, setStorageError] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const mountedRef = useRef(false);
  const loadGeneration = useRef(0);
  const groupGeneration = useRef(0);

  const selectedMockAccount = useMemo(
    () =>
      accounts.find(
        (account) =>
          account.id === progress.mockAccountId && isMockTestAccount(account),
      ),
    [accounts, progress.mockAccountId],
  );
  const sourceGroup = groups.find(
    (group) =>
      group.account_id === selectedMockAccount?.id &&
      group.group_id === progress.sourceGroupId,
  );
  const destinationGroup = groups.find(
    (group) =>
      group.account_id === selectedMockAccount?.id &&
      group.group_id === progress.destinationGroupId,
  );
  const eligibleDryRunRoutes = routes.filter(
    (route) => !route.enabled && route.requires_approval,
  );
  const selectedRoute = eligibleDryRunRoutes.find(
    (route) =>
      route.id === progress.routeId &&
      groupHasRole(sourceGroup, "SOURCE") &&
      groupHasRole(destinationGroup, "DESTINATION") &&
      route.source_channel === sourceGroup?.channel &&
      route.source_group_id === sourceGroup?.group_id &&
      route.destination_channel === destinationGroup?.channel &&
      route.destination_group_id === destinationGroup?.group_id,
  );

  const completed = [
    progress.setupAcknowledged,
    !progress.profileDirty &&
      profiles.some((profile) => profile.id === progress.profileId),
    progress.connectorReviewed,
    groupHasRole(sourceGroup, "SOURCE") &&
      groupHasRole(destinationGroup, "DESTINATION"),
    Boolean(selectedRoute),
    Boolean(selectedRoute) && progress.dryRunCompleted,
  ];
  const completedCount = completed.filter(Boolean).length;

  const commitProgress = useCallback((next: WizardProgress) => {
    progressRef.current = next;
    setProgress(next);
    try {
      window.localStorage.setItem(
        ONBOARDING_PROGRESS_STORAGE_KEY,
        JSON.stringify(next),
      );
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  }, []);

  function updateProgress(patch: Partial<WizardProgress>) {
    commitProgress({ ...progressRef.current, ...patch });
  }

  const refresh = useCallback(async () => {
    if (!desktop) {
      setDataState("unavailable");
      setProfileState("unavailable");
      setLoading(false);
      return;
    }
    const generation = ++loadGeneration.current;
    setLoading(true);
    setDataState("loading");
    setProfileState("loading");
    setPageError("");
    setActionError("");
    const [accountResult, profileResult, routeResult] =
      await Promise.allSettled([
        tauriClient.listAccounts(),
        tauriClient.listAffiliateProfiles({
          limit: 100,
          offset: 0,
          marketplace: "SHOPEE",
        }),
        tauriClient.listRoutes(),
      ]);
    if (generation !== loadGeneration.current) return;

    const failures: string[] = [];
    if (accountResult.status === "fulfilled") {
      const mockAccounts = accountResult.value.filter(isMockTestAccount);
      setAccounts(accountResult.value);
      if (mockAccounts.length === 0) {
        setGroups([]);
        setGroupError("");
        setGroupState("empty");
      }
      const current = progressRef.current;
      commitProgress({
        ...current,
        mockAccountId: mockAccounts.some(
          (account) => account.id === current.mockAccountId,
        )
          ? current.mockAccountId
          : (mockAccounts[0]?.id ?? ""),
      });
    } else {
      failures.push(`tài khoản: ${errorMessage(accountResult.reason)}`);
    }

    if (profileResult.status === "fulfilled") {
      setProfileState("ready");
      const nextProfiles = profileResult.value.items;
      setProfiles(nextProfiles);
      const current = progressRef.current;
      const selected =
        nextProfiles.find((profile) => profile.id === current.profileId) ??
        nextProfiles.find((profile) => profile.is_default) ??
        nextProfiles[0];
      if (!selected) {
        commitProgress({ ...current, profileId: "" });
      } else if (current.profileDirty) {
        commitProgress({
          ...current,
          profileId: nextProfiles.some(
            (profile) => profile.id === current.profileId,
          )
            ? current.profileId
            : "",
        });
      } else {
        commitProgress({
          ...current,
          profileId: selected.id,
          profileName: selected.name,
          affiliateId: selected.affiliate_id,
          subId: selected.default_sub_id,
        });
      }
    } else {
      setProfileState("error");
      failures.push(`hồ sơ affiliate: ${errorMessage(profileResult.reason)}`);
    }

    if (routeResult.status === "fulfilled") {
      setRoutes(routeResult.value);
      const current = progressRef.current;
      commitProgress({
        ...current,
        routeId: routeResult.value.some((route) => route.id === current.routeId)
          ? current.routeId
          : "",
      });
    } else {
      failures.push(`quy tắc: ${errorMessage(routeResult.reason)}`);
    }

    setPageError(failures.join(" "));
    setDataState(failures.length === 3 ? "error" : "ready");
    setLoading(false);
  }, [commitProgress, desktop]);

  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => {
      window.clearTimeout(timer);
      loadGeneration.current += 1;
    };
  }, [refresh]);

  useEffect(() => {
    if (!desktop || !selectedMockAccount) return;
    const generation = ++groupGeneration.current;
    let active = true;
    const timer = window.setTimeout(() => {
      if (!active) return;
      setGroupState("loading");
      setGroupError("");
      void tauriClient
        .listGroups({ account_id: selectedMockAccount.id })
        .then((result) => {
          if (!active || generation !== groupGeneration.current) return;
          setGroups(result);
          setGroupState(result.length ? "ready" : "empty");
        })
        .catch((error: unknown) => {
          if (!active || generation !== groupGeneration.current) return;
          setGroups([]);
          setGroupError(errorMessage(error));
          setGroupState("error");
        });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [desktop, selectedMockAccount]);

  useEffect(() => {
    if (mountedRef.current) headingRef.current?.focus();
    mountedRef.current = true;
  }, [progress.step]);

  function goToStep(step: StepNumber) {
    setActionError("");
    setStatusMessage("");
    updateProgress({ step });
  }

  async function saveProfile() {
    const validation = profileValidation(progress);
    if (validation) {
      setProfileError(validation);
      return;
    }
    if (!desktop) return;
    setBusy("profile");
    setProfileError("");
    setActionError("");
    setStatusMessage("");
    try {
      const existing = profiles.find(
        (profile) => profile.id === progress.profileId,
      );
      const payload = {
        name: progress.profileName.trim(),
        marketplace: "SHOPEE" as const,
        affiliate_id: progress.affiliateId.trim(),
        default_sub_id: progress.subId.trim(),
        converter_mode: AffiliateConverterMode.DRAFT_AN_REDIR,
        enabled: true,
        is_default: existing?.is_default ?? profiles.length === 0,
      };
      const saved = existing
        ? await tauriClient.updateAffiliateProfile({
            id: existing.id,
            ...payload,
          })
        : await tauriClient.createAffiliateProfile(payload);
      setProfiles((current) => [
        saved,
        ...current.filter((profile) => profile.id !== saved.id),
      ]);
      updateProgress({
        profileId: saved.id,
        profileName: saved.name,
        affiliateId: saved.affiliate_id,
        subId: saved.default_sub_id,
        profileDirty: false,
        step: 3,
      });
      setStatusMessage("Đã lưu hồ sơ affiliate trong kho dữ liệu cục bộ.");
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  async function syncMockGroups() {
    if (!desktop || !selectedMockAccount) return;
    const accountId = selectedMockAccount.id;
    const generation = ++groupGeneration.current;
    setBusy("groups");
    setGroupState("loading");
    setGroupError("");
    setActionError("");
    try {
      const result = await tauriClient.syncGroups({ account_id: accountId });
      if (generation !== groupGeneration.current) return;
      setGroups(result);
      setGroupState(result.length ? "ready" : "empty");
      setStatusMessage(
        result.length
          ? `Đã tải ${result.length} nhóm từ tài khoản MOCK thử nghiệm. Chưa cấp thêm quyền nào.`
          : "Tài khoản MOCK chưa có nhóm để cấp quyền.",
      );
    } catch (error) {
      if (generation !== groupGeneration.current) return;
      setGroupError(errorMessage(error));
      setGroupState("error");
    } finally {
      if (generation === groupGeneration.current) setBusy(null);
    }
  }

  async function saveGroupPermissions() {
    if (!desktop || !selectedMockAccount || !sourceGroup || !destinationGroup)
      return;
    if (sourceGroup.group_id === destinationGroup.group_id) {
      setActionError("Chọn hai nhóm khác nhau cho nguồn và đích.");
      return;
    }
    if (progress.permissionReason.trim().length < 8) {
      setActionError("Ghi lý do cấp quyền (ít nhất 8 ký tự) trước khi lưu.");
      return;
    }
    const expiry = new Date(progress.sourceExpiresAt);
    if (
      !progress.sourceExpiresAt ||
      !hasFutureExpiry(progress.sourceExpiresAt)
    ) {
      setActionError("Chọn thời hạn đồng ý nguồn trong tương lai.");
      return;
    }
    setBusy("permissions");
    setActionError("");
    setStatusMessage("");
    let sourceSaved = false;
    try {
      const savedSource = await tauriClient.setGroupPermission({
        account_id: selectedMockAccount.id,
        group_id: sourceGroup.group_id,
        role: GroupRole.SOURCE,
        enabled: true,
        notes: progress.permissionReason.trim(),
        expires_at: createIsoUtcTimestamp(expiry),
      });
      sourceSaved = true;
      setGroups((current) => [
        savedSource,
        ...current.filter(
          (group) =>
            group.account_id !== savedSource.account_id ||
            group.group_id !== savedSource.group_id,
        ),
      ]);
      const savedDestination = await tauriClient.setGroupPermission({
        account_id: selectedMockAccount.id,
        group_id: destinationGroup.group_id,
        role: GroupRole.DESTINATION,
        enabled: true,
        notes: progress.permissionReason.trim(),
      });
      setGroups((current) => [
        savedDestination,
        ...current.filter(
          (group) =>
            group.account_id !== savedDestination.account_id ||
            group.group_id !== savedDestination.group_id,
        ),
      ]);
      setStatusMessage(
        "Đã lưu rõ quyền nguồn và quyền đích cho tài khoản MOCK thử nghiệm.",
      );
      updateProgress({ step: 5, routeId: "", dryRunCompleted: false });
    } catch (error) {
      setActionError(
        sourceSaved
          ? `Đã lưu quyền nguồn; quyền đích chưa được lưu. ${errorMessage(error)}`
          : errorMessage(error),
      );
    } finally {
      setBusy(null);
    }
  }

  const routeValidation = (() => {
    if (!selectedMockAccount) return "Chọn tài khoản MOCK thử nghiệm ở bước 3.";
    if (!sourceGroup || !groupHasRole(sourceGroup, "SOURCE"))
      return "Cấp quyền nguồn còn hiệu lực ở bước 4.";
    if (!destinationGroup || !groupHasRole(destinationGroup, "DESTINATION"))
      return "Cấp quyền đích rõ ràng ở bước 4.";
    if (sourceGroup.group_id === destinationGroup.group_id) {
      return "Nhóm nguồn và nhóm đích phải khác nhau.";
    }
    if (!progress.routeName.trim()) return "Nhập tên cho quy tắc.";
    const endpoints = validateRouteSafety({
      sourceChannel: sourceGroup.channel,
      sourceGroupId: sourceGroup.group_id,
      destChannel: destinationGroup.channel,
      destGroupId: destinationGroup.group_id,
      mode: RouteMode.CROSS_GROUP_REPUBLISH,
    });
    return endpoints.valid
      ? ""
      : (endpoints.error ?? "Nguồn hoặc đích không hợp lệ.");
  })();

  async function saveRoute() {
    if (!desktop || routeValidation || !sourceGroup || !destinationGroup)
      return;
    setBusy("route");
    setActionError("");
    setStatusMessage("");
    try {
      const saved = await tauriClient.saveRoute({
        name: progress.routeName.trim(),
        source_channel: sourceGroup.channel,
        source_group_id: sourceGroup.group_id,
        destination_channel: destinationGroup.channel,
        destination_group_id: destinationGroup.group_id,
        mode: RouteMode.CROSS_GROUP_REPUBLISH,
        enabled: false,
        requires_approval: true,
        send_pacing_seconds: 5,
        max_posts_per_hour: 20,
        keyword_filters: [],
      });
      setRoutes((current) => [
        saved,
        ...current.filter((route) => route.id !== saved.id),
      ]);
      updateProgress({ routeId: saved.id, dryRunCompleted: false, step: 6 });
      setStatusMessage("Đã lưu quy tắc đang tắt và yêu cầu duyệt thủ công.");
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  async function runDryRun() {
    if (!desktop || !selectedRoute || !progress.sampleText.trim()) return;
    setBusy("dry-run");
    setActionError("");
    setStatusMessage("");
    setDryRunResult(null);
    try {
      const result = await tauriClient.dryRunRoute({
        route_id: selectedRoute.id,
        sample_text: progress.sampleText.trim(),
      });
      setDryRunResult(result);
      updateProgress({ dryRunCompleted: true });
      setStatusMessage(
        "Chạy thử cục bộ hoàn tất. Không có tin nhắn nào được gửi hoặc đưa vào hàng đợi.",
      );
    } catch (error) {
      updateProgress({ dryRunCompleted: false });
      setActionError(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  const heading = steps[progress.step - 1];
  const stepContent = (() => {
    switch (progress.step) {
      case 1:
        return (
          <div className="space-y-5">
            <div className="rounded-xl border border-primary/20 bg-primary/5 p-4 sm:p-5">
              <p className="text-xs font-semibold tracking-[0.14em] text-primary uppercase">
                Local-first
              </p>
              <h3 className="mt-2 text-lg font-semibold">
                Cấu hình trên thiết bị, kiểm tra trước khi dùng
              </h3>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
                Trình hướng dẫn này không gửi tin. Hồ sơ, quyền nhóm và quy tắc
                được thao tác qua kho dữ liệu cục bộ của ứng dụng; trạng thái
                nào chưa được kiểm tra sẽ luôn được ghi là chưa kiểm tra.
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-border/70 p-4">
                <p className="text-sm font-medium">Duyệt thủ công</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Quy tắc mới sẽ tắt và cần duyệt trước khi đăng.
                </p>
              </div>
              <div className="rounded-xl border border-border/70 p-4">
                <p className="text-sm font-medium">
                  Không nhập thông tin đăng nhập tại đây
                </p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Kết nối live chưa được bật trong trình hướng dẫn này.
                </p>
              </div>
            </div>
            <Button
              onClick={() => {
                updateProgress({ setupAcknowledged: true, step: 2 });
                setStatusMessage("Đã ghi nhận bước giới thiệu cục bộ.");
              }}
            >
              Bắt đầu thiết lập <ArrowRight data-icon="inline-end" />
            </Button>
          </div>
        );
      case 2:
        return (
          <form
            className="space-y-5"
            onSubmit={(event) => {
              event.preventDefault();
              void saveProfile();
            }}
          >
            <Alert>
              <CircleHelp />
              <AlertTitle>Liên kết ở chế độ nháp</AlertTitle>
              <AlertDescription>
                Hồ sơ dùng chế độ DRAFT_AN_REDIR. Trạng thái này không xác minh
                lượt nhấp, đơn hàng hoặc hoa hồng.
              </AlertDescription>
            </Alert>
            {profiles.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Chưa có hồ sơ Shopee cục bộ. Bạn có thể lưu một hồ sơ hoặc tiếp
                tục mà chưa cấu hình.
              </p>
            ) : null}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="onboarding-profile-name">Tên hồ sơ</Label>
                <Input
                  autoComplete="off"
                  className={fieldClassName()}
                  disabled={busy !== null}
                  id="onboarding-profile-name"
                  maxLength={200}
                  onChange={(event) =>
                    updateProgress({
                      profileName: event.currentTarget.value,
                      profileDirty: true,
                    })
                  }
                  value={progress.profileName}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="onboarding-affiliate-id">
                  Affiliate ID · 1–20 chữ số
                </Label>
                <Input
                  autoComplete="off"
                  className={fieldClassName()}
                  disabled={busy !== null}
                  id="onboarding-affiliate-id"
                  inputMode="numeric"
                  maxLength={20}
                  onChange={(event) =>
                    updateProgress({
                      affiliateId: event.currentTarget.value,
                      profileDirty: true,
                    })
                  }
                  value={progress.affiliateId}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="onboarding-sub-id">
                  Sub ID · chữ, số, _ hoặc -
                </Label>
                <Input
                  autoComplete="off"
                  className={fieldClassName()}
                  disabled={busy !== null}
                  id="onboarding-sub-id"
                  maxLength={64}
                  onChange={(event) =>
                    updateProgress({
                      subId: event.currentTarget.value,
                      profileDirty: true,
                    })
                  }
                  value={progress.subId}
                />
              </div>
            </div>
            {profileError ? (
              <p className="text-sm text-destructive" role="alert">
                {profileError}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={
                  !desktop ||
                  busy !== null ||
                  loading ||
                  profileState !== "ready"
                }
                type="submit"
              >
                {busy === "profile" ? "Đang lưu…" : "Lưu hồ sơ và tiếp tục"}
              </Button>
              <Button
                onClick={() => {
                  updateProgress({ step: 3 });
                  setStatusMessage(
                    "Đã bỏ qua hồ sơ. Các bước cần hồ sơ vẫn sẽ báo chưa cấu hình.",
                  );
                }}
                type="button"
                variant="outline"
              >
                Tiếp tục khi chưa có hồ sơ
              </Button>
            </div>
          </form>
        );
      case 3:
        return (
          <div className="space-y-5">
            <div className="space-y-3">
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-primary/40 bg-primary/5 p-4">
                <input
                  checked={progress.connectorChoice === "MOCK"}
                  className="mt-1 size-4 accent-primary"
                  name="onboarding-connector"
                  onChange={() =>
                    updateProgress({
                      connectorChoice: "MOCK",
                      connectorReviewed: false,
                    })
                  }
                  type="radio"
                  value="MOCK"
                />
                <span>
                  <span className="block text-sm font-medium">
                    Chế độ MOCK thử nghiệm
                  </span>
                  <span className="mt-1 block text-sm text-muted-foreground">
                    Không đăng nhập tài khoản thật và không gọi dịch vụ bên
                    ngoài.
                  </span>
                </span>
              </label>
              <label className="flex cursor-not-allowed items-start gap-3 rounded-xl border border-border/70 p-4 opacity-70">
                <input
                  checked={false}
                  className="mt-1 size-4"
                  disabled
                  name="onboarding-connector"
                  readOnly
                  type="radio"
                  value="ZALO_PERSONAL"
                />
                <span>
                  <span className="block text-sm font-medium">
                    Zalo cá nhân thử nghiệm · không nằm trong thiết lập MOCK
                  </span>
                  <span className="mt-1 block text-sm text-muted-foreground">
                    API chưa chính thức; thiết lập live bị khóa trong
                    onboarding. Connector mặc định tắt; không nhập tài khoản
                    hoặc mã QR tại đây.
                  </span>
                </span>
              </label>
            </div>
            {selectedMockAccount ? (
              <Alert>
                <AlertTitle>Tài khoản MOCK cục bộ đã lưu</AlertTitle>
                <AlertDescription>
                  {selectedMockAccount.display_name} · trạng thái{" "}
                  {selectedMockAccount.status}. Trạng thái này lấy từ ứng dụng
                  cục bộ và không đồng nghĩa với quyền nhóm.
                </AlertDescription>
              </Alert>
            ) : (
              <Alert>
                <AlertTitle>Chưa có tài khoản MOCK thử nghiệm</AlertTitle>
                <AlertDescription>
                  Không có tài khoản kiểm thử cục bộ để tải nhóm. Bạn có thể
                  tiếp tục; các bước sau sẽ giữ trạng thái chưa cấu hình.
                </AlertDescription>
              </Alert>
            )}
            <Button
              onClick={() => {
                updateProgress({ connectorReviewed: true, step: 4 });
                setStatusMessage(
                  "Đã chọn chế độ MOCK. Chưa thiết lập hoặc kết nối tài khoản nào.",
                );
              }}
            >
              Tiếp tục với MOCK <ArrowRight data-icon="inline-end" />
            </Button>
          </div>
        );
      case 4:
        return (
          <div className="space-y-5">
            <Alert>
              <AlertTitle>Khám phá nhóm không cấp quyền</AlertTitle>
              <AlertDescription>
                Chỉ tài khoản MOCK thử nghiệm được phép tải trong trình hướng
                dẫn. Quyền nguồn và đích cần được chọn, giải thích và lưu riêng.
              </AlertDescription>
            </Alert>
            {accounts.filter(isMockTestAccount).length > 1 ? (
              <div className="space-y-2">
                <Label htmlFor="onboarding-mock-account">
                  Tài khoản MOCK thử nghiệm
                </Label>
                <select
                  className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                  disabled={busy !== null}
                  id="onboarding-mock-account"
                  onChange={(event) => {
                    setGroups([]);
                    setGroupState("loading");
                    setGroupError("");
                    updateProgress({
                      mockAccountId: event.currentTarget.value,
                      sourceGroupId: "",
                      destinationGroupId: "",
                      routeId: "",
                      dryRunCompleted: false,
                    });
                  }}
                  value={progress.mockAccountId}
                >
                  {accounts.filter(isMockTestAccount).map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.display_name}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            {!selectedMockAccount ? (
              <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
                Chưa có tài khoản MOCK cục bộ để xem nhóm. Không có quyền nào
                được suy ra.
              </p>
            ) : null}
            {selectedMockAccount ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm text-muted-foreground">
                    {groupState === "loading"
                      ? "Đang đọc nhóm cục bộ…"
                      : `${groups.length} nhóm trong tài khoản MOCK được chọn`}
                  </p>
                  <Button
                    disabled={busy !== null || groupState === "loading"}
                    onClick={() => void syncMockGroups()}
                    size="sm"
                    variant="outline"
                  >
                    <RefreshCw data-icon="inline-start" />
                    {busy === "groups" ? "Đang tải nhóm…" : "Tải nhóm MOCK"}
                  </Button>
                </div>
                {groupState === "error" ? (
                  <Alert variant="destructive">
                    <AlertTitle>Không thể tải nhóm MOCK</AlertTitle>
                    <AlertDescription>{groupError}</AlertDescription>
                  </Alert>
                ) : null}
                {groupState === "loading" ? (
                  <Skeleton className="h-16 w-full" />
                ) : null}
                {groupState === "empty" ? (
                  <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
                    Chưa phát hiện nhóm cho tài khoản MOCK này. Tải nhóm thử
                    nghiệm hoặc tiếp tục mà chưa cấp quyền.
                  </p>
                ) : null}
                {groupState === "ready" ? (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="onboarding-source-group">
                        Nhóm nguồn · đọc nội dung
                      </Label>
                      <select
                        className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                        disabled={busy !== null}
                        id="onboarding-source-group"
                        onChange={(event) =>
                          updateProgress({
                            sourceGroupId: event.currentTarget.value,
                            routeId: "",
                            dryRunCompleted: false,
                          })
                        }
                        value={progress.sourceGroupId}
                      >
                        <option value="">Chọn nhóm nguồn</option>
                        {groups.map((group) => (
                          <option key={group.id} value={group.group_id}>
                            {group.group_name} ·{" "}
                            {group.role === GroupRole.UNAUTHORIZED
                              ? "chưa cấp quyền"
                              : group.role}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="onboarding-destination-group">
                        Nhóm đích · nơi đăng bản nháp
                      </Label>
                      <select
                        className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                        disabled={busy !== null}
                        id="onboarding-destination-group"
                        onChange={(event) =>
                          updateProgress({
                            destinationGroupId: event.currentTarget.value,
                            routeId: "",
                            dryRunCompleted: false,
                          })
                        }
                        value={progress.destinationGroupId}
                      >
                        <option value="">Chọn nhóm đích</option>
                        {groups.map((group) => (
                          <option key={group.id} value={group.group_id}>
                            {group.group_name} ·{" "}
                            {group.role === GroupRole.UNAUTHORIZED
                              ? "chưa cấp quyền"
                              : group.role}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                ) : null}
                {groups.length ? (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="onboarding-source-expiry">
                        Thời hạn đồng ý nhận tin nguồn
                      </Label>
                      <Input
                        className={fieldClassName()}
                        disabled={busy !== null}
                        id="onboarding-source-expiry"
                        min={defaultSourceExpiry()}
                        onChange={(event) =>
                          updateProgress({
                            sourceExpiresAt: event.currentTarget.value,
                          })
                        }
                        type="datetime-local"
                        value={progress.sourceExpiresAt}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="onboarding-permission-reason">
                        Lý do cấp quyền · ít nhất 8 ký tự
                      </Label>
                      <Textarea
                        id="onboarding-permission-reason"
                        disabled={busy !== null}
                        maxLength={2000}
                        onChange={(event) =>
                          updateProgress({
                            permissionReason: event.currentTarget.value,
                          })
                        }
                        placeholder="Ví dụ: Chủ nhóm đồng ý thử nghiệm quy trình duyệt thủ công."
                        value={progress.permissionReason}
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <Button
                        disabled={
                          busy !== null ||
                          groupState !== "ready" ||
                          !sourceGroup ||
                          !destinationGroup
                        }
                        onClick={() => void saveGroupPermissions()}
                        type="button"
                      >
                        {busy === "permissions"
                          ? "Đang lưu quyền…"
                          : "Lưu quyền nguồn và đích"}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
            <Button
              onClick={() => {
                updateProgress({ step: 5 });
                setStatusMessage(
                  "Tiếp tục khi chưa cấp quyền; quy tắc sẽ bị chặn cho đến khi có quyền rõ ràng.",
                );
              }}
              variant="outline"
            >
              Tiếp tục khi chưa cấp quyền
            </Button>
          </div>
        );
      case 5:
        return (
          <div className="space-y-5">
            <Alert>
              <AlertTitle>Quy tắc mới luôn an toàn mặc định</AlertTitle>
              <AlertDescription>
                Quy tắc được tạo ở trạng thái tắt và yêu cầu duyệt. Việc tạo quy
                tắc không bật gửi tự động.
              </AlertDescription>
            </Alert>
            <div className="space-y-2">
              <Label htmlFor="onboarding-route-name">Tên quy tắc</Label>
              <Input
                className={fieldClassName()}
                disabled={busy !== null}
                id="onboarding-route-name"
                maxLength={200}
                onChange={(event) =>
                  updateProgress({ routeName: event.currentTarget.value })
                }
                value={progress.routeName}
              />
            </div>
            {routeValidation ? (
              <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
                Chưa thể tạo quy tắc: {routeValidation}
              </p>
            ) : null}
            {selectedRoute ? (
              <p className="text-sm text-muted-foreground">
                Đang dùng quy tắc cục bộ: {selectedRoute.name} · TẮT · cần
                duyệt.
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={
                  !desktop ||
                  Boolean(routeValidation) ||
                  busy !== null ||
                  loading
                }
                onClick={() => void saveRoute()}
              >
                {busy === "route" ? "Đang lưu…" : "Lưu quy tắc và chạy thử"}
              </Button>
              {!selectedRoute ? (
                <Button
                  onClick={() => goToStep(6)}
                  type="button"
                  variant="outline"
                >
                  Xem bước chạy thử
                </Button>
              ) : null}
            </div>
          </div>
        );
      case 6:
        return (
          <div className="space-y-5">
            <Alert>
              <AlertTitle>Chỉ đánh giá cục bộ</AlertTitle>
              <AlertDescription>
                Chạy thử gọi bộ đánh giá của ứng dụng để xem kết quả. Nó không
                tạo hàng đợi và không gửi tin nhắn.
              </AlertDescription>
            </Alert>
            <div className="space-y-2">
              <Label htmlFor="onboarding-sample-message">
                Nội dung thử nghiệm
              </Label>
              <Textarea
                className="min-h-28"
                disabled={busy !== null}
                id="onboarding-sample-message"
                maxLength={4000}
                onChange={(event) => {
                  updateProgress({
                    sampleText: event.currentTarget.value,
                    dryRunCompleted: false,
                  });
                  setDryRunResult(null);
                }}
                value={progress.sampleText}
              />
            </div>
            {!selectedRoute ? (
              <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
                Chưa có quy tắc cục bộ đang tắt và yêu cầu duyệt để chạy thử.
                Hãy cấp quyền rõ ràng ở bước 4 rồi lưu quy tắc ở bước 5.
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">
                Quy tắc được chọn: {selectedRoute.name} · TẮT · yêu cầu duyệt.
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={
                  !desktop ||
                  !selectedRoute ||
                  !progress.sampleText.trim() ||
                  busy !== null
                }
                onClick={() => void runDryRun()}
              >
                {busy === "dry-run" ? "Đang chạy thử…" : "Chạy thử cục bộ"}
              </Button>
              <Button
                onClick={() => {
                  updateProgress({ step: 1 });
                  setStatusMessage(
                    "Đã mở lại bước đầu. Tiến độ vẫn được lưu cục bộ.",
                  );
                }}
                variant="outline"
              >
                Bắt đầu lại từ bước 1
              </Button>
            </div>
            {dryRunResult ? (
              <Card size="sm">
                <CardHeader>
                  <div className="flex flex-wrap items-center gap-2">
                    <CardTitle>Kết quả chạy thử</CardTitle>
                    <Badge
                      variant={dryRunResult.matched ? "secondary" : "outline"}
                    >
                      {dryRunResult.matched ? "Có khớp" : "Không khớp"}
                    </Badge>
                    <Badge variant="outline">Không gửi</Badge>
                  </div>
                  <CardDescription>
                    {dryRunResult.reason ??
                      "Đánh giá xong trong ứng dụng cục bộ."}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <p className="text-sm">
                    Kết quả giả lập hàng đợi:{" "}
                    {dryRunResult.would_queue
                      ? "Có thể cần duyệt"
                      : "Không đưa vào hàng đợi"}
                    . Đây chỉ là dự đoán, không phải thao tác gửi.
                  </p>
                  {dryRunResult.variant_warning ? (
                    <p className="text-sm text-amber-700 dark:text-amber-300">
                      Cảnh báo biến thể: {dryRunResult.variant_warning}
                    </p>
                  ) : null}
                  {dryRunResult.parsed_urls.length ? (
                    <ul className="list-inside list-disc break-all text-sm text-muted-foreground">
                      {dryRunResult.parsed_urls.map((url) => (
                        <li key={url}>{url}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      Không tìm thấy liên kết phù hợp.
                    </p>
                  )}
                  {dryRunResult.output_caption_preview ? (
                    <div className="rounded-lg border border-border/70 p-3">
                      <p className="text-xs font-medium text-muted-foreground">
                        Bản xem trước
                      </p>
                      <p className="mt-2 whitespace-pre-wrap text-sm">
                        {dryRunResult.output_caption_preview}
                      </p>
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            ) : null}
            <Link
              className={buttonVariants({ variant: "outline" })}
              onClick={() =>
                setStatusMessage(
                  progress.dryRunCompleted
                    ? "Đã rời trình hướng dẫn sau khi chạy thử cục bộ; không có tin nào được gửi."
                    : "Đã rời trình hướng dẫn trước khi hoàn tất. Trạng thái chưa chạy thử vẫn được giữ.",
                )
              }
              to="/dashboard"
            >
              Mở Tổng quan <ArrowRight data-icon="inline-end" />
            </Link>
          </div>
        );
    }
  })();

  return (
    <section className="space-y-6" data-testid="onboarding-page">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline">Thiết lập · 6 bước</Badge>
            <span className="text-sm text-muted-foreground">
              {completedCount}/{STEP_COUNT} bước đã xác nhận
            </span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Thiết lập ban đầu
          </h1>
          <p className="text-sm leading-6 text-muted-foreground">
            Tạo cấu hình local-first theo từng bước. Bất kỳ mục chưa xác minh
            nào vẫn hiện rõ là chưa cấu hình.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            disabled={!desktop || loading || busy !== null}
            onClick={() => void refresh()}
            size="sm"
            variant="outline"
          >
            <RefreshCw data-icon="inline-start" /> Làm mới
          </Button>
          <Link
            className={buttonVariants({ size: "sm", variant: "ghost" })}
            to="/dashboard"
          >
            Bỏ qua đến Tổng quan
          </Link>
        </div>
      </header>

      {!desktop ? (
        <Alert>
          <AlertTitle>Cần ứng dụng desktop để đọc cấu hình đã lưu</AlertTitle>
          <AlertDescription>
            Trang này đang ở chế độ xem trình duyệt. Các thao tác lưu, cấp quyền
            và chạy thử bị tắt; tiến độ ở đây lưu trong trình duyệt này và không
            đại diện trạng thái ứng dụng desktop.
          </AlertDescription>
        </Alert>
      ) : null}
      {dataState === "loading" ? (
        <div
          aria-label="Đang tải cấu hình cục bộ"
          className="space-y-2"
          role="status"
        >
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : null}
      {dataState === "error" ? (
        <Alert variant="destructive">
          <AlertTitle>Không thể đọc cấu hình cục bộ</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{pageError || "Hãy thử tải lại dữ liệu."}</span>
            <Button
              disabled={loading}
              onClick={() => void refresh()}
              size="sm"
              variant="outline"
            >
              Thử lại
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {dataState === "ready" && pageError ? (
        <Alert variant="destructive">
          <AlertTitle>Một số cấu hình chưa tải được</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{pageError}</span>
            <Button
              disabled={loading || busy !== null}
              onClick={() => void refresh()}
              size="sm"
              variant="outline"
            >
              Thử tải lại
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {storageError ? (
        <Alert variant="destructive">
          <AlertTitle>Không lưu được tiến độ trong trình duyệt</AlertTitle>
          <AlertDescription>
            Tiến độ có thể mất khi đóng trang này. Dữ liệu cấu hình ứng dụng
            không bị thay đổi.
          </AlertDescription>
        </Alert>
      ) : null}
      {actionError ? (
        <Alert role="alert" variant="destructive">
          <AlertTitle>Thao tác chưa hoàn tất</AlertTitle>
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      ) : null}
      <p aria-live="polite" className="sr-only">
        {statusMessage}
      </p>

      <div className="grid gap-5 lg:grid-cols-[minmax(15rem,0.32fr)_minmax(0,0.68fr)]">
        <nav
          aria-label="Các bước thiết lập"
          className="lg:sticky lg:top-6 lg:self-start"
        >
          <ol className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-1 lg:gap-0">
            {steps.map((step, index) => (
              <li className="relative" key={step.number}>
                {index < steps.length - 1 ? (
                  <span
                    aria-hidden="true"
                    className="absolute top-11 left-5 hidden h-[calc(100%-0.5rem)] w-px bg-border lg:block"
                  />
                ) : null}
                <button
                  aria-current={
                    progress.step === step.number ? "step" : undefined
                  }
                  aria-label={`Bước ${step.number} trên ${STEP_COUNT}: ${step.title}${completed[step.number - 1] ? " · Đã xác nhận" : " · Chưa xác nhận"}`}
                  className={`relative flex min-h-16 w-full items-start gap-3 rounded-xl border p-3 text-left transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 ${progress.step === step.number ? "border-primary/40 bg-primary/5" : "border-transparent hover:border-border hover:bg-muted/50"}`}
                  disabled={busy !== null}
                  onClick={() => goToStep(step.number)}
                  type="button"
                >
                  <span
                    className={`mt-0.5 grid size-7 shrink-0 place-items-center rounded-full border text-xs font-semibold ${completed[step.number - 1] ? "border-primary bg-primary text-primary-foreground" : progress.step === step.number ? "border-primary text-primary" : "border-border text-muted-foreground"}`}
                  >
                    {completed[step.number - 1] ? (
                      <Check aria-hidden="true" className="size-4" />
                    ) : (
                      step.number
                    )}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">
                      {step.title}
                    </span>
                    <span className="mt-0.5 hidden text-xs leading-5 text-muted-foreground lg:block">
                      {step.hint}
                    </span>
                    <span className="mt-1 block text-xs text-muted-foreground">
                      {completed[step.number - 1]
                        ? "Đã xác nhận"
                        : "Chưa xác nhận"}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </nav>

        <Card className="min-w-0">
          <CardHeader className="border-b border-border/70">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <p className="text-xs font-semibold tracking-[0.12em] text-muted-foreground uppercase">
                  Bước {progress.step} / {STEP_COUNT}
                </p>
                <h2
                  ref={headingRef}
                  tabIndex={-1}
                  className="font-heading text-base leading-snug font-medium outline-none"
                >
                  {heading.title}
                </h2>
                <CardDescription>{heading.hint}</CardDescription>
              </div>
              <Badge
                variant={completed[progress.step - 1] ? "secondary" : "outline"}
              >
                {completed[progress.step - 1] ? "Đã xác nhận" : "Chưa xác nhận"}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-6 p-4 sm:p-6">
            {stepContent}
            {progress.step > 1 ? (
              <div className="border-t border-border/70 pt-4">
                <Button
                  disabled={busy !== null}
                  onClick={() => goToStep((progress.step - 1) as StepNumber)}
                  size="sm"
                  variant="ghost"
                >
                  <ArrowLeft data-icon="inline-start" /> Quay lại bước trước
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </section>
  );
}
