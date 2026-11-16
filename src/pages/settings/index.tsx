import { useEffect, useState } from "react";
import { AlertTriangle, Archive, Download, RotateCcw, Save, Trash2 } from "lucide-react";
import { createIsoUtcTimestamp, type CleanupSchedule } from "@bonbon/contracts";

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
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { tauriClient, TauriClientError } from "@/lib/tauri-client";

const retentionFields = [
  { key: "source_messages_days", label: "Tin nhắn nguồn (ngày)" },
  { key: "deals_days", label: "Deal (ngày)" },
  { key: "completed_jobs_days", label: "Công việc đã hoàn tất (ngày)" },
  { key: "activity_events_days", label: "Nhật ký hoạt động (ngày)" },
] as const;

type RetentionKey = (typeof retentionFields)[number]["key"];
type RetentionDays = Record<RetentionKey, string>;
type ConfirmAction = { kind: "restore"; backupId: string } | { kind: "cleanup" } | null;

function isDesktopWebView() {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function errorMessage(error: unknown) {
  return error instanceof TauriClientError
    ? error.message
    : "Không thể hoàn tất thao tác. Dữ liệu hiện tại vẫn được giữ nguyên.";
}

function defaultDateRange() {
  const today = new Date();
  const monthAgo = new Date(today.getTime() - 30 * 24 * 60 * 60 * 1000);
  return { from: monthAgo.toISOString().slice(0, 10), to: today.toISOString().slice(0, 10) };
}

export function SettingsPage() {
  const [desktop] = useState(isDesktopWebView);
  const [backups, setBackups] = useState<Awaited<ReturnType<typeof tauriClient.listBackups>>>([]);
  const [days, setDays] = useState<RetentionDays>({
    source_messages_days: "7",
    deals_days: "30",
    completed_jobs_days: "14",
    activity_events_days: "30",
  });
  const [policyDefault, setPolicyDefault] = useState(true);
  const [schedule, setSchedule] = useState<CleanupSchedule>("MANUAL");
  const [lastCleanupAt, setLastCleanupAt] = useState<string | null>(null);
  const [dateRange, setDateRange] = useState(defaultDateRange);
  const [loading, setLoading] = useState(false);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const [statusMessage, setStatusMessage] = useState("");
  const [error, setError] = useState("");

  async function refresh() {
    if (!desktop) return;
    setLoading(true);
    setError("");
    const [backupResult, policyResult] = await Promise.allSettled([
      tauriClient.listBackups(),
      tauriClient.getRetentionPolicy(),
    ]);
    if (backupResult.status === "fulfilled") setBackups(backupResult.value);
    else setError(errorMessage(backupResult.reason));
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
    } else {
      setError(errorMessage(policyResult.reason));
    }
    setLoading(false);
  }

  useEffect(() => {
    void Promise.resolve().then(() => refresh());
    // Initial load only: later refreshes are initiated after a completed operation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desktop]);

  async function createBackup() {
    setLoading(true);
    setError("");
    try {
      const artifact = await tauriClient.backupDatabase();
      setBackups((current) => [artifact, ...current.filter((item) => item.id !== artifact.id)]);
      setStatusMessage("Đã tạo bản sao lưu SQLite nhất quán. Tài khoản được khôi phục sẽ cần kết nối lại.");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setLoading(false);
    }
  }

  async function saveRetention() {
    setLoading(true);
    setError("");
    setStatusMessage("");
    try {
      const policy = await tauriClient.setRetentionPolicy({
        source_messages_days: Number(days.source_messages_days),
        deals_days: Number(days.deals_days),
        completed_jobs_days: Number(days.completed_jobs_days),
        activity_events_days: Number(days.activity_events_days),
        schedule,
      });
      setPolicyDefault(policy.is_default);
      setSchedule(policy.schedule);
      setLastCleanupAt(policy.last_cleanup_at ?? null);
      setStatusMessage("Đã lưu thời hạn và lịch dọn dữ liệu.");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setLoading(false);
    }
  }

  async function exportActivity() {
    setLoading(true);
    setError("");
    try {
      const result = await tauriClient.exportActivity({
        from: createIsoUtcTimestamp(new Date(`${dateRange.from}T00:00:00Z`)),
        to: createIsoUtcTimestamp(new Date(`${dateRange.to}T23:59:59Z`)),
      });
      setStatusMessage(`Đã xuất ${result.row_count} dòng nhật ký đã che dữ liệu nhạy cảm: ${result.csv_path}`);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setLoading(false);
    }
  }

  async function confirmPendingAction() {
    if (!confirmAction) return;
    setLoading(true);
    setError("");
    setStatusMessage("");
    try {
      if (confirmAction.kind === "restore") {
        const result = await tauriClient.restoreDatabase({ backup_id: confirmAction.backupId });
        setStatusMessage(`Đã khôi phục dữ liệu. ${result.accounts_disconnected} tài khoản cần kết nối lại.`);
        await refresh();
      } else {
        const result = await tauriClient.runRetentionCleanup();
        setLastCleanupAt(result.completed_at);
        const total = result.jobs_deleted + result.deals_deleted + result.source_messages_deleted + result.activity_events_deleted;
        setStatusMessage(`Đã dọn ${total} bản ghi quá hạn theo chính sách đã lưu.`);
      }
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setLoading(false);
      setConfirmAction(null);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-6">
      <header>
        <p className="text-sm font-medium text-muted-foreground">Tuỳ chỉnh</p>
        <h1 className="mt-1 font-heading text-2xl font-semibold">Cài đặt</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground">Sao lưu dữ liệu cục bộ, xuất nhật ký đã làm sạch và quản lý thời hạn lưu trữ.</p>
      </header>

      {!desktop && (
        <Alert>
          <AlertTriangle aria-hidden="true" />
          <AlertTitle>Cần ứng dụng desktop</AlertTitle>
          <AlertDescription>Các thao tác dữ liệu chỉ khả dụng trong Bòn Bon Automation trên máy tính. Trang này không dùng dữ liệu mẫu.</AlertDescription>
        </Alert>
      )}
      {error && <Alert variant="destructive"><AlertTitle>Không thể hoàn tất</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
      {statusMessage && <p role="status" className="rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm">{statusMessage}</p>}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Archive aria-hidden="true" className="size-4" /> Sao lưu và khôi phục</CardTitle>
          <CardDescription>Bản sao lưu dùng snapshot SQLite nhất quán. Mã đăng nhập và nội dung OS credential store không được xuất; tài khoản sau khi khôi phục luôn ở trạng thái đã ngắt kết nối.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void createBackup()} disabled={!desktop || loading}>
              <Archive aria-hidden="true" /> Tạo bản sao lưu
            </Button>
            <Button variant="outline" onClick={() => void refresh()} disabled={!desktop || loading}>
              <RotateCcw aria-hidden="true" /> Làm mới
            </Button>
          </div>
          {backups.length === 0 ? (
            <p className="text-sm text-muted-foreground">{loading ? "Đang tải…" : "Chưa có bản sao lưu trong thư mục dữ liệu ứng dụng."}</p>
          ) : (
            <Table>
              <caption className="sr-only">Các bản sao lưu có thể khôi phục</caption>
              <TableHeader><TableRow><TableHead>Ngày tạo</TableHead><TableHead>Dung lượng</TableHead><TableHead><span className="sr-only">Thao tác</span></TableHead></TableRow></TableHeader>
              <TableBody>
                {backups.map((backup) => (
                  <TableRow key={backup.id}>
                    <TableCell>{new Date(backup.created_at).toLocaleString("vi-VN")}</TableCell>
                    <TableCell>{(backup.size_bytes / 1024).toFixed(1)} KB</TableCell>
                    <TableCell className="text-right"><Button size="sm" variant="outline" disabled={loading} onClick={() => setConfirmAction({ kind: "restore", backupId: backup.id })}>Khôi phục</Button></TableCell>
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
          <CardDescription>Chỉ xóa tin nhắn, deal không còn công việc liên kết, công việc đã hoàn tất và sự kiện nhật ký đã quá hạn. Tài khoản, nhóm, tuyến và công việc đang hoạt động được giữ lại.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {policyDefault && <p className="text-sm text-muted-foreground">Đang dùng mặc định: 7 / 30 / 14 / 30 ngày.</p>}
          <div className="space-y-2">
            <Label htmlFor="retention-schedule">Lịch dọn dữ liệu tự động</Label>
            <select
              id="retention-schedule"
              value={schedule}
              disabled={!desktop || loading}
              onChange={(event) => setSchedule(event.target.value as CleanupSchedule)}
              className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 sm:max-w-sm"
            >
              <option value="MANUAL">Thủ công (tắt tự động)</option>
              <option value="DAILY">Hàng ngày</option>
              <option value="WEEKLY">Hàng tuần</option>
            </select>
            <p className="text-sm text-muted-foreground">Mặc định tắt. Lịch tự động chỉ chạy khi bạn lưu lựa chọn; ứng dụng kiểm tra thời điểm đến hạn mỗi phút và khi khởi động.</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {retentionFields.map(({ key, label }) => (
              <div key={key} className="space-y-2">
                <Label htmlFor={key}>{label}</Label>
                <Input id={key} type="number" min={1} max={3650} step={1} value={days[key]} disabled={!desktop || loading} onChange={(event) => setDays((current) => ({ ...current, [key]: event.target.value }))} />
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => void saveRetention()} disabled={!desktop || loading}><Save aria-hidden="true" /> Lưu thời hạn</Button>
            <Button variant="outline" onClick={() => setConfirmAction({ kind: "cleanup" })} disabled={!desktop || loading}><Trash2 aria-hidden="true" /> Dọn dữ liệu quá hạn</Button>
            <span className="text-sm text-muted-foreground">{lastCleanupAt ? `Lần dọn gần nhất: ${new Date(lastCleanupAt).toLocaleString("vi-VN")}` : "Chưa có lần dọn dữ liệu nào."}</span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Xuất nhật ký hoạt động</CardTitle>
          <CardDescription>CSV được lọc theo thời gian, che thông tin nhạy cảm và trung hoà giá trị có thể bị bảng tính hiểu là công thức.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-3">
          <div className="space-y-2"><Label htmlFor="export-from">Từ ngày</Label><Input id="export-from" type="date" value={dateRange.from} disabled={!desktop || loading} onChange={(event) => setDateRange((value) => ({ ...value, from: event.target.value }))} /></div>
          <div className="space-y-2"><Label htmlFor="export-to">Đến ngày</Label><Input id="export-to" type="date" value={dateRange.to} disabled={!desktop || loading} onChange={(event) => setDateRange((value) => ({ ...value, to: event.target.value }))} /></div>
          <Button variant="outline" onClick={() => void exportActivity()} disabled={!desktop || loading || !dateRange.from || !dateRange.to || dateRange.from > dateRange.to}><Download aria-hidden="true" /> Xuất CSV</Button>
        </CardContent>
      </Card>

      <AlertDialog open={confirmAction !== null} onOpenChange={(open) => { if (!open) setConfirmAction(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmAction?.kind === "restore" ? "Khôi phục bản sao lưu?" : "Dọn dữ liệu quá hạn?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmAction?.kind === "restore"
                ? "Khôi phục sẽ thay thế dữ liệu cục bộ hiện tại bằng bản sao lưu đã kiểm tra. Các tài khoản sẽ cần kết nối lại."
                : "Các bản ghi đã quá thời hạn lưu trữ sẽ bị xóa vĩnh viễn. Tạo bản sao lưu trước nếu cần giữ lại dữ liệu."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={loading}>Hủy</AlertDialogCancel>
            <AlertDialogAction disabled={loading} onClick={() => void confirmPendingAction()}>
              {confirmAction?.kind === "restore" ? "Khôi phục" : "Dọn dữ liệu"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
