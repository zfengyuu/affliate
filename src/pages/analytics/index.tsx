import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { Download, Info, RefreshCw } from "lucide-react";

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
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableCaption,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

import {
  defaultRange,
  exportAnalytics,
  isDateRange,
  loadLocalMetrics,
  LOCAL_METRIC_LABELS,
  MAX_CSV_BYTES,
  parseShopeeCsv,
  REPORT_TIME_ZONE,
  ReportImportError,
  selectShopeeRows,
  SHOPEE_CSV_HEADER,
  SHOPEE_METRIC_LABELS,
  summarizeShopee,
  type LocalMetrics,
  type ShopeeReport,
} from "./model";

const ROWS_PER_PAGE = 25;
const numbers = new Intl.NumberFormat("vi-VN");
const importTime = new Intl.DateTimeFormat("vi-VN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: REPORT_TIME_ZONE,
});

type LocalState =
  | { kind: "unavailable" | "loading" }
  | { kind: "ready"; metrics: LocalMetrics }
  | { kind: "error" };

function MetricValues({
  metrics,
}: {
  metrics: { label: string; value?: number }[];
}) {
  return (
    <dl className="grid grid-cols-1 gap-4 sm:grid-cols-3 xl:grid-cols-4">
      {metrics.map(({ label, value }) => (
        <div key={label} className="flex flex-col gap-1">
          <dt className="text-sm text-muted-foreground">{label}</dt>
          <dd className="text-xl font-semibold tabular-nums">
            {value === undefined ? "Chưa có dữ liệu" : numbers.format(value)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function AnalyticsPage() {
  const desktop = "__TAURI_INTERNALS__" in window;
  const [range, setRange] = useState(defaultRange);
  const [draft, setDraft] = useState(range);
  const [rangeError, setRangeError] = useState(false);
  const [reload, setReload] = useState(0);
  const [local, setLocal] = useState<LocalState>(() => ({
    kind: desktop ? "loading" : "unavailable",
  }));
  const [report, setReport] = useState<ShopeeReport | null>(null);
  const [rowPage, setRowPage] = useState(0);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [exportError, setExportError] = useState(false);

  useEffect(() => {
    if (!desktop) return;
    const controller = new AbortController();
    void loadLocalMetrics(range, controller.signal).then(
      (metrics) => {
        if (!controller.signal.aborted) setLocal({ kind: "ready", metrics });
      },
      () => {
        if (!controller.signal.aborted) setLocal({ kind: "error" });
      },
    );
    return () => controller.abort();
  }, [desktop, range, reload]);

  const shopeeRows = selectShopeeRows(report, range);
  const shopee = shopeeRows.length ? summarizeShopee(shopeeRows) : undefined;
  const startRow = rowPage * ROWS_PER_PAGE;
  const endRow = Math.min(startRow + ROWS_PER_PAGE, shopeeRows.length);
  const localMetrics = local.kind === "ready" ? local.metrics : null;

  function applyRange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isDateRange(draft)) {
      setRangeError(true);
      return;
    }
    setRangeError(false);
    setExportError(false);
    if (draft.from === range.from && draft.to === range.to) return;
    if (desktop) setLocal({ kind: "loading" });
    setRange(draft);
    setRowPage(0);
  }

  function retryLocal() {
    setLocal({ kind: "loading" });
    setReload((attempt) => attempt + 1);
  }

  async function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    setImportError(null);
    setExportError(false);
    if (file.size > MAX_CSV_BYTES) {
      setImportError("Tệp CSV phải có dung lượng tối đa 2 MB.");
      return;
    }
    setImporting(true);
    try {
      const rows = parseShopeeCsv(await file.text());
      setReport({
        filename: file.name,
        rows,
        importedAt: new Date().toISOString(),
      });
      setRowPage(0);
    } catch (error) {
      setImportError(
        error instanceof ReportImportError
          ? error.message
          : "Không thể đọc tệp. Hãy thử chọn lại tệp CSV.",
      );
    } finally {
      setImporting(false);
    }
  }

  function downloadReport() {
    setExportError(false);
    try {
      const content = exportAnalytics(range, localMetrics, report);
      const url = URL.createObjectURL(
        new Blob([content], {
          type: "text/csv;charset=utf-8",
        }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = `bonbon-analytics-${range.from}-${range.to}.csv`;
      document.body.append(link);
      try {
        link.click();
      } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 0);
      }
    } catch {
      setExportError(true);
    }
  }

  return (
    <div
      className="mx-auto flex w-full max-w-6xl flex-col gap-6"
      data-testid="analytics-page"
    >
      <header>
        <h1 className="text-2xl font-bold tracking-tight">Báo cáo</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Theo dõi kết quả gửi trong ứng dụng và đối soát số liệu Shopee theo
          nguồn.
        </p>
      </header>

      <Card size="sm">
        <CardHeader>
          <CardTitle>Khoảng ngày báo cáo</CardTitle>
          <CardDescription>
            Cả hai ngày được tính theo {REPORT_TIME_ZONE} (UTC+07:00).
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end justify-between gap-4">
          <form
            onSubmit={applyRange}
            noValidate
            className="flex flex-col gap-2"
          >
            <FieldGroup className="flex flex-wrap items-end gap-3 sm:flex-row">
              <Field className="w-auto" data-invalid={rangeError}>
                <FieldLabel htmlFor="analytics-from">Từ ngày</FieldLabel>
                <Input
                  id="analytics-from"
                  type="date"
                  required
                  value={draft.from}
                  aria-invalid={rangeError}
                  aria-describedby={
                    rangeError ? "analytics-range-error" : undefined
                  }
                  onChange={(event) =>
                    setDraft({ ...draft, from: event.target.value })
                  }
                />
              </Field>
              <Field className="w-auto" data-invalid={rangeError}>
                <FieldLabel htmlFor="analytics-to">Đến ngày</FieldLabel>
                <Input
                  id="analytics-to"
                  type="date"
                  required
                  value={draft.to}
                  aria-invalid={rangeError}
                  aria-describedby={
                    rangeError ? "analytics-range-error" : undefined
                  }
                  onChange={(event) =>
                    setDraft({ ...draft, to: event.target.value })
                  }
                />
              </Field>
              <Button type="submit">Áp dụng</Button>
            </FieldGroup>
            {rangeError && (
              <FieldError id="analytics-range-error">
                Chọn đủ hai ngày và đặt ngày bắt đầu trước hoặc trùng ngày kết
                thúc.
              </FieldError>
            )}
          </form>
          <Button
            variant="outline"
            onClick={downloadReport}
            disabled={importing || (!localMetrics && !shopee)}
          >
            <Download data-icon="inline-start" aria-hidden="true" />
            Xuất báo cáo CSV
          </Button>
          {exportError && (
            <p role="alert">Không thể tải tệp CSV. Hãy thử lại.</p>
          )}
        </CardContent>
      </Card>

      <Card role="region" aria-labelledby="analytics-local">
        <CardHeader className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-col gap-1">
            <CardTitle id="analytics-local">Kết quả gửi</CardTitle>
            <CardDescription>
              Đếm lượt chuyển trạng thái hàng đợi từ {range.from} đến {range.to}
              .
            </CardDescription>
          </div>
          <Badge variant="secondary">Hoạt động cục bộ</Badge>
        </CardHeader>
        <CardContent>
          {local.kind === "unavailable" && (
            <Alert>
              <Info aria-hidden="true" />
              <AlertTitle>Cần ứng dụng desktop</AlertTitle>
              <AlertDescription>
                Mở ứng dụng desktop để xem nhật ký gửi trên thiết bị này.
              </AlertDescription>
            </Alert>
          )}
          {local.kind === "loading" && (
            <div role="status" className="flex flex-col gap-2">
              <span>Đang đọc nhật ký cục bộ…</span>
              <Skeleton className="h-12 w-full" />
            </div>
          )}
          {local.kind === "error" && (
            <div className="flex flex-col items-start gap-3">
              <Alert variant="destructive" role="alert">
                <AlertTitle>Chưa đọc được nhật ký</AlertTitle>
                <AlertDescription>
                  Hãy tải lại để lấy số liệu cục bộ cho khoảng ngày đã chọn.
                </AlertDescription>
              </Alert>
              <Button variant="outline" onClick={retryLocal}>
                <RefreshCw data-icon="inline-start" aria-hidden="true" />
                Tải lại nhật ký
              </Button>
            </div>
          )}
          {localMetrics && (
            <div role="status">
              <MetricValues
                metrics={Object.entries(LOCAL_METRIC_LABELS).map(
                  ([key, label]) => ({
                    label,
                    value: localMetrics[key as keyof LocalMetrics],
                  }),
                )}
              />
            </div>
          )}
        </CardContent>
      </Card>

      <Card role="region" aria-labelledby="analytics-shopee">
        <CardHeader className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-1">
            <CardTitle id="analytics-shopee">Đối soát Shopee</CardTitle>
            <CardDescription>
              Chỉ tính số liệu từ các dòng trong tệp bạn nhập và khoảng ngày đã
              chọn. Đồng bộ qua API Shopee chưa khả dụng.
            </CardDescription>
          </div>
          <Badge variant="outline">
            {report ? "Báo cáo Shopee nhập từ CSV" : "Chưa có nguồn Shopee"}
          </Badge>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <MetricValues
            metrics={Object.entries(SHOPEE_METRIC_LABELS).map(
              ([key, label]) => ({
                label,
                value: shopee?.[key as keyof typeof SHOPEE_METRIC_LABELS],
              }),
            )}
          />

          <FieldGroup>
            <Field data-invalid={Boolean(importError)}>
              <FieldLabel htmlFor="analytics-shopee-file">
                Nhập báo cáo Shopee CSV
              </FieldLabel>
              <Input
                id="analytics-shopee-file"
                className="max-w-md"
                type="file"
                accept=".csv,text/csv"
                disabled={importing}
                aria-invalid={Boolean(importError)}
                aria-describedby={
                  importError
                    ? "analytics-file-help analytics-import-error"
                    : "analytics-file-help"
                }
                onChange={(event) => {
                  void importFile(event);
                }}
              />
              <FieldDescription
                id="analytics-file-help"
                className="break-words"
              >
                Dùng báo cáo Shopee bạn có quyền truy cập. Chuẩn hóa tệp UTF-8
                tối đa 2 MB với các cột <code>{SHOPEE_CSV_HEADER}</code>. Dùng
                ngày YYYY-MM-DD theo {REPORT_TIME_ZONE}, số nguyên VND và một
                dòng mỗi ngày và mã phụ. Bỏ các dòng tổng hợp. Tệp mới thay thế
                tệp đang xem. Dữ liệu nhập được giữ đến khi rời trang.
              </FieldDescription>
              {importError && (
                <FieldError id="analytics-import-error">
                  {importError} {report && "Báo cáo trước vẫn được giữ."}
                </FieldError>
              )}
              {importing && <p role="status">Đang đọc tệp CSV…</p>}
            </Field>
          </FieldGroup>

          {report && (
            <div className="flex flex-col gap-3">
              <p
                className="text-sm break-words text-muted-foreground"
                role="status"
              >
                Tệp {report.filename} · Nhập lúc{" "}
                {importTime.format(new Date(report.importedAt))} (
                {REPORT_TIME_ZONE}). Dữ liệu nguồn từ {report.rows[0].date} đến{" "}
                {report.rows[report.rows.length - 1].date}. {shopeeRows.length}{" "}
                dòng trong khoảng đã chọn.
              </p>
              {shopeeRows.length === 0 ? (
                <p>Không có dòng Shopee trong khoảng ngày này.</p>
              ) : (
                <>
                  <Table>
                    <TableCaption className="sr-only">
                      Số liệu Shopee theo ngày và mã phụ
                    </TableCaption>
                    <TableHeader>
                      <TableRow>
                        <TableHead scope="col">Ngày báo cáo</TableHead>
                        <TableHead scope="col">Mã phụ</TableHead>
                        {Object.values(SHOPEE_METRIC_LABELS).map((label) => (
                          <TableHead
                            key={label}
                            scope="col"
                            className="text-right"
                          >
                            {label}
                          </TableHead>
                        ))}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {shopeeRows.slice(startRow, endRow).map((row) => (
                        <TableRow key={`${row.date}/${row.subId}`}>
                          <TableCell>{row.date}</TableCell>
                          <TableCell>
                            {row.subId || "Không có mã phụ"}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {numbers.format(row.clicks)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {numbers.format(row.orders)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {numbers.format(row.commission)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  {shopeeRows.length > ROWS_PER_PAGE && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={startRow === 0}
                        onClick={() => setRowPage(rowPage - 1)}
                      >
                        Trang trước
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={endRow === shopeeRows.length}
                        onClick={() => setRowPage(rowPage + 1)}
                      >
                        Trang sau
                      </Button>
                      <p
                        className="text-sm text-muted-foreground"
                        role="status"
                      >
                        Dòng {startRow + 1}–{endRow} / {shopeeRows.length}
                      </p>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
