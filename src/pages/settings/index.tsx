import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  AffiliateConverterMode,
  MARKETPLACE_CAPABILITIES,
  MARKETPLACE_SUPPORT_LABELS,
  createIsoUtcTimestamp,
  type AffiliateProfile,
  type AppStatusDto,
  type ChannelAccount,
  type CleanupSchedule,
} from "@bonbon/contracts";
import {
  AlertTriangle,
  Archive,
  Download,
  LockKeyhole,
  Moon,
  RotateCcw,
  Save,
  Sun,
  Trash2,
} from "lucide-react";

import { CloseToTraySetting } from "@/components/shell/close-to-tray-setting";
import { useTheme } from "@/components/theme-provider";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { tauriClient, TauriClientError } from "@/lib/tauri-client";

const retentionFields = [
  { key: "source_messages_days", label: "Tin nhắn nguồn (ngày)" },
  { key: "deals_days", label: "Deal (ngày)" },
  { key: "completed_jobs_days", label: "Công việc đã hoàn tất (ngày)" },
  { key: "activity_events_days", label: "Nhật ký hoạt động (ngày)" },
] as const;

type RetentionKey = (typeof retentionFields)[number]["key"];
type RetentionDays = Record<RetentionKey, string>;
type ThemeChoice = "system" | "light" | "dark";
type ProfileForm = {
  id?: string;
  name: string;
  affiliate_id: string;
  default_sub_id: string;
  converter_mode: AffiliateProfile["converter_mode"];
  enabled: boolean;
  is_default: boolean;
};
type PurgeTarget = "EXPIRED" | "ALL_MESSAGES" | "ALL_HISTORY";
type ConfirmAction =
  | { kind: "restore"; backupId: string }
  | { kind: "cleanup" }
  | { kind: "cleanup-exports" }
  | { kind: "purge"; target: PurgeTarget; olderThanDays?: number }
  | { kind: "logout"; account: ChannelAccount }
  | { kind: "delete-profile"; profile: AffiliateProfile }
  | null;

const emptyProfileForm = (): ProfileForm => ({
  name: "",
  affiliate_id: "",
  default_sub_id: "",
  converter_mode: AffiliateConverterMode.DRAFT_AN_REDIR,
  enabled: true,
  is_default: false,
});

function isDesktopWebView() {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function errorMessage(error: unknown) {
  return error instanceof TauriClientError
    ? error.message
    : "Không thể hoàn tất thao tác. Dữ liệu hiện tại vẫn được giữ nguyên.";
}

function defaultDateRange() {
  const toInputDate = (date: Date) => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  };
  const today = new Date();
  const monthAgo = new Date(today);
  monthAgo.setDate(today.getDate() - 30);
  return { from: toInputDate(monthAgo), to: toInputDate(today) };
}

function localDateBoundary(value: string, endOfDay: boolean) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(
    endOfDay ? 23 : 0,
    endOfDay ? 59 : 0,
    endOfDay ? 59 : 0,
    endOfDay ? 999 : 0,
  );
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date;
}

function profileValidationMessage(profile: ProfileForm) {
  if (!profile.name.trim() || profile.name.trim().length > 200) {
    return "Tên hồ sơ phải có từ 1 đến 200 ký tự.";
  }
  if (!/^\d{1,20}$/.test(profile.affiliate_id.trim())) {
    return "Affiliate ID chỉ được gồm 1–20 chữ số.";
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(profile.default_sub_id.trim())) {
    return "Sub ID chỉ được gồm 1–64 chữ cái, chữ số, dấu gạch dưới hoặc gạch ngang.";
  }
  if (profile.converter_mode === AffiliateConverterMode.OFFICIAL_API) {
    return "Official API hiện chưa khả dụng vì ứng dụng chưa có cấu hình thông tin xác thực.";
  }
  return "";
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Không rõ thời gian"
    : date.toLocaleString("vi-VN");
}

export function SettingsPage() {
  const [desktop] = useState(isDesktopWebView);
  const { theme, setTheme } = useTheme();
  const [appStatus, setAppStatus] = useState<AppStatusDto | null>(null);
  const [accounts, setAccounts] = useState<ChannelAccount[]>([]);
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [backups, setBackups] = useState<
    Awaited<ReturnType<typeof tauriClient.listBackups>>
  >([]);
  const [backupsLoaded, setBackupsLoaded] = useState(false);
  const [profiles, setProfiles] = useState<AffiliateProfile[]>([]);
  const [profilesLoaded, setProfilesLoaded] = useState(false);
  const [days, setDays] = useState<RetentionDays>({
    source_messages_days: "7",
    deals_days: "30",
    completed_jobs_days: "14",
    activity_events_days: "30",
  });
  const [policyLoaded, setPolicyLoaded] = useState(false);
  const [policyDefault, setPolicyDefault] = useState(true);
  const [schedule, setSchedule] = useState<CleanupSchedule>("MANUAL");
  const [lastCleanupAt, setLastCleanupAt] = useState<string | null>(null);
  const [dateRange, setDateRange] = useState(defaultDateRange);
  const [purgeAge, setPurgeAge] = useState("30");
  const [loading, setLoading] = useState(desktop);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const [statusMessage, setStatusMessage] = useState("");
  const [error, setError] = useState("");
  const [profileForm, setProfileForm] = useState<ProfileForm>(emptyProfileForm);
  const [profileFormError, setProfileFormError] = useState("");
  const [profileSaving, setProfileSaving] = useState(false);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const loadGeneration = useRef(0);
  const actionBusy = loading || busy !== null || profileSaving;

  const refresh = useCallback(async () => {
    if (!desktop) return;
    const generation = ++loadGeneration.current;
    setLoading(true);
    setError("");
    setStatusMessage("");
    const results = await Promise.allSettled([
      tauriClient.getAppStatus(),
      tauriClient.listAccounts(),
      tauriClient.listBackups(),
      tauriClient.getRetentionPolicy(),
      tauriClient.listAffiliateProfiles({
        limit: 100,
        offset: 0,
        marketplace: "SHOPEE",
      }),
    ]);
    if (generation !== loadGeneration.current) return;

    const failures: string[] = [];
    const [
      statusResult,
      accountsResult,
      backupsResult,
      policyResult,
      profilesResult,
    ] = results;
    if (statusResult.status === "fulfilled") setAppStatus(statusResult.value);
    else failures.push("trạng thái hoạt động");

    if (accountsResult.status === "fulfilled") {
      setAccounts(accountsResult.value);
      setAccountsLoaded(true);
    } else failures.push("tài khoản đã lưu");

    if (backupsResult.status === "fulfilled") {
      setBackups(backupsResult.value);
      setBackupsLoaded(true);
    } else failures.push("bản sao lưu");

    if (policyResult.status === "fulfilled") {
      setDays({
        source_messages_days: String(policyResult.value.source_messages_days),
        deals_days: String(policyResult.value.deals_days),
        completed_jobs_days: String(policyResult.value.completed_jobs_days),
        activity_events_days: String(policyResult.value.activity_events_days),
      });
      setPolicyDefault(policyResult.value.is_default);
      setSchedule(policyResult.value.schedule);
      setLastCleanupAt(policyResult.value.last_cleanup_at ?? null);
      setPolicyLoaded(true);
    } else failures.push("chính sách lưu trữ");

    if (profilesResult.status === "fulfilled") {
      setProfiles(profilesResult.value.items);
      setProfilesLoaded(true);
    } else failures.push("hồ sơ tiếp thị");

    setError(
      failures.length
        ? `Không thể tải ${failures.join(", ")}. Hãy thử làm mới.`
        : "",
    );
    setLoading(false);
  }, [desktop]);

  useEffect(() => {
    void Promise.resolve().then(() => refresh());
    return () => {
      loadGeneration.current += 1;
    };
  }, [refresh]);

  useEffect(() => {
    if (confirmAction) cancelButtonRef.current?.focus();
  }, [confirmAction]);

  async function createBackup() {
    setBusy("backup");
    setError("");
    setStatusMessage("");
    try {
      const artifact = await tauriClient.backupDatabase();
      setBackups((current) => [
        artifact,
        ...current.filter((item) => item.id !== artifact.id),
      ]);
      setBackupsLoaded(true);
      setStatusMessage(
        "Đã tạo bản sao lưu SQLite nhất quán. Tài khoản được khôi phục sẽ cần kết nối lại.",
      );
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  function retentionValues() {
    const values = Object.fromEntries(
      retentionFields.map(({ key }) => [key, Number(days[key])]),
    ) as Record<RetentionKey, number>;
    if (
      retentionFields.some(
        ({ key }) =>
          !Number.isInteger(values[key]) ||
          values[key] < 1 ||
          values[key] > 3650,
      )
    ) {
      setError("Mỗi thời hạn lưu trữ phải là số nguyên từ 1 đến 3650 ngày.");
      return null;
    }
    return values;
  }

  async function saveRetention() {
    const values = retentionValues();
    if (!values) return;
    setBusy("retention");
    setError("");
    setStatusMessage("");
    try {
      const policy = await tauriClient.setRetentionPolicy({
        ...values,
        schedule,
      });
      setPolicyDefault(policy.is_default);
      setSchedule(policy.schedule);
      setLastCleanupAt(policy.last_cleanup_at ?? null);
      setPolicyLoaded(true);
      setStatusMessage("Đã lưu thời hạn và lịch dọn dữ liệu.");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  function exportDateRange() {
    const fromDate = localDateBoundary(dateRange.from, false);
    const toDate = localDateBoundary(dateRange.to, true);
    if (!fromDate || !toDate || dateRange.from > dateRange.to) {
      return null;
    }
    return { from: fromDate, to: toDate };
  }

  async function exportActivity() {
    const range = exportDateRange();
    if (!range) {
      setError(
        "Chọn khoảng ngày hợp lệ; ngày bắt đầu phải trước hoặc bằng ngày kết thúc.",
      );
      return;
    }
    setBusy("export");
    setError("");
    setStatusMessage("");
    try {
      const result = await tauriClient.exportActivity({
        from: createIsoUtcTimestamp(range.from),
        to: createIsoUtcTimestamp(range.to),
      });
      setStatusMessage(
        `Đã xuất ${result.row_count} dòng nhật ký đã che dữ liệu nhạy cảm: ${result.csv_path}`,
      );
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const validation = profileValidationMessage(profileForm);
    if (validation) {
      setProfileFormError(validation);
      return;
    }
    setProfileSaving(true);
    setError("");
    setProfileFormError("");
    setStatusMessage("");
    const payload = {
      name: profileForm.name.trim(),
      marketplace: "SHOPEE" as const,
      affiliate_id: profileForm.affiliate_id.trim(),
      default_sub_id: profileForm.default_sub_id.trim(),
      converter_mode: profileForm.converter_mode,
      enabled: profileForm.enabled,
      is_default: profileForm.is_default,
    };
    try {
      const saved = profileForm.id
        ? await tauriClient.updateAffiliateProfile({
            id: profileForm.id,
            ...payload,
          })
        : await tauriClient.createAffiliateProfile(payload);
      setProfiles((current) => [
        saved,
        ...current
          .filter((profile) => profile.id !== saved.id)
          .map((profile) =>
            saved.is_default ? { ...profile, is_default: false } : profile,
          ),
      ]);
      setProfilesLoaded(true);
      setProfileForm(emptyProfileForm());
      setStatusMessage(
        profileForm.id
          ? "Đã cập nhật hồ sơ tiếp thị."
          : "Đã tạo hồ sơ tiếp thị.",
      );
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setProfileSaving(false);
    }
  }

  function editProfile(profile: AffiliateProfile) {
    setProfileForm({
      id: profile.id,
      name: profile.name,
      affiliate_id: profile.affiliate_id,
      default_sub_id: profile.default_sub_id,
      converter_mode: profile.converter_mode,
      enabled: profile.enabled,
      is_default: profile.is_default,
    });
    setProfileFormError("");
  }

  async function confirmPendingAction() {
    if (!confirmAction) return;
    setBusy("confirmation");
    setError("");
    setStatusMessage("");
    try {
      switch (confirmAction.kind) {
        case "restore": {
          const result = await tauriClient.restoreDatabase({
            backup_id: confirmAction.backupId,
          });
          if (!result.restored)
            throw new Error("Bản sao lưu chưa được khôi phục.");
          await refresh();
          setStatusMessage(
            `Đã khôi phục dữ liệu. ${result.accounts_disconnected} tài khoản cần kết nối lại.`,
          );
          break;
        }
        case "cleanup": {
          const result = await tauriClient.runRetentionCleanup();
          setLastCleanupAt(result.completed_at);
          const total =
            result.jobs_deleted +
            result.deals_deleted +
            result.source_messages_deleted +
            result.activity_events_deleted;
          setStatusMessage(
            `Đã dọn ${total} bản ghi quá hạn theo chính sách đã lưu.`,
          );
          break;
        }
        case "cleanup-exports": {
          const result = await tauriClient.cleanupActivityExports();
          setStatusMessage(
            `Đã xóa ${result.deleted_count} tệp CSV xuất nhật ký (giải phóng ${(result.bytes_freed / 1024).toFixed(1)} KB).`,
          );
          break;
        }
        case "purge": {
          const result = await tauriClient.purgeData({
            target: confirmAction.target,
            ...(confirmAction.olderThanDays
              ? { older_than_days: confirmAction.olderThanDays }
              : {}),
          });
          setStatusMessage(
            `Đã xóa ${result.rows_deleted} bản ghi${result.vacuum_completed ? " và tối ưu cơ sở dữ liệu" : ""}.`,
          );
          break;
        }
        case "logout": {
          const result = await tauriClient.logoutAccount({
            account_id: confirmAction.account.id,
          });
          if (!result.success)
            throw new Error("Ứng dụng chưa xác nhận việc ngắt kết nối.");
          setAccounts((current) =>
            current.map((account) =>
              account.id === confirmAction.account.id
                ? { ...account, status: "DISCONNECTED" }
                : account,
            ),
          );
          setStatusMessage(
            `Đã ngắt kết nối ${confirmAction.account.display_name}.`,
          );
          break;
        }
        case "delete-profile": {
          const result = await tauriClient.deleteAffiliateProfile({
            id: confirmAction.profile.id,
          });
          if (!result.success)
            throw new Error("Ứng dụng chưa xác nhận việc xóa hồ sơ.");
          setProfiles((current) =>
            current.filter(
              (profile) => profile.id !== confirmAction.profile.id,
            ),
          );
          if (profileForm.id === confirmAction.profile.id)
            setProfileForm(emptyProfileForm());
          setStatusMessage(`Đã xóa hồ sơ ${confirmAction.profile.name}.`);
          break;
        }
      }
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(null);
      setConfirmAction(null);
    }
  }

  async function togglePause(paused: boolean) {
    setBusy("pause");
    setError("");
    setStatusMessage("");
    try {
      const result = await tauriClient.setKillSwitch({ paused });
      setAppStatus(result);
      setStatusMessage(
        paused
          ? "Đã tạm dừng xử lý và gửi tự động."
          : "Đã tiếp tục xử lý theo cấu hình hiện tại.",
      );
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  const validExportRange = exportDateRange() !== null;
  const dialogCopy = (() => {
    if (!confirmAction)
      return {
        title: "Xác nhận thao tác",
        description: "Kiểm tra tác động trước khi tiếp tục.",
        action: "Xác nhận",
      };
    switch (confirmAction.kind) {
      case "restore":
        return {
          title: "Khôi phục bản sao lưu?",
          description:
            "Thao tác sẽ thay thế dữ liệu cục bộ hiện tại bằng bản sao lưu đã kiểm tra. Các tài khoản sẽ cần kết nối lại.",
          action: "Khôi phục",
        };
      case "cleanup":
        return {
          title: "Dọn dữ liệu quá hạn?",
          description:
            "Các bản ghi quá hạn theo chính sách lưu trữ đã lưu sẽ bị xóa. Hãy tạo bản sao lưu nếu bạn cần giữ lại dữ liệu.",
          action: "Dọn dữ liệu",
        };
      case "cleanup-exports":
        return {
          title: "Xóa các tệp CSV xuất nhật ký?",
          description:
            "Thao tác sẽ xóa tất cả các tệp activity-*.csv đã xuất trong thư mục exports. Cơ sở dữ liệu và các cấu hình khác không bị ảnh hưởng.",
          action: "Xóa tệp CSV đã xuất",
        };
      case "purge": {
        const descriptions: Record<PurgeTarget, string> = {
          EXPIRED: `Xóa tin nhắn nguồn cũ hơn ${confirmAction.olderThanDays ?? 1} ngày.`,
          ALL_MESSAGES:
            "Xóa toàn bộ tin nhắn nguồn đã lưu. Deal, công việc, tài khoản và cấu hình vẫn được giữ.",
          ALL_HISTORY:
            "Xóa toàn bộ công việc, deal, tin nhắn nguồn và nhật ký hoạt động. Tài khoản và cấu hình vẫn được giữ.",
        };
        return {
          title: "Xóa dữ liệu cục bộ?",
          description: `${descriptions[confirmAction.target]} Thao tác không thể hoàn tác.`,
          action: "Xóa vĩnh viễn",
        };
      }
      case "logout":
        return {
          title: "Ngắt kết nối tài khoản?",
          description: `Phiên đăng nhập của ${confirmAction.account.display_name} sẽ bị xóa khỏi ứng dụng. Bạn có thể kết nối lại sau.`,
          action: "Ngắt kết nối",
        };
      case "delete-profile":
        return {
          title: "Xóa hồ sơ tiếp thị?",
          description: `Xóa hồ sơ “${confirmAction.profile.name}”. Các deal đã lưu không bị xóa.`,
          action: "Xóa hồ sơ",
        };
    }
  })();

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-muted-foreground">Tuỳ chỉnh</p>
          <h1 className="mt-1 font-heading text-2xl font-semibold">Cài đặt</h1>
          <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
            Quản lý xử lý tự động, dữ liệu cục bộ, giao diện và hồ sơ tiếp thị.
          </p>
        </div>
        <Button
          variant="outline"
          onClick={() => void refresh()}
          disabled={!desktop || loading || busy !== null}
        >
          <RotateCcw aria-hidden="true" /> Làm mới
        </Button>
      </header>

      {!desktop && (
        <Alert role="status" aria-live="polite">
          <AlertTriangle aria-hidden="true" />
          <AlertTitle>Cần ứng dụng desktop</AlertTitle>
          <AlertDescription>
            Các thao tác dữ liệu chỉ khả dụng trong Bòn Bon Automation trên máy
            tính. Trang này không dùng dữ liệu mẫu.
          </AlertDescription>
        </Alert>
      )}
      {loading && (
        <p
          className="text-sm text-muted-foreground"
          role="status"
          aria-live="polite"
        >
          Đang tải cài đặt đã lưu…
        </p>
      )}
      {error && (
        <Alert variant="destructive" role="alert">
          <AlertTitle>Không thể hoàn tất</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {statusMessage && (
        <p
          role="status"
          aria-live="polite"
          className="rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm"
        >
          {statusMessage}
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <LockKeyhole aria-hidden="true" className="size-4" /> Trạng thái xử
            lý
          </CardTitle>
          <CardDescription>
            Tạm dừng để ngăn xử lý và gửi tự động. Thay đổi này áp dụng cho ứng
            dụng trên máy hiện tại.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <p className="font-medium">
                {appStatus?.is_paused ? "Đang tạm dừng" : "Đang hoạt động"}
              </p>
              {appStatus && (
                <p className="text-sm text-muted-foreground">
                  Cập nhật hoạt động gần nhất:{" "}
                  {formatDate(appStatus.last_activity_at)}
                </p>
              )}
            </div>
            <div className="flex items-center gap-3">
              <Badge
                variant={appStatus?.is_paused ? "destructive" : "secondary"}
              >
                {appStatus
                  ? appStatus.is_paused
                    ? "Đã tạm dừng"
                    : "Đang chạy"
                  : "Chưa tải"}
              </Badge>
              <Label htmlFor="global-pause">Tạm dừng tự động</Label>
              <Switch
                id="global-pause"
                checked={appStatus?.is_paused ?? false}
                disabled={!desktop || !appStatus || actionBusy}
                onCheckedChange={(checked) => void togglePause(checked)}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Sun aria-hidden="true" className="size-4" /> Giao diện
          </CardTitle>
          <CardDescription>
            Lựa chọn giao diện được lưu cục bộ và áp dụng lại khi mở ứng dụng.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <Label htmlFor="theme-choice">Chế độ màu</Label>
          <select
            id="theme-choice"
            value={theme}
            onChange={(event) => setTheme(event.target.value as ThemeChoice)}
            className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 sm:max-w-sm"
          >
            <option value="system">Theo hệ thống</option>
            <option value="light">Sáng</option>
            <option value="dark">Tối</option>
          </select>
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Moon aria-hidden="true" className="size-4" /> Tuỳ chọn giao diện
            không gửi dữ liệu ra ngoài.
          </p>
        </CardContent>
      </Card>

      <CloseToTraySetting />

      <Card>
        <CardHeader>
          <CardTitle>Khởi động cùng hệ điều hành</CardTitle>
          <CardDescription>
            Kiểm soát việc tự mở ứng dụng khi đăng nhập vào máy.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Alert role="status" aria-live="polite">
            <AlertTriangle aria-hidden="true" />
            <AlertTitle>Chưa khả dụng</AlertTitle>
            <AlertDescription>
              Phiên bản hiện tại chưa có API desktop để cấu hình tự khởi động.
              Tuỳ chọn “Ẩn vào khay” chỉ áp dụng khi đóng cửa sổ trong phiên
              hiện tại.
            </AlertDescription>
          </Alert>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Tài khoản đã lưu</CardTitle>
          <CardDescription>
            Ngắt kết nối sẽ xóa phiên đã lưu trên máy. Thao tác không xóa nhóm
            hay quyền đã cấu hình.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {!accountsLoaded ? (
            <p className="text-sm text-muted-foreground">
              {loading
                ? "Đang tải tài khoản…"
                : "Không thể tải danh sách tài khoản."}
            </p>
          ) : accounts.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Chưa có tài khoản được lưu.
            </p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {accounts.map((account) => (
                <li
                  key={account.id}
                  className="flex flex-wrap items-center justify-between gap-3 p-3"
                >
                  <div>
                    <p className="font-medium">{account.display_name}</p>
                    <p className="text-sm text-muted-foreground">
                      {account.channel} ·{" "}
                      {account.status === "DISCONNECTED"
                        ? "Đã ngắt kết nối"
                        : account.status}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={
                      !desktop ||
                      actionBusy ||
                      account.status === "DISCONNECTED"
                    }
                    onClick={() =>
                      setConfirmAction({ kind: "logout", account })
                    }
                  >
                    Ngắt kết nối
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Archive aria-hidden="true" className="size-4" /> Sao lưu và khôi
            phục
          </CardTitle>
          <CardDescription>
            Bản sao lưu dùng snapshot SQLite nhất quán. Mã đăng nhập và nội dung
            OS credential store không được xuất; tài khoản sau khi khôi phục
            luôn ở trạng thái đã ngắt kết nối.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Button
            onClick={() => void createBackup()}
            disabled={!desktop || actionBusy}
          >
            <Archive aria-hidden="true" /> Tạo bản sao lưu
          </Button>
          {!backupsLoaded ? (
            <p className="text-sm text-muted-foreground">
              {loading
                ? "Đang tải bản sao lưu…"
                : "Không thể tải danh sách bản sao lưu."}
            </p>
          ) : backups.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Chưa có bản sao lưu trong thư mục dữ liệu ứng dụng.
            </p>
          ) : (
            <Table>
              <caption className="sr-only">
                Các bản sao lưu có thể khôi phục
              </caption>
              <TableHeader>
                <TableRow>
                  <TableHead>Ngày tạo</TableHead>
                  <TableHead>Dung lượng</TableHead>
                  <TableHead>
                    <span className="sr-only">Thao tác</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {backups.map((backup) => (
                  <TableRow key={backup.id}>
                    <TableCell>{formatDate(backup.created_at)}</TableCell>
                    <TableCell>
                      {(backup.size_bytes / 1024).toFixed(1)} KB
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!desktop || actionBusy}
                        onClick={() =>
                          setConfirmAction({
                            kind: "restore",
                            backupId: backup.id,
                          })
                        }
                      >
                        Khôi phục
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Thời hạn lưu trữ</CardTitle>
          <CardDescription>
            Chính sách chỉ dọn tin nhắn, deal không còn công việc liên kết, công
            việc đã hoàn tất và sự kiện nhật ký quá hạn. Tài khoản, nhóm, tuyến
            và công việc đang hoạt động được giữ lại.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!policyLoaded && (
            <p className="text-sm text-muted-foreground">
              {loading
                ? "Đang tải chính sách lưu trữ…"
                : "Không thể tải chính sách lưu trữ."}
            </p>
          )}
          {policyDefault && (
            <p className="text-sm text-muted-foreground">
              Đang dùng mặc định: 7 / 30 / 14 / 30 ngày.
            </p>
          )}
          <div className="space-y-2">
            <Label htmlFor="retention-schedule">Lịch dọn dữ liệu tự động</Label>
            <select
              id="retention-schedule"
              value={schedule}
              disabled={!desktop || actionBusy}
              onChange={(event) =>
                setSchedule(event.target.value as CleanupSchedule)
              }
              className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 sm:max-w-sm"
            >
              <option value="MANUAL">Thủ công (tắt tự động)</option>
              <option value="DAILY">Hàng ngày</option>
              <option value="WEEKLY">Hàng tuần</option>
            </select>
            <p className="text-sm text-muted-foreground">
              Mặc định tắt. Lịch tự động chỉ chạy khi bạn lưu lựa chọn.
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {retentionFields.map(({ key, label }) => (
              <div key={key} className="space-y-2">
                <Label htmlFor={key}>{label}</Label>
                <Input
                  id={key}
                  type="number"
                  min={1}
                  max={3650}
                  step={1}
                  value={days[key]}
                  disabled={!desktop || actionBusy}
                  aria-invalid={
                    days[key] !== "" &&
                    (!Number.isInteger(Number(days[key])) ||
                      Number(days[key]) < 1 ||
                      Number(days[key]) > 3650)
                  }
                  onChange={(event) =>
                    setDays((current) => ({
                      ...current,
                      [key]: event.target.value,
                    }))
                  }
                />
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={() => void saveRetention()}
              disabled={!desktop || actionBusy}
            >
              <Save aria-hidden="true" /> Lưu thời hạn
            </Button>
            <Button
              variant="outline"
              onClick={() => setConfirmAction({ kind: "cleanup" })}
              disabled={!desktop || actionBusy}
            >
              <Trash2 aria-hidden="true" /> Dọn dữ liệu quá hạn
            </Button>
            <span className="text-sm text-muted-foreground">
              {lastCleanupAt
                ? `Lần dọn gần nhất: ${formatDate(lastCleanupAt)}`
                : "Chưa có lần dọn dữ liệu nào."}
            </span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Xóa dữ liệu cục bộ</CardTitle>
          <CardDescription>
            Các lựa chọn dưới đây chỉ tác động đến lịch sử trên máy. Mỗi thao
            tác đều yêu cầu xác nhận và không thể hoàn tác.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2 sm:max-w-xs">
            <Label htmlFor="purge-age">Xóa tin nhắn cũ hơn (ngày)</Label>
            <Input
              id="purge-age"
              type="number"
              min={1}
              max={3650}
              step={1}
              value={purgeAge}
              disabled={!desktop || actionBusy}
              onChange={(event) => setPurgeAge(event.target.value)}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={
                !desktop ||
                actionBusy ||
                !Number.isInteger(Number(purgeAge)) ||
                Number(purgeAge) < 1 ||
                Number(purgeAge) > 3650
              }
              onClick={() =>
                setConfirmAction({
                  kind: "purge",
                  target: "EXPIRED",
                  olderThanDays: Number(purgeAge),
                })
              }
            >
              Xóa tin nhắn quá hạn
            </Button>
            <Button
              variant="outline"
              disabled={!desktop || actionBusy}
              onClick={() =>
                setConfirmAction({ kind: "purge", target: "ALL_MESSAGES" })
              }
            >
              Xóa toàn bộ tin nhắn
            </Button>
            <Button
              variant="destructive"
              disabled={!desktop || actionBusy}
              onClick={() =>
                setConfirmAction({ kind: "purge", target: "ALL_HISTORY" })
              }
            >
              Xóa toàn bộ lịch sử
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Xuất nhật ký hoạt động</CardTitle>
          <CardDescription>
            CSV được lọc theo thời gian, che thông tin nhạy cảm và trung hoà giá
            trị có thể bị bảng tính hiểu là công thức.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-3">
          <div className="space-y-2">
            <Label htmlFor="export-from">Từ ngày</Label>
            <Input
              id="export-from"
              type="date"
              value={dateRange.from}
              disabled={!desktop || actionBusy}
              onChange={(event) =>
                setDateRange((value) => ({
                  ...value,
                  from: event.target.value,
                }))
              }
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="export-to">Đến ngày</Label>
            <Input
              id="export-to"
              type="date"
              value={dateRange.to}
              disabled={!desktop || actionBusy}
              onChange={(event) =>
                setDateRange((value) => ({ ...value, to: event.target.value }))
              }
            />
          </div>
          <Button
            variant="outline"
            onClick={() => void exportActivity()}
            disabled={!desktop || actionBusy || !validExportRange}
          >
            <Download aria-hidden="true" /> Xuất CSV
          </Button>
          <Button
            variant="outline"
            onClick={() => setConfirmAction({ kind: "cleanup-exports" })}
            disabled={!desktop || actionBusy}
          >
            <Trash2 aria-hidden="true" /> Xóa tệp CSV đã xuất
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Hồ sơ tiếp thị</CardTitle>
          <CardDescription>
            Hồ sơ Shopee chỉ lưu Affiliate ID và Sub ID công khai để tạo bản
            nháp. Ứng dụng không hiển thị, sao chép hoặc xuất thông tin xác
            thực.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="space-y-2">
            <h2 id="marketplace-support-label" className="text-sm font-medium">
              Sàn tiếp thị
            </h2>
            <ul
              role="list"
              aria-labelledby="marketplace-support-label"
              className="grid gap-2 sm:grid-cols-2"
            >
              {Object.entries(MARKETPLACE_CAPABILITIES).map(
                ([id, capability]) => (
                  <li
                    key={id}
                    className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-border px-3 py-2"
                  >
                    <div className="space-y-1">
                      <p className="text-sm font-medium">
                        {capability.display_name}
                      </p>
                      {capability.draft_affiliate_links && (
                        <p className="text-xs text-muted-foreground">
                          Link nháp · Chưa xác minh
                        </p>
                      )}
                    </div>
                    <Badge
                      variant={capability.enabled ? "secondary" : "outline"}
                    >
                      {MARKETPLACE_SUPPORT_LABELS[capability.status].label_vi}
                    </Badge>
                  </li>
                ),
              )}
            </ul>
          </div>

          <form
            className="grid gap-4 rounded-lg border border-border p-4 sm:grid-cols-2"
            onSubmit={(event) => void saveProfile(event)}
            aria-label="Biểu mẫu hồ sơ tiếp thị"
          >
            <div className="space-y-2">
              <Label htmlFor="profile-name">Tên hồ sơ</Label>
              <Input
                id="profile-name"
                value={profileForm.name}
                disabled={!desktop || profileSaving || busy !== null}
                maxLength={200}
                onChange={(event) =>
                  setProfileForm((current) => ({
                    ...current,
                    name: event.target.value,
                  }))
                }
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="profile-affiliate-id">Affiliate ID</Label>
              <Input
                id="profile-affiliate-id"
                inputMode="numeric"
                autoComplete="off"
                value={profileForm.affiliate_id}
                disabled={!desktop || profileSaving || busy !== null}
                onChange={(event) =>
                  setProfileForm((current) => ({
                    ...current,
                    affiliate_id: event.target.value,
                  }))
                }
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="profile-sub-id">Sub ID mặc định</Label>
              <Input
                id="profile-sub-id"
                autoComplete="off"
                value={profileForm.default_sub_id}
                disabled={!desktop || profileSaving || busy !== null}
                onChange={(event) =>
                  setProfileForm((current) => ({
                    ...current,
                    default_sub_id: event.target.value,
                  }))
                }
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="profile-mode">Chế độ chuyển đổi</Label>
              <select
                id="profile-mode"
                value={profileForm.converter_mode}
                disabled={!desktop || profileSaving || busy !== null}
                onChange={(event) =>
                  setProfileForm((current) => ({
                    ...current,
                    converter_mode: event.target
                      .value as ProfileForm["converter_mode"],
                  }))
                }
                className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
              >
                <option value={AffiliateConverterMode.DRAFT_AN_REDIR}>
                  Tạo bản nháp, chưa xác minh attribution
                </option>
                <option value={AffiliateConverterMode.DISABLED}>
                  Tắt chuyển đổi
                </option>
                <option value={AffiliateConverterMode.OFFICIAL_API} disabled>
                  Official API — chưa khả dụng
                </option>
              </select>
              <p className="text-xs text-muted-foreground">
                Official API chưa khả dụng vì chưa có cấu hình thông tin xác
                thực.
              </p>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={profileForm.enabled}
                disabled={
                  !desktop ||
                  profileSaving ||
                  busy !== null ||
                  profileForm.converter_mode ===
                    AffiliateConverterMode.OFFICIAL_API
                }
                onChange={(event) =>
                  setProfileForm((current) => ({
                    ...current,
                    enabled: event.target.checked,
                  }))
                }
              />{" "}
              Bật hồ sơ này
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={profileForm.is_default}
                disabled={!desktop || profileSaving || busy !== null}
                onChange={(event) =>
                  setProfileForm((current) => ({
                    ...current,
                    is_default: event.target.checked,
                  }))
                }
              />{" "}
              Dùng làm hồ sơ mặc định
            </label>
            {profileFormError && (
              <p
                className="text-sm text-destructive sm:col-span-2"
                role="alert"
              >
                {profileFormError}
              </p>
            )}
            <div className="flex flex-wrap gap-2 sm:col-span-2">
              <Button
                type="submit"
                disabled={!desktop || profileSaving || busy !== null}
              >
                {profileSaving
                  ? "Đang lưu…"
                  : profileForm.id
                    ? "Lưu thay đổi"
                    : "Thêm hồ sơ"}
              </Button>
              {profileForm.id && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={profileSaving || busy !== null}
                  onClick={() => {
                    setProfileForm(emptyProfileForm());
                    setProfileFormError("");
                  }}
                >
                  Hủy chỉnh sửa
                </Button>
              )}
            </div>
          </form>

          {!profilesLoaded ? (
            <p className="text-sm text-muted-foreground">
              {loading ? "Đang tải hồ sơ…" : "Không thể tải hồ sơ tiếp thị."}
            </p>
          ) : profiles.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Chưa có hồ sơ tiếp thị. Tạo một hồ sơ để lưu Affiliate ID và Sub
              ID của bạn.
            </p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {profiles.map((profile) => (
                <li
                  key={profile.id}
                  className="flex flex-wrap items-center justify-between gap-4 p-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-medium">{profile.name}</p>
                      {profile.is_default && (
                        <Badge variant="secondary">Mặc định</Badge>
                      )}
                      {!profile.enabled && (
                        <Badge variant="outline">Đã tắt</Badge>
                      )}
                    </div>
                    <p className="break-all text-sm text-muted-foreground">
                      Affiliate ID: {profile.affiliate_id} · Sub ID:{" "}
                      {profile.default_sub_id}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {profile.converter_mode ===
                      AffiliateConverterMode.OFFICIAL_API
                        ? "Official API chưa khả dụng"
                        : profile.converter_mode ===
                            AffiliateConverterMode.DISABLED
                          ? "Chuyển đổi đã tắt"
                          : "Bản nháp · Chưa xác minh attribution"}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!desktop || actionBusy}
                      onClick={() => editProfile(profile)}
                    >
                      Sửa
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!desktop || actionBusy}
                      onClick={() =>
                        setConfirmAction({ kind: "delete-profile", profile })
                      }
                    >
                      Xóa
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <AlertDialog
        open={confirmAction !== null}
        onOpenChange={(open) => {
          if (!open && busy === null) setConfirmAction(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{dialogCopy.title}</AlertDialogTitle>
            <AlertDialogDescription>
              {dialogCopy.description}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel ref={cancelButtonRef} disabled={busy !== null}>
              Hủy
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy !== null}
              onClick={() => void confirmPendingAction()}
            >
              {busy === "confirmation" ? "Đang xử lý…" : dialogCopy.action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
