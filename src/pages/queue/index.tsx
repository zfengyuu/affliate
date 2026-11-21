import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowDownRight,
  CalendarClock,
  Check,
  CheckCircle2,
  CircleHelp,
  Clock3,
  ExternalLink,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  SkipForward,
  Sparkles,
  X,
} from "lucide-react";
import type {
  Deal,
  Job,
  JobStatus,
  PaginatedResponse,
} from "@bonbon/contracts";
import { createIsoUtcTimestamp } from "@bonbon/contracts";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { tauriClient, TauriClientError } from "@/lib/tauri-client";

const PAGE_SIZE = 100;
const MAX_QUEUE_PAGES = 50;
const MAX_SCHEDULE_TIMER_MS = 2_147_000_000;
const SCHEDULE_TIMEZONE = "Asia/Ho_Chi_Minh" as const;

type QueueFilter =
  | "PENDING_REVIEW"
  | "APPROVED"
  | "SCHEDULED"
  | "QUEUED"
  | "SENDING"
  | "SENT"
  | "FAILED"
  | "UNKNOWN"
  | "SKIPPED"
  | "ALL";
type ConfirmationAction = "approve" | "schedule" | "skip" | null;
type QueuePageData = { deals: Deal[]; jobs: Job[] };

const filters: Array<{ id: QueueFilter; label: string }> = [
  { id: "PENDING_REVIEW", label: "Cần duyệt" },
  { id: "APPROVED", label: "Đã duyệt" },
  { id: "SCHEDULED", label: "Đã lên lịch" },
  { id: "QUEUED", label: "Đang chờ" },
  { id: "SENDING", label: "Đang gửi" },
  { id: "SENT", label: "Đã gửi" },
  { id: "FAILED", label: "Thất bại" },
  { id: "UNKNOWN", label: "Chưa rõ" },
  { id: "SKIPPED", label: "Đã bỏ qua" },
  { id: "ALL", label: "Tất cả" },
];

function isDesktopWebView() {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function errorMessage(error: unknown) {
  return error instanceof TauriClientError
    ? error.appError.message
    : "Không thể hoàn tất thao tác. Hãy thử lại.";
}

function statusFor(job: Job): QueueFilter {
  if (job.status === "QUEUED" && job.scheduled_at) return "SCHEDULED";
  if (
    job.status === "NEEDS_REVIEW" ||
    job.status === "DETECTED" ||
    job.status === "PARSED"
  ) {
    return "PENDING_REVIEW";
  }
  if (job.status === "RETRYABLE_FAILED" || job.status === "FATAL_FAILED")
    return "FAILED";
  if (job.status === "UNKNOWN_RESULT") return "UNKNOWN";
  return job.status as QueueFilter;
}

function isFutureScheduledJob(job: Job, nowMs: number) {
  if (job.status !== "QUEUED" || !job.scheduled_at) return false;
  const scheduledAtMs = Date.parse(job.scheduled_at);
  return !Number.isFinite(scheduledAtMs) || scheduledAtMs > nowMs;
}

function statusLabel(status: JobStatus, scheduledAt?: string | null) {
  if (status === "QUEUED" && scheduledAt) return "Đã lên lịch";
  const labels: Partial<Record<JobStatus, string>> = {
    PENDING_REVIEW: "Cần duyệt",
    APPROVED: "Đã duyệt",
    QUEUED: "Đang chờ gửi",
    SENDING: "Đang gửi",
    SENT: "Đã gửi",
    FAILED: "Thất bại",
    UNKNOWN: "Chưa rõ kết quả",
    SKIPPED: "Đã bỏ qua",
    CANCELLED: "Đã hủy",
    DETECTED: "Mới phát hiện",
    PARSED: "Đã phân tích",
    NEEDS_REVIEW: "Cần duyệt",
    RETRYABLE_FAILED: "Có thể thử lại",
    FATAL_FAILED: "Lỗi cần xử lý",
    UNKNOWN_RESULT: "Chưa rõ kết quả",
  };
  return labels[status] ?? status;
}

function statusTone(status: JobStatus) {
  if (status === "SENT") return "default" as const;
  if (
    status === "FAILED" ||
    status === "UNKNOWN" ||
    status === "UNKNOWN_RESULT"
  )
    return "destructive" as const;
  if (status === "PENDING_REVIEW" || status === "NEEDS_REVIEW")
    return "secondary" as const;
  return "outline" as const;
}

function formatTime(value?: string | null) {
  if (!value) return "Chưa có thời gian";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Thời gian không hợp lệ";
  return new Intl.DateTimeFormat("vi-VN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: SCHEDULE_TIMEZONE,
  }).format(date);
}

function scheduleLocalInputToUtc(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute] = match;
  const localAsUtc = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
  );
  const formatted = new Intl.DateTimeFormat("en-CA", {
    timeZone: SCHEDULE_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(localAsUtc));
  const part = (type: string) =>
    Number(formatted.find((item) => item.type === type)?.value);
  const zoneAsUtc = Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
    part("second"),
  );
  const offsetMs = zoneAsUtc - localAsUtc;
  const instant = new Date(localAsUtc - offsetMs);
  return Number.isNaN(instant.getTime()) ? null : instant.toISOString();
}

async function loadAll<T>(
  loadPage: (offset: number) => Promise<PaginatedResponse<T>>,
) {
  const items: T[] = [];
  for (let page = 0; page < MAX_QUEUE_PAGES; page += 1) {
    const response = await loadPage(page * PAGE_SIZE);
    items.push(...response.items);
    if (!response.has_more) return items;
  }
  throw new Error(
    "Danh sách vượt giới hạn tải an toàn. Hãy lọc thêm hoặc thử lại.",
  );
}

function isPendingAction(job: Job) {
  return job.status === "PENDING_REVIEW" || job.status === "NEEDS_REVIEW";
}

export function QueuePage() {
  const [desktop] = useState(isDesktopWebView);
  const [data, setData] = useState<QueuePageData>({ deals: [], jobs: [] });
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [loading, setLoading] = useState(desktop);
  const [loadError, setLoadError] = useState("");
  const [retry, setRetry] = useState(0);
  const [filter, setFilter] = useState<QueueFilter>("PENDING_REVIEW");
  const [query, setQuery] = useState("");
  const [selectedJobId, setSelectedJobId] = useState("");
  const [captionEdit, setCaptionEdit] = useState<{
    jobId: string;
    draft: string;
  } | null>(null);
  const [editingJobId, setEditingJobId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [formError, setFormError] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [confirmation, setConfirmation] = useState<ConfirmationAction>(null);
  const [allowPublish, setAllowPublish] = useState(false);
  const [scheduleInput, setScheduleInput] = useState("");
  const [scheduleInvalid, setScheduleInvalid] = useState(true);
  const [lastSkipped, setLastSkipped] = useState<{
    dealId: string;
    updatedAt: Deal["updated_at"];
  } | null>(null);
  const [undoCaption, setUndoCaption] = useState<{
    dealId: string;
    caption: string;
  } | null>(null);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void Promise.all([
      loadAll((offset) => tauriClient.listDeals({ limit: PAGE_SIZE, offset })),
      loadAll((offset) => tauriClient.listJobs({ limit: PAGE_SIZE, offset })),
    ])
      .then(([deals, jobs]) => {
        if (!active) return;
        setData({ deals, jobs });
        setSelectedJobId((current) =>
          current && jobs.some((job) => job.id === current)
            ? current
            : (jobs.find((job) => isPendingAction(job))?.id ??
              jobs[0]?.id ??
              ""),
        );
      })
      .catch((error: unknown) => {
        if (active) setLoadError(errorMessage(error));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [desktop, retry]);

  useEffect(() => {
    const nextDueAt = data.jobs.reduce((next, job) => {
      if (job.status !== "QUEUED" || !job.scheduled_at) return next;
      const scheduledAtMs = Date.parse(job.scheduled_at);
      return Number.isFinite(scheduledAtMs) && scheduledAtMs > nowMs
        ? Math.min(next, scheduledAtMs)
        : next;
    }, Number.POSITIVE_INFINITY);
    if (!Number.isFinite(nextDueAt)) return;

    const delay = Math.min(
      Math.max(1, nextDueAt - nowMs + 1),
      MAX_SCHEDULE_TIMER_MS,
    );
    const timer = window.setTimeout(() => setNowMs(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [data.jobs, nowMs]);

  function reloadQueue() {
    setLoadError("");
    setLoading(true);
    setRetry((value) => value + 1);
  }

  const dealById = useMemo(
    () => new Map(data.deals.map((deal) => [deal.id, deal])),
    [data.deals],
  );
  const selectedJob = data.jobs.find((job) => job.id === selectedJobId);
  const selectedJobHasFutureSchedule = selectedJob
    ? isFutureScheduledJob(selectedJob, nowMs)
    : false;
  const selectedDeal = selectedJob
    ? dealById.get(selectedJob.deal_id)
    : undefined;
  const siblingJobs = useMemo(
    () =>
      selectedDeal
        ? data.jobs.filter((job) => job.deal_id === selectedDeal.id)
        : [],
    [data.jobs, selectedDeal],
  );
  const duplicateDeals = useMemo(() => {
    if (!selectedDeal) return [];
    return data.deals.filter(
      (deal) =>
        deal.id !== selectedDeal.id &&
        deal.shop_id === selectedDeal.shop_id &&
        deal.item_id === selectedDeal.item_id &&
        deal.status !== "SKIPPED" &&
        deal.status !== "CANCELLED",
    );
  }, [data.deals, selectedDeal]);
  const counts = useMemo(() => {
    const next = new Map<QueueFilter, number>();
    for (const item of filters) {
      next.set(
        item.id,
        item.id === "ALL"
          ? data.jobs.length
          : data.jobs.filter((job) => statusFor(job) === item.id).length,
      );
    }
    return next;
  }, [data.jobs]);
  const visibleJobs = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase("vi");
    return data.jobs.filter((job) => {
      if (filter !== "ALL" && statusFor(job) !== filter) return false;
      if (!normalized) return true;
      const deal = dealById.get(job.deal_id);
      return [
        deal?.title,
        deal?.shop_id,
        deal?.item_id,
        job.route_id,
        job.destination_group_id,
        job.destination_channel,
        job.payload_text,
      ]
        .filter(Boolean)
        .some((value) => value!.toLocaleLowerCase("vi").includes(normalized));
    });
  }, [data.jobs, dealById, filter, query]);
  const currentCaption = selectedJob
    ? (selectedDeal?.edited_caption ?? selectedJob.payload_text)
    : "";
  const captionDraft =
    captionEdit?.jobId === selectedJobId ? captionEdit.draft : currentCaption;
  const editing = editingJobId === selectedJobId;
  const captionDirty = captionDraft !== currentCaption;
  const canEdit = Boolean(
    selectedJob && selectedDeal && isPendingAction(selectedJob),
  );

  function updateDealInState(updated: Deal, caption?: string) {
    setData((current) => ({
      deals: current.deals.map((deal) =>
        deal.id === updated.id ? updated : deal,
      ),
      jobs:
        caption === undefined
          ? current.jobs
          : current.jobs.map((job) =>
              job.deal_id === updated.id && job.status === "PENDING_REVIEW"
                ? {
                    ...job,
                    payload_text: caption,
                    updated_at: updated.updated_at,
                  }
                : job,
            ),
    }));
  }

  async function saveCaption() {
    if (!selectedJob || !selectedDeal || !captionDraft.trim()) {
      setFormError("Nội dung gửi không được để trống.");
      return;
    }
    const previous = currentCaption;
    setSaving(true);
    setFormError("");
    try {
      const updated = await tauriClient.updateDeal({
        id: selectedDeal.id,
        edited_caption: captionDraft,
      });
      updateDealInState(updated, captionDraft);
      setCaptionEdit({ jobId: selectedJobId, draft: captionDraft });
      setUndoCaption({ dealId: updated.id, caption: previous });
      setEditingJobId(null);
      setStatusMessage("Đã lưu nội dung cho các đích đang chờ duyệt.");
    } catch (error) {
      setFormError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  async function undoCaptionEdit() {
    if (!undoCaption) return;
    setSaving(true);
    setFormError("");
    try {
      const updated = await tauriClient.updateDeal({
        id: undoCaption.dealId,
        edited_caption: undoCaption.caption,
      });
      updateDealInState(updated, undoCaption.caption);
      setCaptionEdit({ jobId: selectedJobId, draft: undoCaption.caption });
      setUndoCaption(null);
      setStatusMessage("Đã hoàn tác chỉnh sửa nội dung.");
    } catch (error) {
      setFormError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  async function runConfirmation() {
    if (!selectedJob || !selectedDeal || !confirmation) return;
    if (confirmation !== "skip" && !allowPublish) {
      setFormError("Hãy xác nhận rõ ràng trước khi xếp nội dung vào hàng chờ.");
      return;
    }
    setBusyAction(true);
    setFormError("");
    try {
      if (confirmation === "approve") {
        const result = await tauriClient.approveDeal({
          id: selectedDeal.id,
          allow_publish: true,
        });
        setData((current) => ({
          deals: current.deals.map((deal) =>
            deal.id === result.deal.id ? result.deal : deal,
          ),
          jobs: current.jobs.map((job) =>
            job.deal_id === result.deal.id && job.status === "PENDING_REVIEW"
              ? {
                  ...job,
                  status: "QUEUED",
                  scheduled_at: null,
                  schedule_timezone: null,
                }
              : job,
          ),
        }));
        setStatusMessage(
          `${result.jobs_queued} đích đã vào hàng chờ. Chưa có tin nào được gửi.`,
        );
      } else if (confirmation === "schedule") {
        const scheduledAtValue = scheduleLocalInputToUtc(scheduleInput);
        if (
          !scheduledAtValue ||
          new Date(scheduledAtValue).getTime() <= Date.now()
        ) {
          setScheduleInvalid(true);
          setFormError("Chọn thời điểm trong tương lai theo giờ Việt Nam.");
          setBusyAction(false);
          return;
        }
        const scheduledAt = createIsoUtcTimestamp(new Date(scheduledAtValue));
        const result = await tauriClient.scheduleDeal({
          id: selectedDeal.id,
          scheduled_at: scheduledAt,
          schedule_timezone: SCHEDULE_TIMEZONE,
          allow_publish: true,
        });
        setData((current) => ({
          deals: current.deals.map((deal) =>
            deal.id === result.deal.id ? result.deal : deal,
          ),
          jobs: current.jobs.map((job) =>
            job.deal_id === result.deal.id && job.status === "PENDING_REVIEW"
              ? {
                  ...job,
                  status: "QUEUED",
                  scheduled_at: scheduledAt,
                  schedule_timezone: SCHEDULE_TIMEZONE,
                }
              : job,
          ),
        }));
        setStatusMessage(
          `${result.jobs_queued} đích đã được lên lịch. Chưa có tin nào được gửi.`,
        );
      } else {
        const skipped = await tauriClient.rejectDeal({ id: selectedDeal.id });
        setData((current) => ({
          deals: current.deals.map((deal) =>
            deal.id === skipped.id ? skipped : deal,
          ),
          jobs: current.jobs.map((job) =>
            job.deal_id === skipped.id && job.status === "PENDING_REVIEW"
              ? { ...job, status: "SKIPPED", updated_at: skipped.updated_at }
              : job,
          ),
        }));
        setLastSkipped({ dealId: skipped.id, updatedAt: skipped.updated_at });
        setStatusMessage("Đã bỏ qua nội dung. Bạn có thể hoàn tác ngay.");
      }
      setConfirmation(null);
      setAllowPublish(false);
    } catch (error) {
      setFormError(errorMessage(error));
    } finally {
      setBusyAction(false);
    }
  }

  async function undoSkip() {
    if (!lastSkipped) return;
    setBusyAction(true);
    setFormError("");
    try {
      const restored = await tauriClient.undoSkipDeal({
        id: lastSkipped.dealId,
        expected_updated_at: lastSkipped.updatedAt,
      });
      setData((current) => ({
        deals: current.deals.map((deal) =>
          deal.id === restored.id ? restored : deal,
        ),
        jobs: current.jobs.map((job) =>
          job.deal_id === restored.id && job.status === "SKIPPED"
            ? {
                ...job,
                status: "PENDING_REVIEW",
                updated_at: restored.updated_at,
              }
            : job,
        ),
      }));
      setLastSkipped(null);
      setStatusMessage("Đã khôi phục nội dung về danh sách cần duyệt.");
    } catch (error) {
      setFormError(errorMessage(error));
    } finally {
      setBusyAction(false);
    }
  }

  async function simulateMockSend() {
    if (!selectedJob || selectedJob.destination_channel !== "MOCK") return;
    setBusyAction(true);
    setFormError("");
    try {
      const sent = await tauriClient.simulateMockSend({ id: selectedJob.id });
      setData((current) => ({
        ...current,
        jobs: current.jobs.map((job) => (job.id === sent.id ? sent : job)),
      }));
      setStatusMessage(
        "Đã mô phỏng trạng thái gửi MOCK cục bộ; không gọi connector.",
      );
    } catch (error) {
      setFormError(errorMessage(error));
    } finally {
      setBusyAction(false);
    }
  }

  function openConfirmation(action: Exclude<ConfirmationAction, null>) {
    setFormError("");
    setAllowPublish(false);
    setScheduleInput("");
    setScheduleInvalid(action === "schedule");
    setConfirmation(action);
  }

  if (!desktop) {
    return (
      <section
        className="mx-auto max-w-4xl space-y-4 p-6"
        data-testid="queue-page"
      >
        <div>
          <p className="text-xs font-semibold tracking-[0.16em] text-muted-foreground uppercase">
            Hàng chờ · P0
          </p>
          <h1 className="mt-2 font-heading text-2xl font-semibold">
            Hàng đợi duyệt
          </h1>
        </div>
        <Alert>
          <CircleHelp aria-hidden="true" />
          <AlertTitle>Cần ứng dụng desktop</AlertTitle>
          <AlertDescription>
            Hàng chờ dùng dữ liệu SQLite cục bộ; trang này không tạo dữ liệu mẫu
            hoặc gọi dịch vụ bên ngoài.
          </AlertDescription>
        </Alert>
      </section>
    );
  }

  const dialogTitle =
    confirmation === "approve"
      ? "Duyệt và đưa vào hàng chờ"
      : confirmation === "schedule"
        ? "Lên lịch gửi"
        : "Bỏ qua nội dung này";
  return (
    <main
      className="mx-auto max-w-7xl space-y-5 p-4 md:p-6"
      data-testid="queue-page"
    >
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-2xl">
          <p className="text-xs font-semibold tracking-[0.16em] text-muted-foreground uppercase">
            Hàng chờ · Bản nháp trước, gửi sau
          </p>
          <h1 className="mt-2 font-heading text-2xl font-semibold tracking-tight">
            Hàng đợi duyệt
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Kiểm tra từng đích, giữ quyền duyệt rõ ràng và xem trước đúng nội
            dung sẽ xếp hàng.
          </p>
        </div>
        <Button
          variant="outline"
          onClick={reloadQueue}
          disabled={loading || busyAction}
        >
          <RotateCcw aria-hidden="true" /> Làm mới
        </Button>
      </header>

      <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">
        <ShieldCheck
          className="size-4 shrink-0 text-primary"
          aria-hidden="true"
        />
        <span>
          Không có nội dung nào được gửi chỉ vì mở trang hoặc xem trước. Duyệt
          cần xác nhận riêng; mô phỏng MOCK không gọi connector.
        </span>
      </div>

      {loadError ? (
        <Alert variant="destructive" role="alert">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>Không thể đọc hàng chờ</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{loadError}</span>
            <Button variant="outline" size="sm" onClick={reloadQueue}>
              Thử lại
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {formError ? (
        <Alert variant="destructive" role="alert">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>Chưa hoàn tất thao tác</AlertTitle>
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      ) : null}
      <p className="sr-only" role="status" aria-live="polite">
        {statusMessage}
      </p>

      {lastSkipped ? (
        <Alert>
          <RotateCcw aria-hidden="true" />
          <AlertTitle>Thao tác vừa bỏ qua có thể hoàn tác</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>
              Nội dung sẽ trở lại trạng thái cần duyệt nếu chưa có thay đổi mới.
            </span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void undoSkip()}
              disabled={busyAction}
            >
              Hoàn tác bỏ qua
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <nav
        aria-label="Lọc trạng thái hàng chờ"
        className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1"
      >
        {filters.map((item) => (
          <Button
            key={item.id}
            type="button"
            size="sm"
            variant={filter === item.id ? "secondary" : "ghost"}
            aria-pressed={filter === item.id}
            onClick={() => setFilter(item.id)}
          >
            {item.label}
            <span className="ml-1 text-xs text-muted-foreground">
              {counts.get(item.id) ?? 0}
            </span>
          </Button>
        ))}
      </nav>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(18rem,0.8fr)_minmax(0,1.6fr)]">
        <Card className="min-w-0">
          <CardHeader className="border-b">
            <CardTitle className="flex items-center justify-between gap-3">
              <span>Danh sách đích</span>
              <Badge variant="outline">{visibleJobs.length} mục</Badge>
            </CardTitle>
            <div className="relative mt-3">
              <Search
                className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                aria-label="Tìm trong hàng chờ"
                className="pl-9"
                placeholder="Tìm sản phẩm, tuyến hoặc nhóm"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
          </CardHeader>
          <CardContent className="p-0">
            {loading ? (
              <div
                className="space-y-3 p-4"
                aria-label="Đang tải hàng chờ"
                role="status"
              >
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-16 w-full" />
              </div>
            ) : loadError ? null : visibleJobs.length === 0 ? (
              <div className="px-5 py-12 text-center">
                <div className="mx-auto mb-3 grid size-10 place-items-center rounded-full bg-muted text-muted-foreground">
                  <Sparkles aria-hidden="true" />
                </div>
                <h2 className="font-medium">
                  {query
                    ? "Không tìm thấy mục phù hợp"
                    : "Chưa có nội dung ở trạng thái này"}
                </h2>
                <p className="mx-auto mt-1 max-w-xs text-sm text-muted-foreground">
                  Nội dung được đưa vào đây sau khi bộ xử lý tạo bản nháp có
                  đích cụ thể.
                </p>
              </div>
            ) : (
              <ul
                className="divide-y divide-border"
                aria-label="Các mục hàng chờ"
              >
                {visibleJobs.map((job) => {
                  const deal = dealById.get(job.deal_id);
                  const active = job.id === selectedJobId;
                  return (
                    <li key={job.id}>
                      <button
                        type="button"
                        className={`w-full px-4 py-3 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${active ? "bg-muted/60" : ""}`}
                        aria-pressed={active}
                        onClick={() => {
                          if (job.id !== selectedJobId) {
                            setCaptionEdit(null);
                            setEditingJobId(null);
                          }
                          setSelectedJobId(job.id);
                        }}
                      >
                        <span className="flex items-start justify-between gap-3">
                          <span className="min-w-0">
                            <span className="block truncate font-medium">
                              {deal?.title ||
                                `Sản phẩm ${deal?.item_id ?? job.deal_id}`}
                            </span>
                            <span className="mt-1 block truncate text-xs text-muted-foreground">
                              {job.destination_channel} ·{" "}
                              {job.destination_group_id}
                            </span>
                          </span>
                          <Badge variant={statusTone(job.status)}>
                            {statusLabel(job.status, job.scheduled_at)}
                          </Badge>
                        </span>
                        <span className="mt-2 flex items-center justify-between gap-3 text-xs text-muted-foreground">
                          <span>Mã {deal?.item_id ?? job.deal_id}</span>
                          <span>
                            {job.scheduled_at
                              ? formatTime(job.scheduled_at)
                              : formatTime(job.created_at)}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card className="min-w-0">
          {loading ? (
            <div
              className="space-y-4 p-5"
              aria-label="Đang tải bản xem trước"
              role="status"
            >
              <Skeleton className="h-8 w-48" />
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-40 w-full" />
            </div>
          ) : selectedJob && selectedDeal ? (
            <>
              <CardHeader className="border-b">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                      Bản xem trước · {selectedDeal.shop_id}/
                      {selectedDeal.item_id}
                    </p>
                    <CardTitle className="mt-1 truncate text-lg">
                      {selectedDeal.title || "Sản phẩm chưa có tên"}
                    </CardTitle>
                    <p className="mt-1 text-sm text-muted-foreground">
                      Tuyến {selectedJob.route_id} · nguồn chỉ dùng để đối chiếu
                    </p>
                  </div>
                  <Badge variant={statusTone(selectedJob.status)}>
                    {statusLabel(selectedJob.status, selectedJob.scheduled_at)}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-5 p-5">
                {selectedDeal.variant_warning ? (
                  <Alert variant="destructive">
                    <AlertCircle aria-hidden="true" />
                    <AlertTitle>Kiểm tra biến thể trước khi duyệt</AlertTitle>
                    <AlertDescription>
                      {selectedDeal.variant_warning}
                    </AlertDescription>
                  </Alert>
                ) : null}
                {duplicateDeals.length > 0 ? (
                  <Alert>
                    <AlertCircle aria-hidden="true" />
                    <AlertTitle>Có thể trùng sản phẩm</AlertTitle>
                    <AlertDescription>
                      Có {duplicateDeals.length} deal khác cùng mã shop và sản
                      phẩm trong lịch sử. Hãy đối chiếu trước khi xếp hàng.
                    </AlertDescription>
                  </Alert>
                ) : null}

                <section
                  aria-labelledby="deal-destination-heading"
                  className="space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h2
                      id="deal-destination-heading"
                      className="text-sm font-semibold"
                    >
                      Đích nhận nội dung
                    </h2>
                    <span className="text-xs text-muted-foreground">
                      {siblingJobs.length} đích
                    </span>
                  </div>
                  <ul className="space-y-2">
                    {siblingJobs.map((job) => (
                      <li
                        key={job.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-sm"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <ArrowDownRight
                            className="size-4 shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
                          <span className="truncate">
                            {job.destination_channel} ·{" "}
                            {job.destination_group_id}
                          </span>
                        </span>
                        <span className="flex items-center gap-2 text-xs text-muted-foreground">
                          <span>
                            {statusLabel(job.status, job.scheduled_at)}
                          </span>
                          {job.scheduled_at ? (
                            <span>· {formatTime(job.scheduled_at)}</span>
                          ) : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>

                <section
                  aria-labelledby="caption-heading"
                  className="space-y-2"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h2
                        id="caption-heading"
                        className="text-sm font-semibold"
                      >
                        Nội dung gửi
                      </h2>
                      <p className="text-xs text-muted-foreground">
                        Đây là nội dung của công việc; sửa sẽ cập nhật các đích
                        còn chờ duyệt.
                      </p>
                    </div>
                    {canEdit && !editing ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setEditingJobId(selectedJobId)}
                      >
                        Sửa nội dung
                      </Button>
                    ) : null}
                  </div>
                  {editing ? (
                    <div className="space-y-2">
                      <Label htmlFor="queue-caption">Chú thích gửi</Label>
                      <Textarea
                        id="queue-caption"
                        rows={7}
                        maxLength={4000}
                        value={captionDraft}
                        onChange={(event) =>
                          setCaptionEdit({
                            jobId: selectedJobId,
                            draft: event.target.value,
                          })
                        }
                      />
                      <p className="text-right text-xs text-muted-foreground">
                        {captionDraft.length}/4000 ký tự
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          onClick={() => void saveCaption()}
                          disabled={
                            saving || !captionDraft.trim() || !captionDirty
                          }
                        >
                          <Check aria-hidden="true" /> Lưu nội dung
                        </Button>
                        <Button
                          variant="outline"
                          onClick={() => {
                            setCaptionEdit({
                              jobId: selectedJobId,
                              draft: currentCaption,
                            });
                            setEditingJobId(null);
                          }}
                          disabled={saving}
                        >
                          <X aria-hidden="true" /> Hủy sửa
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div
                      className="whitespace-pre-wrap rounded-lg border border-border bg-muted/20 p-4 text-sm leading-relaxed"
                      data-testid="queue-caption-preview"
                    >
                      {captionDraft || "Chưa có nội dung xem trước."}
                    </div>
                  )}
                  {undoCaption &&
                  undoCaption.dealId === selectedDeal.id &&
                  !editing ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void undoCaptionEdit()}
                      disabled={saving}
                    >
                      <RotateCcw aria-hidden="true" /> Hoàn tác sửa nội dung
                    </Button>
                  ) : null}
                </section>

                <section
                  aria-labelledby="product-link-heading"
                  className="space-y-2"
                >
                  <h2
                    id="product-link-heading"
                    className="text-sm font-semibold"
                  >
                    Liên kết sản phẩm
                  </h2>
                  <a
                    className="inline-flex max-w-full items-center gap-2 break-all text-sm text-primary underline underline-offset-4"
                    href={
                      selectedDeal.affiliate_url || selectedDeal.canonical_url
                    }
                    target="_blank"
                    rel="noreferrer"
                  >
                    <span className="truncate">
                      {selectedDeal.affiliate_url || selectedDeal.canonical_url}
                    </span>
                    <ExternalLink
                      className="size-3.5 shrink-0"
                      aria-hidden="true"
                    />
                  </a>
                  <p className="text-xs text-muted-foreground">
                    Trạng thái attribution: {selectedDeal.attribution}. Liên kết
                    chưa chứng minh click hoặc hoa hồng.
                  </p>
                </section>

                <div className="border-t border-border pt-4">
                  {isPendingAction(selectedJob) ? (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        onClick={() => openConfirmation("approve")}
                        disabled={busyAction || editing || saving}
                      >
                        <CheckCircle2 aria-hidden="true" /> Duyệt & xếp hàng
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => openConfirmation("schedule")}
                        disabled={busyAction || editing || saving}
                      >
                        <CalendarClock aria-hidden="true" /> Lên lịch
                      </Button>
                      <Button
                        variant="ghost"
                        onClick={() => openConfirmation("skip")}
                        disabled={busyAction || editing || saving}
                      >
                        <SkipForward aria-hidden="true" /> Bỏ qua
                      </Button>
                    </div>
                  ) : selectedJobHasFutureSchedule ? (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Clock3 className="size-4" aria-hidden="true" /> Đã lên
                      lịch {formatTime(selectedJob.scheduled_at)} theo giờ Việt
                      Nam.
                    </div>
                  ) : selectedJob.status === "QUEUED" &&
                    selectedJob.destination_channel === "MOCK" ? (
                    <div className="flex flex-wrap items-center gap-3">
                      <Button
                        variant="outline"
                        onClick={() => void simulateMockSend()}
                        disabled={busyAction}
                      >
                        <Send aria-hidden="true" /> Mô phỏng gửi MOCK
                      </Button>
                      <span className="text-xs text-muted-foreground">
                        Chỉ cập nhật trạng thái mẫu; không gọi connector.
                      </span>
                    </div>
                  ) : selectedJob.status === "QUEUED" &&
                    selectedJob.scheduled_at ? (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Clock3 className="size-4" aria-hidden="true" /> Đã lên
                      lịch {formatTime(selectedJob.scheduled_at)} theo giờ Việt
                      Nam.
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      Trạng thái này chỉ đọc; mọi thao tác tiếp theo cần một
                      bước riêng.
                    </p>
                  )}
                  {selectedJob.status === "SENDING" ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Đang xử lý. Kết quả chưa được xác nhận cho đến khi trạng
                      thái cập nhật.
                    </p>
                  ) : null}
                </div>
              </CardContent>
            </>
          ) : (
            <div className="flex min-h-80 flex-col items-center justify-center px-8 py-12 text-center">
              <div className="mb-3 grid size-10 place-items-center rounded-full bg-muted text-muted-foreground">
                <CircleHelp aria-hidden="true" />
              </div>
              <h2 className="font-medium">Chọn một mục để xem chi tiết</h2>
              <p className="mt-1 max-w-sm text-sm text-muted-foreground">
                Mỗi dòng là một đích gửi riêng; xác nhận nội dung và trạng thái
                của từng đích trước khi thao tác.
              </p>
            </div>
          )}
        </Card>
      </div>

      <Dialog
        open={confirmation !== null}
        onOpenChange={(open) => {
          if (!open && !busyAction) setConfirmation(null);
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{dialogTitle}</DialogTitle>
            <DialogDescription>
              {confirmation === "skip"
                ? "Các đích đang chờ duyệt sẽ chuyển sang đã bỏ qua. Bạn có thể hoàn tác ngay sau đó."
                : "Xác nhận này chỉ đưa công việc vào hàng chờ; sender vẫn cần được bật riêng. Chọn đúng đích trước khi tiếp tục."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <ul
              className="space-y-2 rounded-lg border border-border p-3 text-sm"
              aria-label="Đích trong thao tác xác nhận"
            >
              {siblingJobs
                .filter((job) => job.status === "PENDING_REVIEW")
                .map((job) => (
                  <li
                    key={job.id}
                    className="flex items-center justify-between gap-3"
                  >
                    <span className="min-w-0 truncate">
                      {job.destination_channel} · {job.destination_group_id}
                    </span>
                    <Badge variant="outline">
                      {job.destination_account_id}
                    </Badge>
                  </li>
                ))}
            </ul>
            {confirmation !== "skip" ? (
              <>
                {confirmation === "schedule" ? (
                  <div className="space-y-2">
                    <Label htmlFor="queue-scheduled-at">
                      Thời điểm gửi · giờ Việt Nam (UTC+7)
                    </Label>
                    <Input
                      id="queue-scheduled-at"
                      type="datetime-local"
                      value={scheduleInput}
                      onChange={(event) => {
                        const value = event.target.value;
                        const scheduledAt = scheduleLocalInputToUtc(value);
                        setScheduleInput(value);
                        setScheduleInvalid(
                          !scheduledAt ||
                            new Date(scheduledAt).getTime() <= Date.now(),
                        );
                      }}
                    />
                    <p className="text-xs text-muted-foreground">
                      Lưu thành UTC và giữ nhãn múi giờ Asia/Ho_Chi_Minh để hiển
                      thị nhất quán.
                    </p>
                  </div>
                ) : null}
                <div className="flex items-start gap-2 rounded-lg border border-border p-3">
                  <Checkbox
                    id="queue-explicit-publish-allow"
                    checked={allowPublish}
                    onCheckedChange={(checked) =>
                      setAllowPublish(checked === true)
                    }
                  />
                  <Label
                    htmlFor="queue-explicit-publish-allow"
                    className="leading-relaxed"
                  >
                    Tôi đã xem nội dung và các đích trên, đồng ý đưa công việc
                    vào hàng chờ gửi.
                  </Label>
                </div>
              </>
            ) : null}
          </div>
          {formError && confirmation ? (
            <p className="text-sm text-destructive" role="alert">
              {formError}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setConfirmation(null)}
              disabled={busyAction}
            >
              Để sau
            </Button>
            <Button
              variant={confirmation === "skip" ? "destructive" : "default"}
              onClick={() => void runConfirmation()}
              disabled={
                busyAction ||
                (confirmation !== "skip" && !allowPublish) ||
                scheduleInvalid
              }
            >
              {confirmation === "skip"
                ? "Bỏ qua mục này"
                : confirmation === "schedule"
                  ? "Xác nhận lịch"
                  : "Đồng ý xếp hàng"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </main>
  );
}
