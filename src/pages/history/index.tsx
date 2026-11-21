import { useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import {
  createIsoUtcTimestamp,
  type ActivityEvent,
  type ChannelType,
  type HistoryDetail,
  type HistoryFilters,
  type HistoryRecord,
  type HistoryStatus,
  type PaginatedResponse,
} from "@bonbon/contracts";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { tauriClient } from "@/lib/tauri-client";

const PAGE_SIZE = 25;
const TIME_ZONE = "Asia/Ho_Chi_Minh";
const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/u;
const SUB_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u;

type FilterDraft = {
  sourceAccountId: string;
  sourceChannel: string;
  sourceGroupId: string;
  destinationAccountId: string;
  destinationChannel: string;
  destinationGroupId: string;
  status: string;
  subId: string;
  fromDate: string;
  toDate: string;
};

type ListState =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "error" }
  | { kind: "ready"; result: PaginatedResponse<HistoryRecord> };

type DetailState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; detail: HistoryDetail };

const emptyDraft: FilterDraft = {
  sourceAccountId: "",
  sourceChannel: "",
  sourceGroupId: "",
  destinationAccountId: "",
  destinationChannel: "",
  destinationGroupId: "",
  status: "",
  subId: "",
  fromDate: "",
  toDate: "",
};

const channelOptions: Array<{ value: ChannelType; label: string }> = [
  { value: "MOCK", label: "Mock" },
  { value: "ZALO_PERSONAL", label: "Zalo cá nhân" },
  { value: "ZALO_GMF", label: "Zalo OA" },
  { value: "TELEGRAM", label: "Telegram" },
];

const statusOptions: Array<{ value: HistoryStatus; label: string }> = [
  { value: "PENDING_REVIEW", label: "Chờ duyệt" },
  { value: "APPROVED", label: "Đã duyệt" },
  { value: "QUEUED", label: "Đang chờ gửi" },
  { value: "SENDING", label: "Đang gửi" },
  { value: "SENT", label: "Đã gửi" },
  { value: "FAILED", label: "Thất bại" },
  { value: "UNKNOWN", label: "Chưa rõ kết quả" },
  { value: "SKIPPED", label: "Đã bỏ qua" },
  { value: "CANCELLED", label: "Đã hủy" },
];

const selectClassName =
  "h-8 w-full rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50";

function isDesktopWebView() {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function channelLabel(channel?: ChannelType | null) {
  if (!channel) return "Không có dữ liệu kênh";
  return (
    channelOptions.find((option) => option.value === channel)?.label ??
    "Kênh không xác định"
  );
}

function statusLabel(status: string) {
  return (
    statusOptions.find((option) => option.value === status)?.label ??
    "Trạng thái không xác định"
  );
}

function statusVariant(status: string) {
  if (status === "SENT") return "default" as const;
  if (status === "FAILED" || status === "UNKNOWN")
    return "destructive" as const;
  if (status === "PENDING_REVIEW") return "secondary" as const;
  return "outline" as const;
}

function formatTimestamp(value?: string | null) {
  if (!value) return "Không có thời gian";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Thời gian không hợp lệ";
  return new Intl.DateTimeFormat("vi-VN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: TIME_ZONE,
  }).format(date);
}

function isCalendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

function localDateBound(value: string, endOfDay: boolean) {
  const time = endOfDay ? "23:59:59.999" : "00:00:00.000";
  const date = new Date(`${value}T${time}+07:00`);
  return Number.isFinite(date.getTime())
    ? createIsoUtcTimestamp(date)
    : undefined;
}

function normalizedFilters(draft: FilterDraft): {
  filters?: HistoryFilters;
  error?: string;
} {
  const sourceAccountId = draft.sourceAccountId.trim();
  const sourceGroupId = draft.sourceGroupId.trim();
  const destinationAccountId = draft.destinationAccountId.trim();
  const destinationGroupId = draft.destinationGroupId.trim();
  const subId = draft.subId.trim();

  if (sourceAccountId && !ID_PATTERN.test(sourceAccountId)) {
    return { error: "Mã tài khoản nguồn không hợp lệ." };
  }
  if (destinationAccountId && !ID_PATTERN.test(destinationAccountId)) {
    return { error: "Mã tài khoản đích không hợp lệ." };
  }
  if (sourceGroupId && !ID_PATTERN.test(sourceGroupId)) {
    return { error: "Mã nhóm nguồn không hợp lệ." };
  }
  if (destinationGroupId && !ID_PATTERN.test(destinationGroupId)) {
    return { error: "Mã nhóm đích không hợp lệ." };
  }
  if (sourceGroupId && !sourceAccountId) {
    return { error: "Nhập mã tài khoản nguồn để lọc theo nhóm nguồn." };
  }
  if (destinationGroupId && !destinationAccountId) {
    return { error: "Nhập mã tài khoản đích để lọc theo nhóm đích." };
  }
  if (subId && !SUB_ID_PATTERN.test(subId)) {
    return {
      error:
        "Mã phụ chỉ được gồm chữ, số, gạch dưới hoặc gạch nối (tối đa 64 ký tự).",
    };
  }
  if (draft.fromDate && !isCalendarDate(draft.fromDate)) {
    return { error: "Ngày bắt đầu không hợp lệ." };
  }
  if (draft.toDate && !isCalendarDate(draft.toDate)) {
    return { error: "Ngày kết thúc không hợp lệ." };
  }
  if (draft.fromDate && draft.toDate && draft.fromDate > draft.toDate) {
    return { error: "Ngày bắt đầu phải trước hoặc trùng ngày kết thúc." };
  }

  const sourceChannel = draft.sourceChannel as ChannelType | "";
  const destinationChannel = draft.destinationChannel as ChannelType | "";
  const status = draft.status as HistoryStatus | "";
  const filters: HistoryFilters = {};
  if (sourceAccountId) filters.source_account_id = sourceAccountId;
  if (sourceChannel) filters.source_channel = sourceChannel;
  if (sourceGroupId) filters.source_group_id = sourceGroupId;
  if (destinationAccountId) {
    filters.destination_account_id = destinationAccountId;
  }
  if (destinationChannel) filters.destination_channel = destinationChannel;
  if (destinationGroupId) filters.destination_group_id = destinationGroupId;
  if (status) filters.status = status;
  if (subId) filters.sub_id = subId;
  if (draft.fromDate) {
    const from = localDateBound(draft.fromDate, false);
    if (!from) return { error: "Không thể chuyển ngày bắt đầu sang UTC." };
    filters.from = from;
  }
  if (draft.toDate) {
    const to = localDateBound(draft.toDate, true);
    if (!to) return { error: "Không thể chuyển ngày kết thúc sang UTC." };
    filters.to = to;
  }
  return { filters };
}

function safeFailureGuidance(status: string) {
  if (status === "UNKNOWN") {
    return "Chưa xác định được kết quả. Hãy đối chiếu phía nhận trước khi thao tác gửi lại để tránh trùng tin.";
  }
  if (status === "FAILED") {
    return "Không gửi được. Kiểm tra kết nối, quyền nhóm đích và cấu hình tuyến trước khi xử lý tiếp.";
  }
  return "Có ghi nhận lỗi. Mở các sự kiện bên dưới để xem thông tin đã được làm sạch.";
}

function orderedEvents(events: ActivityEvent[]) {
  return [...events].sort((left, right) => {
    const leftTime = Date.parse(left.created_at);
    const rightTime = Date.parse(right.created_at);
    if (!Number.isFinite(leftTime) && !Number.isFinite(rightTime)) return 0;
    if (!Number.isFinite(leftTime)) return 1;
    if (!Number.isFinite(rightTime)) return -1;
    return leftTime - rightTime;
  });
}

export function HistoryPage() {
  const [desktop] = useState(isDesktopWebView);
  const [draft, setDraft] = useState<FilterDraft>(emptyDraft);
  const [filters, setFilters] = useState<HistoryFilters>({});
  const [pageIndex, setPageIndex] = useState(0);
  const [retryCount, setRetryCount] = useState(0);
  const [listState, setListState] = useState<ListState>(() =>
    desktop ? { kind: "loading" } : { kind: "unavailable" },
  );
  const [filterError, setFilterError] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [exportMessage, setExportMessage] = useState("");
  const [exporting, setExporting] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [selectedRecord, setSelectedRecord] = useState<HistoryRecord | null>(
    null,
  );
  const [detailState, setDetailState] = useState<DetailState>({ kind: "idle" });
  const detailTriggerRef = useRef<HTMLButtonElement | null>(null);
  const listRequestRef = useRef(0);
  const detailRequestRef = useRef(0);

  useEffect(() => {
    if (!desktop) return;

    let active = true;
    const requestId = ++listRequestRef.current;
    void tauriClient
      .listJobs({ ...filters, limit: PAGE_SIZE, offset: pageIndex * PAGE_SIZE })
      .then((result) => {
        if (!active || requestId !== listRequestRef.current) return;
        setListState({ kind: "ready", result });
        setStatusMessage(`${result.total} bản ghi lịch sử.`);
      })
      .catch(() => {
        if (!active || requestId !== listRequestRef.current) return;
        setListState({ kind: "error" });
        setStatusMessage("");
      });

    return () => {
      active = false;
    };
  }, [desktop, filters, pageIndex, retryCount]);

  function updateDraft<K extends keyof FilterDraft>(
    key: K,
    value: FilterDraft[K],
  ) {
    setDraft((current) => ({ ...current, [key]: value }));
    setFilterError("");
  }

  function applyDraft(nextPage = 0) {
    const result = normalizedFilters(draft);
    setExportMessage("");
    setStatusMessage("");
    if (!result.filters) {
      setFilterError(result.error ?? "Bộ lọc không hợp lệ.");
      setStatusMessage("");
      return null;
    }
    setFilterError("");
    setListState({ kind: "loading" });
    setFilters(result.filters);
    setPageIndex(nextPage);
    return result.filters;
  }

  function resetFilters() {
    setDraft(emptyDraft);
    setListState({ kind: "loading" });
    setFilters({});
    setPageIndex(0);
    setFilterError("");
    setStatusMessage("Đã xóa bộ lọc lịch sử.");
    setExportMessage("");
  }

  function retryList() {
    setListState({ kind: "loading" });
    setStatusMessage("");
    setRetryCount((current) => current + 1);
  }

  async function exportHistory() {
    const applied = applyDraft();
    if (!applied) return;
    setExporting(true);
    setExportMessage("Đang xuất CSV lịch sử.");
    try {
      const result = await tauriClient.exportActivity({
        kind: "HISTORY",
        ...applied,
      });
      const filename =
        result.csv_path.split(/[\\/]/u).filter(Boolean).pop() ?? "history.csv";
      setExportMessage(
        `Đã xuất ${result.row_count} bản ghi vào ${filename}${result.truncated ? " (đã giới hạn số dòng)" : ""}.`,
      );
    } catch {
      setExportMessage("Không thể xuất CSV lịch sử. Hãy thử lại.");
    } finally {
      setExporting(false);
    }
  }

  async function loadDetail(record: HistoryRecord) {
    const requestId = ++detailRequestRef.current;
    setDetailState({ kind: "loading" });
    try {
      const detail = await tauriClient.getJob({ id: record.id });
      if (requestId !== detailRequestRef.current) return;
      setDetailState({ kind: "ready", detail });
    } catch {
      if (requestId !== detailRequestRef.current) return;
      setDetailState({ kind: "error" });
    }
  }

  function openDetail(record: HistoryRecord, trigger: HTMLButtonElement) {
    detailTriggerRef.current = trigger;
    setSelectedRecord(record);
    setDetailOpen(true);
    void loadDetail(record);
  }

  function closeDetail() {
    detailRequestRef.current += 1;
    setDetailOpen(false);
    setDetailState({ kind: "idle" });
    setSelectedRecord(null);
    const trigger = detailTriggerRef.current;
    if (trigger)
      requestAnimationFrame(() => trigger.isConnected && trigger.focus());
  }

  const result = listState.kind === "ready" ? listState.result : null;
  const hasFilters = Object.keys(filters).length > 0;
  const pageCount = result
    ? Math.max(1, Math.ceil(result.total / PAGE_SIZE))
    : 1;
  const events =
    detailState.kind === "ready"
      ? orderedEvents(detailState.detail.timeline)
      : [];
  const detailRecord =
    detailState.kind === "ready" ? detailState.detail : selectedRecord;

  return (
    <div className="space-y-6" data-testid="history-page">
      <header className="space-y-2">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          Lịch sử hoạt động
        </h1>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Tra cứu các bản ghi cục bộ và sự kiện theo tuyến. Thời gian hiển thị
          theo Asia/Ho_Chi_Minh; mã phụ trống ở bản ghi cũ được giữ là không có
          dữ liệu.
        </p>
      </header>

      {!desktop ? (
        <Alert>
          <AlertTitle>Cần ứng dụng desktop</AlertTitle>
          <AlertDescription>
            Lịch sử chỉ đọc cơ sở dữ liệu cục bộ trong ứng dụng desktop. Bản web
            này không tải dữ liệu mẫu hoặc dữ liệu tài khoản.
          </AlertDescription>
        </Alert>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Bộ lọc lịch sử</CardTitle>
              <CardDescription>
                Mã nhóm luôn phải đi cùng mã tài khoản tương ứng. Bộ lọc chỉ đọc
                dữ liệu cục bộ và không thay đổi quyền hoặc trạng thái gửi.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                className="space-y-5"
                onSubmit={(event) => {
                  event.preventDefault();
                  applyDraft();
                }}
              >
                <div className="grid gap-4 xl:grid-cols-2">
                  <fieldset className="grid gap-3 rounded-lg border border-border p-4">
                    <legend className="px-1 font-medium">Nguồn</legend>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-2">
                        <Label htmlFor="history-source-account">
                          Mã tài khoản nguồn
                        </Label>
                        <Input
                          autoComplete="off"
                          id="history-source-account"
                          onChange={(event) =>
                            updateDraft("sourceAccountId", event.target.value)
                          }
                          value={draft.sourceAccountId}
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="history-source-channel">
                          Kênh nguồn
                        </Label>
                        <select
                          className={selectClassName}
                          id="history-source-channel"
                          onChange={(event) =>
                            updateDraft("sourceChannel", event.target.value)
                          }
                          value={draft.sourceChannel}
                        >
                          <option value="">Tất cả kênh nguồn</option>
                          {channelOptions.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="history-source-group">
                        Mã nhóm nguồn
                      </Label>
                      <Input
                        autoComplete="off"
                        id="history-source-group"
                        onChange={(event) =>
                          updateDraft("sourceGroupId", event.target.value)
                        }
                        value={draft.sourceGroupId}
                      />
                      <p className="text-xs text-muted-foreground">
                        Cần nhập mã tài khoản nguồn để tránh trùng mã nhóm giữa
                        nhiều tài khoản.
                      </p>
                    </div>
                  </fieldset>

                  <fieldset className="grid gap-3 rounded-lg border border-border p-4">
                    <legend className="px-1 font-medium">Đích</legend>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-2">
                        <Label htmlFor="history-destination-account">
                          Mã tài khoản đích
                        </Label>
                        <Input
                          autoComplete="off"
                          id="history-destination-account"
                          onChange={(event) =>
                            updateDraft(
                              "destinationAccountId",
                              event.target.value,
                            )
                          }
                          value={draft.destinationAccountId}
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="history-destination-channel">
                          Kênh đích
                        </Label>
                        <select
                          className={selectClassName}
                          id="history-destination-channel"
                          onChange={(event) =>
                            updateDraft(
                              "destinationChannel",
                              event.target.value,
                            )
                          }
                          value={draft.destinationChannel}
                        >
                          <option value="">Tất cả kênh đích</option>
                          {channelOptions.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="history-destination-group">
                        Mã nhóm đích
                      </Label>
                      <Input
                        autoComplete="off"
                        id="history-destination-group"
                        onChange={(event) =>
                          updateDraft("destinationGroupId", event.target.value)
                        }
                        value={draft.destinationGroupId}
                      />
                      <p className="text-xs text-muted-foreground">
                        Cần nhập mã tài khoản đích để xác định đúng nhóm.
                      </p>
                    </div>
                  </fieldset>
                </div>

                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                  <div className="space-y-2">
                    <Label htmlFor="history-status">Trạng thái</Label>
                    <select
                      className={selectClassName}
                      id="history-status"
                      onChange={(event) =>
                        updateDraft("status", event.target.value)
                      }
                      value={draft.status}
                    >
                      <option value="">Tất cả trạng thái</option>
                      {statusOptions.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="history-sub-id">Mã phụ</Label>
                    <Input
                      autoComplete="off"
                      id="history-sub-id"
                      maxLength={64}
                      onChange={(event) =>
                        updateDraft("subId", event.target.value)
                      }
                      value={draft.subId}
                    />
                    <p className="text-xs text-muted-foreground">
                      Bản ghi cũ không có mã phụ sẽ hiển thị là không có dữ
                      liệu.
                    </p>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="history-from-date">Từ ngày (giờ VN)</Label>
                    <Input
                      id="history-from-date"
                      onChange={(event) =>
                        updateDraft("fromDate", event.target.value)
                      }
                      type="date"
                      value={draft.fromDate}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="history-to-date">Đến ngày (giờ VN)</Label>
                    <Input
                      id="history-to-date"
                      onChange={(event) =>
                        updateDraft("toDate", event.target.value)
                      }
                      type="date"
                      value={draft.toDate}
                    />
                  </div>
                </div>

                {filterError ? (
                  <Alert variant="destructive">
                    <AlertTitle>Bộ lọc chưa hợp lệ</AlertTitle>
                    <AlertDescription>{filterError}</AlertDescription>
                  </Alert>
                ) : null}

                <div className="flex flex-wrap items-center gap-2">
                  <Button type="submit">Áp dụng bộ lọc</Button>
                  <Button
                    onClick={resetFilters}
                    type="button"
                    variant="outline"
                  >
                    <RotateCcw aria-hidden="true" /> Xóa bộ lọc
                  </Button>
                  <Button
                    disabled={exporting}
                    onClick={() => void exportHistory()}
                    type="button"
                    variant="outline"
                  >
                    <Download aria-hidden="true" />
                    {exporting ? "Đang xuất…" : "Xuất CSV"}
                  </Button>
                  <Button
                    disabled={listState.kind === "loading"}
                    onClick={retryList}
                    type="button"
                    variant="ghost"
                  >
                    <RefreshCw aria-hidden="true" /> Tải lại
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          <p
            aria-live="polite"
            className="min-h-5 text-sm text-muted-foreground"
            data-testid="history-status"
            role="status"
          >
            {exportMessage || statusMessage}
          </p>

          {listState.kind === "loading" ? (
            <div
              aria-busy="true"
              aria-label="Đang tải lịch sử"
              className="space-y-3"
              role="status"
            >
              <Skeleton className="h-12" />
              <Skeleton className="h-72" />
            </div>
          ) : listState.kind === "error" ? (
            <Alert variant="destructive">
              <AlertTitle>Không thể tải lịch sử</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                <span>
                  Dữ liệu cục bộ chưa tải được. Kiểm tra ứng dụng desktop rồi
                  thử lại.
                </span>
                <Button onClick={retryList} type="button" variant="outline">
                  Thử tải lại
                </Button>
              </AlertDescription>
            </Alert>
          ) : listState.kind === "ready" && result ? (
            result.items.length === 0 ? (
              <section
                aria-live="polite"
                className="rounded-xl border border-dashed border-border bg-muted/20 p-8 text-center"
              >
                <h2 className="font-medium">
                  {hasFilters || pageIndex > 0
                    ? "Không tìm thấy bản ghi"
                    : "Chưa có lịch sử cục bộ"}
                </h2>
                <p className="mx-auto mt-2 max-w-xl text-sm text-muted-foreground">
                  {hasFilters || pageIndex > 0
                    ? "Thử đổi bộ lọc hoặc xóa bộ lọc để xem toàn bộ lịch sử."
                    : "Các bản ghi sẽ xuất hiện sau khi ứng dụng ghi nhận hoạt động cục bộ."}
                </p>
                {hasFilters ? (
                  <Button
                    className="mt-4"
                    onClick={resetFilters}
                    type="button"
                    variant="outline"
                  >
                    Đặt lại để xem toàn bộ
                  </Button>
                ) : null}
              </section>
            ) : (
              <Card>
                <CardHeader className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
                  <div className="space-y-1">
                    <CardTitle>Bản ghi lịch sử</CardTitle>
                    <CardDescription>
                      {result.total} bản ghi · trang {pageIndex + 1} /{" "}
                      {pageCount}
                    </CardDescription>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Mã phụ trống ở bản ghi cũ: không có dữ liệu
                  </p>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableCaption className="sr-only">
                      Lịch sử xử lý cục bộ, thời gian theo múi giờ Việt Nam
                    </TableCaption>
                    <TableHeader>
                      <TableRow>
                        <TableHead scope="col">Trạng thái</TableHead>
                        <TableHead scope="col">Nguồn</TableHead>
                        <TableHead scope="col">Đích</TableHead>
                        <TableHead scope="col">Mã phụ</TableHead>
                        <TableHead scope="col">Tạo lúc (VN)</TableHead>
                        <TableHead scope="col">
                          <span className="sr-only">Thao tác</span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {result.items.map((record) => (
                        <TableRow key={record.id}>
                          <TableCell>
                            <Badge variant={statusVariant(record.status)}>
                              {statusLabel(record.status)}
                            </Badge>
                          </TableCell>
                          <TableCell className="min-w-44 whitespace-normal">
                            <span className="block font-medium">
                              {channelLabel(record.source_channel)}
                            </span>
                            <span className="block text-xs text-muted-foreground">
                              {record.source_group_id ??
                                "Không có dữ liệu nhóm nguồn"}
                            </span>
                          </TableCell>
                          <TableCell className="min-w-44 whitespace-normal">
                            <span className="block font-medium">
                              {channelLabel(record.destination_channel)}
                            </span>
                            <span className="block text-xs text-muted-foreground">
                              {record.destination_group_id}
                            </span>
                          </TableCell>
                          <TableCell>
                            {record.sub_id ?? "Không có dữ liệu"}
                          </TableCell>
                          <TableCell>
                            {formatTimestamp(record.created_at)}
                          </TableCell>
                          <TableCell>
                            <Button
                              aria-label={`Chi tiết ${record.id}`}
                              onClick={(event) =>
                                openDetail(record, event.currentTarget)
                              }
                              size="sm"
                              type="button"
                              variant="outline"
                            >
                              <Eye aria-hidden="true" /> Chi tiết
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>

                  <nav
                    aria-label="Phân trang lịch sử"
                    className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4"
                  >
                    <p
                      aria-live="polite"
                      className="text-sm text-muted-foreground"
                    >
                      Trang {pageIndex + 1} / {pageCount} · {result.total} bản
                      ghi
                    </p>
                    <div className="flex gap-2">
                      <Button
                        aria-label="Trang trước"
                        disabled={pageIndex === 0}
                        onClick={() => {
                          setListState({ kind: "loading" });
                          setStatusMessage("");
                          setPageIndex((current) => Math.max(0, current - 1));
                        }}
                        type="button"
                        variant="outline"
                      >
                        <ChevronLeft aria-hidden="true" /> Trước
                      </Button>
                      <Button
                        aria-label="Trang kế tiếp"
                        disabled={!result.has_more}
                        onClick={() => {
                          setListState({ kind: "loading" });
                          setStatusMessage("");
                          setPageIndex((current) => current + 1);
                        }}
                        type="button"
                        variant="outline"
                      >
                        Sau <ChevronRight aria-hidden="true" />
                      </Button>
                    </div>
                  </nav>
                </CardContent>
              </Card>
            )
          ) : null}
        </>
      )}

      <Dialog
        onOpenChange={(open) => {
          if (!open) closeDetail();
        }}
        open={detailOpen}
      >
        <DialogContent
          className="inset-y-0 right-0 left-auto top-0 h-dvh max-h-dvh w-full max-w-xl translate-x-0 translate-y-0 overflow-y-auto rounded-none sm:max-w-xl sm:rounded-l-xl"
          showCloseButton={false}
        >
          <DialogHeader className="pr-8">
            <DialogTitle>Chi tiết lịch sử</DialogTitle>
            <DialogDescription>
              Thông tin chi tiết cục bộ. Nội dung tin nhắn, payload, stack
              trace, token, cookie và số điện thoại không được hiển thị.
            </DialogDescription>
          </DialogHeader>

          {detailState.kind === "loading" ? (
            <div
              aria-busy="true"
              aria-label="Đang tải chi tiết lịch sử"
              className="space-y-3 py-4"
              role="status"
            >
              <Skeleton className="h-20" />
              <Skeleton className="h-44" />
            </div>
          ) : detailState.kind === "error" ? (
            <Alert variant="destructive">
              <AlertTitle>Không thể tải chi tiết</AlertTitle>
              <AlertDescription className="space-y-3">
                <p>Không thể đọc dòng thời gian cục bộ. Hãy thử lại.</p>
                {selectedRecord ? (
                  <Button
                    onClick={() => void loadDetail(selectedRecord)}
                    type="button"
                    variant="outline"
                  >
                    Thử tải lại chi tiết
                  </Button>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : detailState.kind === "ready" && detailRecord ? (
            <div className="space-y-5">
              <Card size="sm">
                <CardHeader>
                  <CardTitle className="break-all">
                    Bản ghi {detailRecord.id}
                  </CardTitle>
                  <CardDescription>
                    Tuyến {detailRecord.route_id} · cập nhật lúc VN{" "}
                    {formatTimestamp(detailRecord.updated_at)}
                  </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <p className="text-xs text-muted-foreground">Trạng thái</p>
                    <Badge
                      className="mt-1"
                      variant={statusVariant(detailRecord.status)}
                    >
                      {statusLabel(detailRecord.status)}
                    </Badge>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Mã phụ</p>
                    <p className="mt-1 break-all">
                      {detailRecord.sub_id ?? "Không có dữ liệu (bản ghi cũ)"}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Nguồn</p>
                    <p className="mt-1 break-all">
                      {channelLabel(detailRecord.source_channel)} ·{" "}
                      {detailRecord.source_group_id ?? "Không có dữ liệu nhóm"}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Đích</p>
                    <p className="mt-1 break-all">
                      {channelLabel(detailRecord.destination_channel)} ·{" "}
                      {detailRecord.destination_group_id}
                    </p>
                  </div>
                  {detailRecord.last_error ? (
                    <div className="sm:col-span-2">
                      <Alert>
                        <AlertTitle>Gợi ý xử lý</AlertTitle>
                        <AlertDescription>
                          {safeFailureGuidance(detailRecord.status)} Thông tin
                          nhạy cảm đã được lược bỏ; xem các sự kiện bên dưới.
                        </AlertDescription>
                      </Alert>
                    </div>
                  ) : null}
                </CardContent>
              </Card>

              <section
                aria-labelledby="history-timeline-heading"
                className="space-y-3"
              >
                <div>
                  <h3 className="font-medium" id="history-timeline-heading">
                    Dòng thời gian sự kiện
                  </h3>
                  <p className="text-sm text-muted-foreground">
                    {events.length} sự kiện, sắp xếp từ cũ đến mới.
                  </p>
                </div>
                {detailState.detail.timeline_truncated ? (
                  <Alert>
                    <AlertTitle>Dòng thời gian đã được giới hạn</AlertTitle>
                    <AlertDescription>
                      Chỉ các sự kiện trong giới hạn an toàn của lịch sử được
                      hiển thị.
                    </AlertDescription>
                  </Alert>
                ) : null}
                {events.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
                    Chưa có sự kiện chi tiết cho bản ghi này.
                  </p>
                ) : (
                  <ol className="space-y-3 border-l border-border pl-4">
                    {events.map((event) => (
                      <li
                        className="relative space-y-1 rounded-lg border border-border bg-card p-3"
                        data-testid="history-timeline-event"
                        key={event.id}
                      >
                        <p className="font-medium break-words">
                          {event.event_type}
                        </p>
                        <p className="text-sm text-muted-foreground break-words">
                          {event.message}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {formatTimestamp(event.created_at)} · {event.severity}
                        </p>
                        {event.cause || event.phase ? (
                          <p className="text-xs text-muted-foreground">
                            {event.cause ? `Nguyên nhân: ${event.cause}` : null}
                            {event.cause && event.phase ? " · " : null}
                            {event.phase ? `Giai đoạn: ${event.phase}` : null}
                          </p>
                        ) : null}
                        {event.trace_id ? (
                          <p className="break-all text-xs">
                            Mã theo dõi: {event.trace_id}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            </div>
          ) : null}

          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>
              Đóng
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
