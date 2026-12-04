import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { Download, Info, RefreshCw } from "lucide-react";
import type {
  AffiliateProfile,
  ShopeeApiReportStatus,
  ShopeeReportSource,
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
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { tauriClient, TauriClientError } from "@/lib/tauri-client";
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
  formatShopeeCommission,
  isDateRange,
  isShopeeApiRange,
  loadLocalMetrics,
  LOCAL_METRIC_LABELS,
  MAX_CSV_BYTES,
  parseShopeeCsv,
  REPORT_TIME_ZONE,
  reportUtcRange,
  ReportImportError,
  selectShopeeRows,
  SHOPEE_CSV_HEADER,
  SHOPEE_METRIC_LABELS,
  summarizeShopee,
  type DateRange,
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

const apiSourceLabels = {
  CONVERSION: "Chuyển đổi",
  VALIDATED: "Đã xác thực",
} satisfies Record<ShopeeReportSource, string>;

function apiError(error: unknown) {
  if (error instanceof TauriClientError) return error.appError.message;
  return "Không thể hoàn tất thao tác báo cáo Shopee. Hãy kiểm tra dữ liệu và thử lại.";
}

function ShopeeApiReports({
  desktop,
  range,
}: {
  desktop: boolean;
  range: DateRange;
}) {
  const [profiles, setProfiles] = useState<AffiliateProfile[] | null>(null);
  const [profileError, setProfileError] = useState(false);
  const [profileRetry, setProfileRetry] = useState(0);
  const [profileId, setProfileId] = useState<string | null>(null);
  const [pagination, setPagination] = useState({ key: "", page: 0 });
  const [source, setSource] = useState<ShopeeReportSource>("CONVERSION");
  const [validationId, setValidationId] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [readVersion, setReadVersion] = useState(0);
  const [report, setReport] = useState<{
    key: string;
    status?: ShopeeApiReportStatus;
    error?: string;
  } | null>(null);

  useEffect(() => {
    if (!desktop) return;
    const controller = new AbortController();
    async function loadProfiles() {
      const available: AffiliateProfile[] = [];
      for (;;) {
        const result = await tauriClient.listAffiliateProfiles({
          marketplace: "SHOPEE",
          offset: available.length,
          limit: 200,
        });
        if (controller.signal.aborted) return;
        available.push(...result.items);
        if (!result.has_more) break;
        if (!result.items.length) throw new Error("Incomplete profile list");
      }
      setProfiles(available);
      setProfileId(
        (current) =>
          available.find(({ id }) => id === current)?.id ??
          available[0]?.id ??
          null,
      );
    }
    void loadProfiles().catch(() => {
      if (!controller.signal.aborted) setProfileError(true);
    });
    return () => controller.abort();
  }, [desktop, profileRetry]);

  const validRange = isShopeeApiRange(range);
  const filterKey = JSON.stringify([profileId, range.from, range.to]);
  const page = pagination.key === filterKey ? pagination.page : 0;
  const viewKey = JSON.stringify([filterKey, page, readVersion]);
  const current = report?.key === viewKey ? report : null;
  const grant = current?.status?.grant;
  const profile = profiles?.find(({ id }) => id === profileId);

  useEffect(() => {
    if (!desktop || !profileId) return;
    const controller = new AbortController();
    const today = defaultRange().to;
    const readRange = validRange ? range : { from: today, to: today };
    void tauriClient
      .shopeeReportStatus({
        profile_id: profileId,
        page,
        ...reportUtcRange(readRange),
      })
      .then(
        (status) => {
          if (!controller.signal.aborted) setReport({ key: viewKey, status });
        },
        (error: unknown) => {
          if (!controller.signal.aborted)
            setReport({ key: viewKey, error: apiError(error) });
        },
      );
    return () => controller.abort();
  }, [desktop, page, profileId, range, validRange, viewKey]);

  async function act(operation: () => Promise<string | null>) {
    if (busy) return;
    setBusy(true);
    setNote(null);
    setActionError(null);
    try {
      setNote(await operation());
    } catch (error) {
      setActionError(apiError(error));
    } finally {
      setReadVersion((version) => version + 1);
      setBusy(false);
    }
  }

  function saveGrant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!profileId || !consent || busy) return;
    const fields = new FormData(event.currentTarget);
    const appId = String(fields.get("app_id") ?? "");
    const appSecret = String(fields.get("app_secret") ?? "");
    event.currentTarget.reset();
    setConsent(false);
    void act(async () => {
      await tauriClient.grantShopeeReport({
        profile_id: profileId,
        app_id: appId,
        app_secret: appSecret,
        consent: true,
      });
      return "Đã cấp quyền đọc báo cáo Shopee.";
    });
  }

  function revokeGrant() {
    if (!profileId) return;
    void act(async () => {
      await tauriClient.revokeShopeeReport({ profile_id: profileId });
      return "Đã thu hồi quyền đọc báo cáo Shopee.";
    });
  }

  function syncReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!profileId || grant !== "ACTIVE" || !validRange) return;
    void act(async () => {
      const request = { profile_id: profileId, ...reportUtcRange(range) };
      const result = await tauriClient.syncShopeeReport(
        source === "VALIDATED"
          ? { ...request, source, validation_id: validationId }
          : { ...request, source },
      );
      if (!result) return null;
      setPagination({ key: filterKey, page: 0 });
      return `Đã đọc ${numbers.format(result.received)} chuyển đổi và cập nhật ${numbers.format(result.changed)} bản ghi.`;
    });
  }

  return (
    <Card size="sm" role="region" aria-labelledby="shopee-api-title">
      <CardHeader>
        <CardTitle id="shopee-api-title">Báo cáo qua API Shopee</CardTitle>
        <CardDescription>
          Đọc báo cáo từ Shopee theo hồ sơ được cấp quyền. Đồng bộ thủ công với
          khoảng tối đa 90 ngày.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!desktop && (
          <p className="text-sm text-muted-foreground">
            Mở ứng dụng desktop để dùng báo cáo qua API.
          </p>
        )}
        {desktop && profileError && (
          <Alert variant="destructive" role="alert">
            <AlertDescription>Không tải được hồ sơ Shopee.</AlertDescription>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setProfileError(false);
                setProfileRetry((attempt) => attempt + 1);
              }}
            >
              Tải lại hồ sơ
            </Button>
          </Alert>
        )}
        {desktop && !profileError && profiles === null && (
          <p role="status">Đang tải hồ sơ Shopee…</p>
        )}
        {profiles?.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Thêm hồ sơ Shopee trong Cài đặt để cấp quyền đọc báo cáo.
          </p>
        )}
        {profile && profiles && (
          <>
            <Field>
              <FieldLabel htmlFor="shopee-api-profile">Hồ sơ Shopee</FieldLabel>
              <Select
                value={profileId}
                items={profiles.map(({ id, name }) => ({
                  value: id,
                  label: name,
                }))}
                disabled={busy}
                onValueChange={(value) => {
                  setProfileId(value);
                  setConsent(false);
                  setValidationId("");
                  setActionError(null);
                  setNote(null);
                }}
              >
                <SelectTrigger id="shopee-api-profile">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {profiles.map(({ id, name }) => (
                    <SelectItem key={id} value={id}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            {!validRange && (
              <p className="text-sm text-muted-foreground">
                Chọn khoảng tối đa 90 ngày để xem báo cáo qua API.
              </p>
            )}
            {!current && <p role="status">Đang tải trạng thái báo cáo…</p>}
            {current?.error && (
              <div className="flex flex-wrap items-center gap-2">
                <p role="alert">{current.error}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setReadVersion((version) => version + 1)}
                >
                  Tải lại báo cáo API
                </Button>
              </div>
            )}
            {grant === "OFF" && profile.enabled && (
              <form
                key={profile.id}
                onSubmit={saveGrant}
                autoComplete="off"
                className="flex flex-col items-start gap-3"
              >
                <FieldGroup className="grid gap-3 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="shopee-api-app-id">
                      Shopee App ID
                    </FieldLabel>
                    <Input
                      id="shopee-api-app-id"
                      name="app_id"
                      inputMode="numeric"
                      pattern="[0-9]{1,32}"
                      required
                      autoComplete="off"
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="shopee-api-secret">
                      Shopee App Secret
                    </FieldLabel>
                    <Input
                      id="shopee-api-secret"
                      name="app_secret"
                      type="password"
                      maxLength={512}
                      required
                      autoComplete="new-password"
                    />
                  </Field>
                </FieldGroup>
                <Field orientation="horizontal">
                  <Checkbox
                    id="shopee-api-consent"
                    checked={consent}
                    onCheckedChange={setConsent}
                  />
                  <FieldLabel htmlFor="shopee-api-consent">
                    Tôi cho phép ứng dụng đọc báo cáo Shopee cho hồ sơ này.
                  </FieldLabel>
                </Field>
                <Button type="submit" disabled={!consent || busy}>
                  Cấp quyền đọc báo cáo
                </Button>
              </form>
            )}
            {grant === "OFF" && !profile.enabled && (
              <p>
                Hồ sơ đang tắt. Bật hồ sơ trong Cài đặt trước khi cấp quyền.
              </p>
            )}
            {(grant === "ACTIVE" || grant === "REVOCATION_REQUIRED") && (
              <div className="flex flex-wrap items-center gap-3">
                <Badge variant="secondary">
                  {grant === "ACTIVE" ? "Đã cấp quyền" : "Cần thu hồi quyền"}
                </Badge>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={revokeGrant}
                >
                  Thu hồi quyền Shopee
                </Button>
              </div>
            )}
            {grant === "ACTIVE" && validRange && (
              <form
                onSubmit={syncReport}
                className="flex flex-wrap items-end gap-3"
              >
                <Field className="w-auto">
                  <FieldLabel htmlFor="shopee-api-source">
                    Loại báo cáo
                  </FieldLabel>
                  <Select
                    value={source}
                    disabled={busy}
                    onValueChange={(value) => {
                      if (value === "CONVERSION" || value === "VALIDATED")
                        setSource(value);
                    }}
                  >
                    <SelectTrigger id="shopee-api-source">
                      <SelectValue>{apiSourceLabels[source]}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="CONVERSION">
                        {apiSourceLabels.CONVERSION}
                      </SelectItem>
                      <SelectItem value="VALIDATED">
                        {apiSourceLabels.VALIDATED}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
                {source === "VALIDATED" && (
                  <Field className="w-auto">
                    <FieldLabel htmlFor="shopee-validation-id">
                      Mã báo cáo xác thực
                    </FieldLabel>
                    <Input
                      id="shopee-validation-id"
                      value={validationId}
                      onChange={(event) => setValidationId(event.target.value)}
                      inputMode="numeric"
                      pattern="[0-9]{1,19}"
                      required
                      disabled={busy}
                    />
                  </Field>
                )}
                <Button type="submit" disabled={busy}>
                  Đồng bộ báo cáo Shopee
                </Button>
              </form>
            )}
            {busy && <p role="status">Đang xử lý yêu cầu Shopee…</p>}
            {note && <p role="status">{note}</p>}
            {actionError && <p role="alert">{actionError}</p>}
            {validRange &&
              current?.status &&
              current.status.rows.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  Không có dòng API Shopee trong khoảng ngày này.
                </p>
              )}
            {validRange &&
              current?.status &&
              current.status.rows.length > 0 && (
                <div className="flex flex-col gap-2">
                  <div className="overflow-x-auto">
                    <Table>
                      <TableCaption className="sr-only">
                        Hoa hồng theo báo cáo API Shopee
                      </TableCaption>
                      <TableHeader>
                        <TableRow>
                          <TableHead scope="col">Nguồn Shopee</TableHead>
                          <TableHead scope="col">Chuyển đổi</TableHead>
                          <TableHead scope="col">Hoa hồng ròng</TableHead>
                          <TableHead scope="col">
                            Thời điểm và khoảng đồng bộ ({REPORT_TIME_ZONE})
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {current.status.rows.map((row) => (
                          <TableRow key={`${row.source}:${row.conversion_id}`}>
                            <TableCell>
                              {apiSourceLabels[row.source]}
                              {row.validation_id && (
                                <div>Mã xác thực {row.validation_id}</div>
                              )}
                              <div className="text-sm text-muted-foreground">
                                Affiliate ID của hồ sơ {row.affiliate_id}
                              </div>
                            </TableCell>
                            <TableCell>
                              {row.conversion_id}
                              <div>
                                {importTime.format(new Date(row.purchase_at))}
                              </div>
                            </TableCell>
                            <TableCell className="tabular-nums">
                              {formatShopeeCommission(row.net_commission)}
                            </TableCell>
                            <TableCell className="whitespace-normal">
                              <div>
                                Nhập lúc{" "}
                                {importTime.format(new Date(row.imported_at))}
                              </div>
                              <div>
                                Từ {importTime.format(new Date(row.range_from))}{" "}
                                đến trước{" "}
                                {importTime.format(new Date(row.range_to))}
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                  {(page > 0 || current.status.has_more) && (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={page === 0 || busy}
                        onClick={() =>
                          setPagination({ key: filterKey, page: page - 1 })
                        }
                      >
                        Trang API trước
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!current.status.has_more || busy}
                        onClick={() =>
                          setPagination({ key: filterKey, page: page + 1 })
                        }
                      >
                        Trang API sau
                      </Button>
                    </div>
                  )}
                </div>
              )}
          </>
        )}
      </CardContent>
    </Card>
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
      <ShopeeApiReports desktop={desktop} range={range} />
    </div>
  );
}
