import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  CircleHelp,
  Clock3,
  FileCheck2,
  FileClock,
  HeartPulse,
  LoaderCircle,
  PauseCircle,
  Radio,
  RefreshCw,
  Send,
  Settings2,
  ShoppingBag,
  Sparkles,
  UsersRound,
} from "lucide-react";
import {
  JobStatus,
  type ActivityEvent,
  type AppStatusDto,
  type ChannelAccount,
  type Deal,
  type RouteRule,
} from "@bonbon/contracts";
import { Link } from "react-router";

import { HealthCard } from "@/components/dashboard/health-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  connectionApi,
  type ConnectionSnapshot,
} from "@/pages/connections/connection-api";
import { tauriClient, TauriClientError } from "@/lib/tauri-client";

const ACTIVITY_LIMIT = 10;
const DEAL_SAMPLE_LIMIT = 200;

type DashboardData = {
  appStatus: AppStatusDto;
  accounts: ChannelAccount[];
  connectionStates: Record<string, ConnectionSnapshot | null>;
  routes: RouteRule[];
  activity: ActivityEvent[];
  activityTotal: number;
  enabledAffiliateProfileCount: number;
  detectedDealCount: number;
  parsedDealCount: number;
  dealSampleSize: number;
  dealTotal: number;
  sentJobCount: number;
  sendingJobCount: number;
  failedJobCount: number;
};

type LoadState =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "error"; message: string }
  | { kind: "ready"; data: DashboardData; updatedAt: string };

type Health = {
  label: string;
  variant: "default" | "secondary" | "destructive" | "outline";
};

function isDesktopWebView() {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function errorMessage(error: unknown) {
  return error instanceof TauriClientError
    ? error.appError.message
    : "Không thể đọc dữ liệu cục bộ. Hãy thử tải lại.";
}

function formatTimestamp(value?: string, fallback = "Chưa ghi nhận") {
  if (!value) return fallback;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return fallback;
  return new Intl.DateTimeFormat("vi-VN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Ho_Chi_Minh",
  }).format(date);
}

function formatEventTime(value: string) {
  return formatTimestamp(value, "Không rõ thời gian");
}

function jobTotal(status: JobStatus) {
  return tauriClient.listJobs({ status, limit: 1, offset: 0 });
}

async function loadDashboardData(): Promise<DashboardData> {
  const [
    appStatus,
    accounts,
    routes,
    activity,
    profiles,
    dealSample,
    sentJobs,
    sendingJobs,
    failedJobs,
    unknownJobs,
  ] = await Promise.all([
    tauriClient.getAppStatus(),
    tauriClient.listAccounts(),
    tauriClient.listRoutes(),
    tauriClient.listActivity({ limit: ACTIVITY_LIMIT, offset: 0 }),
    tauriClient.listAffiliateProfiles({
      limit: 1,
      offset: 0,
      marketplace: "SHOPEE",
      enabled: true,
    }),
    tauriClient.listDeals({ limit: DEAL_SAMPLE_LIMIT, offset: 0 }),
    jobTotal(JobStatus.SENT),
    jobTotal(JobStatus.SENDING),
    jobTotal(JobStatus.FAILED),
    jobTotal(JobStatus.UNKNOWN),
  ]);

  const states = await Promise.allSettled(
    accounts.map((account) =>
      connectionApi.getState({
        account_id: account.id,
        channel: account.channel,
      }),
    ),
  );
  const connectionStates: Record<string, ConnectionSnapshot | null> = {};
  accounts.forEach((account, index) => {
    const result = states[index];
    connectionStates[account.id] =
      result?.status === "fulfilled" ? result.value : null;
  });

  return {
    appStatus,
    accounts,
    connectionStates,
    routes,
    activity: activity.items,
    activityTotal: activity.total,
    enabledAffiliateProfileCount: profiles.total,
    detectedDealCount: dealSample.items.filter(
      (deal: Deal) => deal.status === JobStatus.DETECTED,
    ).length,
    parsedDealCount: dealSample.items.filter(
      (deal: Deal) => deal.status === JobStatus.PARSED,
    ).length,
    dealSampleSize: dealSample.items.length,
    dealTotal: dealSample.total,
    sentJobCount: sentJobs.total,
    sendingJobCount: sendingJobs.total,
    failedJobCount: failedJobs.total + unknownJobs.total,
  };
}

function stateHealth(
  configured: boolean,
  count: number,
  total: number,
  hasUnknown: boolean,
): Health {
  if (!configured) return { label: "Chưa cấu hình", variant: "secondary" };
  if (hasUnknown) return { label: "Chưa xác minh", variant: "outline" };
  if (count === 0) return { label: "Cần chú ý", variant: "destructive" };
  if (count < total) return { label: "Một phần hoạt động", variant: "outline" };
  return { label: "Đang hoạt động", variant: "default" };
}

function activityLabel(event: ActivityEvent) {
  return event.message || `${event.component} · ${event.event_type}`;
}

function LocalMetric({
  label,
  value,
  detail,
  href,
  icon,
}: {
  label: string;
  value: number;
  detail: string;
  href: string;
  icon: React.ReactNode;
}) {
  return (
    <Link
      to={href}
      className="group block h-full rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
    >
      <Card className="h-full transition-shadow hover:ring-primary/40">
        <CardHeader className="flex-row items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
            {icon}
          </span>
          <div className="min-w-0">
            <CardTitle>{label}</CardTitle>
            <CardDescription className="mt-1">Hoạt động cục bộ</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="space-y-2">
          <p className="text-2xl font-semibold tracking-tight tabular-nums">
            {value.toLocaleString("vi-VN")}
          </p>
          <p className="min-h-10 text-sm leading-5 text-muted-foreground">
            {detail}
          </p>
          <span className="inline-flex items-center gap-1 text-sm font-medium text-primary">
            Xem chi tiết <ArrowRight className="size-4" aria-hidden="true" />
          </span>
        </CardContent>
      </Card>
    </Link>
  );
}

function LoadingDashboard() {
  return (
    <div
      className="space-y-6"
      role="status"
      aria-live="polite"
      aria-label="Đang tải tổng quan"
      aria-busy="true"
    >
      <span className="sr-only">Đang đọc dữ liệu từ kho cục bộ.</span>
      <div
        className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
        data-testid="dashboard-health-grid"
      >
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} className="h-36 rounded-xl" />
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(18rem,0.8fr)]">
        <Skeleton className="h-72 rounded-xl" />
        <Skeleton className="h-72 rounded-xl" />
      </div>
    </div>
  );
}

export function DashboardPage() {
  const [desktop] = useState(isDesktopWebView);
  const [loadState, setLoadState] = useState<LoadState>(
    desktop ? { kind: "loading" } : { kind: "unavailable" },
  );
  const [refreshing, setRefreshing] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [selectedRouteId, setSelectedRouteId] = useState("");
  const [sampleText, setSampleText] = useState("");
  const [dryRunLoading, setDryRunLoading] = useState(false);
  const [dryRunError, setDryRunError] = useState("");
  const [dryRunResult, setDryRunResult] = useState<Awaited<
    ReturnType<typeof tauriClient.dryRunRoute>
  > | null>(null);
  const loadGeneration = useRef(0);
  const dryRunGeneration = useRef(0);
  const selectedRouteIdRef = useRef("");

  function invalidateDryRun() {
    dryRunGeneration.current += 1;
    setDryRunLoading(false);
    setDryRunError("");
    setDryRunResult(null);
  }

  const refresh = useCallback(async () => {
    if (!desktop) {
      setLoadState({ kind: "unavailable" });
      return;
    }
    const generation = ++loadGeneration.current;
    setRefreshing(true);
    setAnnouncement("Đang làm mới dữ liệu cục bộ.");
    try {
      const data = await loadDashboardData();
      if (generation !== loadGeneration.current) return;
      setLoadState({
        kind: "ready",
        data,
        updatedAt: new Date().toISOString(),
      });
      const nextRouteId = data.routes.some(
        (route) => route.id === selectedRouteIdRef.current,
      )
        ? selectedRouteIdRef.current
        : (data.routes[0]?.id ?? "");
      if (nextRouteId !== selectedRouteIdRef.current) {
        invalidateDryRun();
        selectedRouteIdRef.current = nextRouteId;
      }
      setSelectedRouteId(nextRouteId);
      setAnnouncement("Đã cập nhật tổng quan từ kho dữ liệu cục bộ.");
    } catch (error) {
      if (generation !== loadGeneration.current) return;
      setLoadState({ kind: "error", message: errorMessage(error) });
      setAnnouncement("Không thể cập nhật dữ liệu cục bộ.");
    } finally {
      if (generation === loadGeneration.current) setRefreshing(false);
    }
  }, [desktop]);

  useEffect(() => {
    const refreshTimer = window.setTimeout(() => void refresh(), 0);
    return () => {
      window.clearTimeout(refreshTimer);
      loadGeneration.current += 1;
      dryRunGeneration.current += 1;
    };
  }, [refresh]);

  const data = loadState.kind === "ready" ? loadState.data : null;
  const selectedRoute = data?.routes.find(
    (route) => route.id === selectedRouteId,
  );
  const heartbeat = useMemo(() => {
    if (!data) return undefined;
    return data.accounts
      .map((account) => account.last_heartbeat)
      .filter(
        (value): value is NonNullable<ChannelAccount["last_heartbeat"]> =>
          value !== undefined && Number.isFinite(Date.parse(value)),
      )
      .sort((left, right) => Date.parse(right) - Date.parse(left))[0];
  }, [data]);

  const connectedCount = data
    ? Object.values(data.connectionStates).filter((state) => state?.connected)
        .length
    : 0;
  const listeningCount = data
    ? Object.values(data.connectionStates).filter((state) => state?.listening)
        .length
    : 0;
  const unknownConnectionCount = data
    ? Object.values(data.connectionStates).filter((state) => state === null)
        .length
    : 0;
  const activeRoutes =
    data?.routes.filter((route) => route.enabled).length ?? 0;
  const convertingCount = data
    ? data.detectedDealCount + data.parsedDealCount
    : 0;
  const sendingHealth: Health = !data
    ? { label: "Chưa xác minh", variant: "outline" }
    : data.appStatus.is_paused
      ? { label: "Tạm dừng", variant: "secondary" }
      : data.sendingJobCount > 0
        ? { label: "Đang gửi", variant: "default" }
        : data.appStatus.queued_jobs_count > 0
          ? { label: "Đang chờ", variant: "outline" }
          : { label: "Nhàn rỗi", variant: "secondary" };

  async function runQuickTest() {
    if (!selectedRoute || !sampleText.trim()) {
      setDryRunError("Chọn quy tắc và nhập nội dung mẫu trước khi chạy thử.");
      setDryRunResult(null);
      return;
    }
    const generation = ++dryRunGeneration.current;
    setDryRunLoading(true);
    setDryRunError("");
    setDryRunResult(null);
    try {
      const result = await tauriClient.dryRunRoute({
        route_id: selectedRoute.id,
        sample_text: sampleText,
      });
      if (generation === dryRunGeneration.current) setDryRunResult(result);
    } catch (error) {
      if (generation === dryRunGeneration.current)
        setDryRunError(errorMessage(error));
    } finally {
      if (generation === dryRunGeneration.current) setDryRunLoading(false);
    }
  }

  function changeDryRunInput(update: () => void) {
    invalidateDryRun();
    update();
  }

  return (
    <div className="space-y-6" data-testid="dashboard-page">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2">
          <h1 className="font-heading text-2xl font-semibold tracking-tight">
            Tổng quan
          </h1>
          <p className="max-w-3xl text-sm leading-6 text-muted-foreground">
            Sức khỏe hệ thống và số liệu từ kho ứng dụng trên thiết bị này.
          </p>
        </div>
        {loadState.kind === "ready" ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-xs text-muted-foreground">
              Cập nhật lúc {formatTimestamp(loadState.updatedAt)}
            </p>
            <Button
              type="button"
              variant="outline"
              onClick={() => void refresh()}
              disabled={refreshing}
              aria-label="Làm mới tổng quan"
            >
              <RefreshCw
                className={refreshing ? "animate-spin" : ""}
                aria-hidden="true"
              />
              Làm mới
            </Button>
          </div>
        ) : null}
      </header>

      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>

      {loadState.kind === "unavailable" ? (
        <Alert>
          <CircleHelp aria-hidden="true" />
          <AlertTitle>Cần ứng dụng desktop</AlertTitle>
          <AlertDescription>
            Tổng quan chỉ đọc kho dữ liệu cục bộ trong ứng dụng Bòn Bon.
          </AlertDescription>
        </Alert>
      ) : null}

      {loadState.kind === "loading" ? <LoadingDashboard /> : null}

      {loadState.kind === "error" ? (
        <Alert variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>Không thể tải tổng quan</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{loadState.message}</span>
            <Button
              type="button"
              variant="outline"
              onClick={() => void refresh()}
              disabled={refreshing}
            >
              <RefreshCw aria-hidden="true" /> Thử lại
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {data ? (
        <>
          {data.appStatus.is_paused ? (
            <Alert>
              <PauseCircle aria-hidden="true" />
              <AlertTitle>Ứng dụng đang tạm dừng</AlertTitle>
              <AlertDescription>
                Listener và bộ gửi đang bị dừng theo trạng thái cục bộ. Hàng đợi
                vẫn được giữ lại để bạn xem xét.
              </AlertDescription>
            </Alert>
          ) : null}

          {data.accounts.length === 0 && data.routes.length === 0 ? (
            <Alert>
              <Sparkles aria-hidden="true" />
              <AlertTitle>Bắt đầu thiết lập không gian của bạn</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                <span>
                  Chưa có tài khoản hoặc quy tắc cục bộ được cấu hình.
                </span>
                <Link
                  to="/connections"
                  className={buttonVariants({ variant: "outline" })}
                >
                  Thiết lập kết nối <ArrowRight aria-hidden="true" />
                </Link>
              </AlertDescription>
            </Alert>
          ) : null}

          <section aria-labelledby="system-health-title" className="space-y-3">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2
                  id="system-health-title"
                  className="font-heading text-lg font-semibold"
                >
                  Trạng thái hệ thống
                </h2>
                <p className="text-sm text-muted-foreground">
                  Trạng thái runtime và cấu hình được đọc từ ứng dụng cục bộ.
                </p>
              </div>
              <p className="text-xs text-muted-foreground">
                Nhịp kết nối gần nhất: {formatTimestamp(heartbeat)}
              </p>
            </div>

            <div
              className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
              data-testid="dashboard-health-grid"
            >
              <HealthCard
                title="Kết nối"
                value={`${connectedCount}/${data.accounts.length}`}
                detail={`${data.accounts.length} tài khoản đã cấu hình · ${activeRoutes} quy tắc đang bật.`}
                stateLabel={
                  stateHealth(
                    data.accounts.length > 0,
                    connectedCount,
                    data.accounts.length,
                    unknownConnectionCount > 0,
                  ).label
                }
                stateVariant={
                  stateHealth(
                    data.accounts.length > 0,
                    connectedCount,
                    data.accounts.length,
                    unknownConnectionCount > 0,
                  ).variant
                }
                href="/connections"
                icon={<UsersRound className="size-5" aria-hidden="true" />}
              />
              <HealthCard
                title="Bộ lắng nghe"
                value={`${listeningCount}/${data.accounts.length}`}
                detail={
                  data.appStatus.is_paused
                    ? "Đang tạm dừng theo công tắc toàn ứng dụng."
                    : "Đang nghe theo runtime cục bộ; nhịp gần nhất hiển thị bên trên."
                }
                stateLabel={
                  data.appStatus.is_paused
                    ? "Tạm dừng"
                    : stateHealth(
                        data.accounts.length > 0,
                        listeningCount,
                        data.accounts.length,
                        unknownConnectionCount > 0,
                      ).label
                }
                stateVariant={
                  data.appStatus.is_paused
                    ? "secondary"
                    : stateHealth(
                        data.accounts.length > 0,
                        listeningCount,
                        data.accounts.length,
                        unknownConnectionCount > 0,
                      ).variant
                }
                href="/connections"
                icon={<Radio className="size-5" aria-hidden="true" />}
              />
              <HealthCard
                title="Bộ xử lý"
                value={convertingCount.toLocaleString("vi-VN")}
                detail={`${data.detectedDealCount} phát hiện · ${data.parsedDealCount} đã phân tích trong ${data.dealSampleSize}/${data.dealTotal} bản ghi mới nhất.`}
                stateLabel={convertingCount > 0 ? "Có bản ghi" : "Nhàn rỗi"}
                stateVariant={convertingCount > 0 ? "default" : "secondary"}
                href="/routes"
                icon={<Settings2 className="size-5" aria-hidden="true" />}
              />
              <HealthCard
                title="Hàng đợi"
                value={data.appStatus.queued_jobs_count.toLocaleString("vi-VN")}
                detail={`${data.appStatus.unreviewed_deals_count.toLocaleString("vi-VN")} bản nháp cần duyệt · bộ đếm từ kho cục bộ.`}
                stateLabel={
                  data.appStatus.is_paused
                    ? "Tạm dừng"
                    : data.appStatus.queued_jobs_count > 0
                      ? "Đang chờ"
                      : "Trống"
                }
                stateVariant={
                  data.appStatus.is_paused
                    ? "secondary"
                    : data.appStatus.queued_jobs_count > 0
                      ? "outline"
                      : "secondary"
                }
                href="/queue"
                icon={<FileClock className="size-5" aria-hidden="true" />}
              />
              <HealthCard
                title="Bộ gửi"
                value={data.sendingJobCount.toLocaleString("vi-VN")}
                detail={
                  data.appStatus.is_paused
                    ? "Gửi đang tạm dừng; không có lệnh gửi nào được thực hiện từ trang này."
                    : "Công việc đang gửi theo trạng thái lưu cục bộ; trang này không gửi nội dung."
                }
                stateLabel={sendingHealth.label}
                stateVariant={sendingHealth.variant}
                href="/queue"
                icon={<Send className="size-5" aria-hidden="true" />}
              />
              <HealthCard
                title="Hồ sơ Affiliate"
                value={data.enabledAffiliateProfileCount.toLocaleString(
                  "vi-VN",
                )}
                detail="Hồ sơ Shopee đã bật trong cấu hình cục bộ; không phải chỉ số hiệu suất Shopee."
                stateLabel={
                  data.enabledAffiliateProfileCount > 0
                    ? "Đã cấu hình"
                    : "Chưa cấu hình"
                }
                stateVariant={
                  data.enabledAffiliateProfileCount > 0
                    ? "default"
                    : "secondary"
                }
                href="/converter"
                icon={<ShoppingBag className="size-5" aria-hidden="true" />}
              />
            </div>
          </section>

          <section aria-labelledby="local-activity-title" className="space-y-3">
            <div>
              <h2
                id="local-activity-title"
                className="font-heading text-lg font-semibold"
              >
                Hoạt động cục bộ
              </h2>
              <p className="text-sm text-muted-foreground">
                Số liệu lấy từ kho ứng dụng; không đại diện cho click, đơn hàng
                hoặc hoa hồng Shopee.
              </p>
            </div>
            <div
              className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
              data-testid="dashboard-local-metrics"
            >
              <LocalMetric
                label="URL đã phân tích"
                value={data.parsedDealCount}
                detail={`Bản ghi có trạng thái đã phân tích trong ${data.dealSampleSize}/${data.dealTotal} bản ghi mới nhất.`}
                href="/converter"
                icon={<FileCheck2 className="size-5" aria-hidden="true" />}
              />
              <LocalMetric
                label="Bản nháp cần duyệt"
                value={data.appStatus.unreviewed_deals_count}
                detail="Bản nháp đang chờ thao tác duyệt thủ công."
                href="/queue"
                icon={<Clock3 className="size-5" aria-hidden="true" />}
              />
              <LocalMetric
                label="Tin đã gửi"
                value={data.sentJobCount}
                detail="Tổng công việc SENT trong cơ sở dữ liệu cục bộ."
                href="/history"
                icon={<CheckCircle2 className="size-5" aria-hidden="true" />}
              />
              <LocalMetric
                label="Lỗi hoặc kết quả chưa rõ"
                value={data.failedJobCount}
                detail="Tổng trạng thái lỗi/không rõ trong các công việc cục bộ."
                href="/history"
                icon={<AlertCircle className="size-5" aria-hidden="true" />}
              />
              <LocalMetric
                label="Công việc đang xử lý"
                value={data.sendingJobCount}
                detail="Trạng thái SENDING hiện lưu trong kho; không phải xác nhận từ nền tảng đích."
                href="/queue"
                icon={<LoaderCircle className="size-5" aria-hidden="true" />}
              />
              <Link
                to="/converter"
                className="group block h-full rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                <Card className="h-full transition-shadow hover:ring-primary/40">
                  <CardHeader className="flex-row items-start gap-3">
                    <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
                      <ShoppingBag className="size-5" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <CardTitle>Chỉ số Shopee</CardTitle>
                      <CardDescription className="mt-1">
                        Không có dữ liệu
                      </CardDescription>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    <p className="text-lg font-semibold">
                      Chưa liên kết API Shopee
                    </p>
                    <p className="min-h-10 text-sm leading-5 text-muted-foreground">
                      Click, đơn hàng và hoa hồng không được đọc hay ước tính.
                    </p>
                    <span className="inline-flex items-center gap-1 text-sm font-medium text-primary">
                      Mở công cụ chuyển đổi{" "}
                      <ArrowRight className="size-4" aria-hidden="true" />
                    </span>
                  </CardContent>
                </Card>
              </Link>
            </div>
          </section>

          <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(18rem,0.8fr)]">
            <Card>
              <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <Activity
                      className="size-5 text-muted-foreground"
                      aria-hidden="true"
                    />
                    Hoạt động gần đây
                  </CardTitle>
                  <CardDescription>
                    {Math.min(data.activity.length, ACTIVITY_LIMIT)} trong tối
                    đa {ACTIVITY_LIMIT} sự kiện mới nhất · tổng kho:{" "}
                    {data.activityTotal.toLocaleString("vi-VN")}.
                  </CardDescription>
                </div>
                <Link
                  to="/history"
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  Xem lịch sử <ArrowRight aria-hidden="true" />
                </Link>
              </CardHeader>
              <CardContent>
                {data.activity.length === 0 ? (
                  <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
                    Chưa có sự kiện cục bộ được ghi nhận.
                  </p>
                ) : (
                  <ol className="divide-y divide-border">
                    {data.activity.slice(0, ACTIVITY_LIMIT).map((event) => (
                      <li
                        key={event.id}
                        className="grid gap-1 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start"
                      >
                        <div className="min-w-0">
                          <p className="break-words text-sm font-medium">
                            {activityLabel(event)}
                          </p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {event.component} · {event.event_type} ·{" "}
                            {event.severity}
                          </p>
                        </div>
                        <time
                          className="text-xs text-muted-foreground"
                          dateTime={event.created_at}
                        >
                          {formatEventTime(event.created_at)}
                        </time>
                      </li>
                    ))}
                  </ol>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Chạy thử quy tắc</CardTitle>
                <CardDescription>
                  Dry-run đánh giá nội dung mẫu bằng quy tắc cục bộ. Không tạo
                  công việc, không gửi tin.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {data.routes.length === 0 ? (
                  <div className="space-y-3 rounded-lg border border-dashed p-4">
                    <p className="text-sm text-muted-foreground">
                      Chưa có quy tắc để chạy thử.
                    </p>
                    <Link
                      to="/routes"
                      className={buttonVariants({ variant: "outline" })}
                    >
                      Mở quy tắc <ArrowRight aria-hidden="true" />
                    </Link>
                  </div>
                ) : (
                  <>
                    <div className="space-y-2">
                      <Label htmlFor="dashboard-route">Quy tắc</Label>
                      <select
                        id="dashboard-route"
                        className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        value={selectedRouteId}
                        onChange={(event) =>
                          changeDryRunInput(() => {
                            selectedRouteIdRef.current = event.target.value;
                            setSelectedRouteId(event.target.value);
                          })
                        }
                      >
                        {data.routes.map((route) => (
                          <option key={route.id} value={route.id}>
                            {route.name} ·{" "}
                            {route.enabled ? "đang bật" : "đang tắt"}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="dashboard-sample">Nội dung mẫu</Label>
                      <Textarea
                        id="dashboard-sample"
                        value={sampleText}
                        maxLength={4000}
                        rows={4}
                        placeholder="Dán nội dung mẫu do bạn sở hữu để kiểm tra quy tắc."
                        onChange={(event) =>
                          changeDryRunInput(() =>
                            setSampleText(event.target.value),
                          )
                        }
                      />
                      <p className="text-xs text-muted-foreground">
                        {sampleText.length}/4000 ký tự · Nội dung chỉ được gửi
                        tới bộ đánh giá cục bộ.
                      </p>
                    </div>
                    <Button
                      type="button"
                      onClick={() => void runQuickTest()}
                      disabled={dryRunLoading || !sampleText.trim()}
                    >
                      {dryRunLoading ? (
                        <LoaderCircle
                          className="animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <HeartPulse aria-hidden="true" />
                      )}
                      {dryRunLoading ? "Đang chạy thử" : "Chạy thử"}
                    </Button>
                  </>
                )}
                {dryRunError ? (
                  <Alert variant="destructive">
                    <AlertCircle aria-hidden="true" />
                    <AlertTitle>Không thể chạy thử</AlertTitle>
                    <AlertDescription>{dryRunError}</AlertDescription>
                  </Alert>
                ) : null}
                {dryRunResult ? (
                  <Alert>
                    {dryRunResult.matched ? (
                      <CheckCircle2 aria-hidden="true" />
                    ) : (
                      <CircleHelp aria-hidden="true" />
                    )}
                    <AlertTitle>
                      {dryRunResult.matched
                        ? "Quy tắc khớp"
                        : "Quy tắc không khớp"}
                    </AlertTitle>
                    <AlertDescription>
                      <p>
                        {dryRunResult.reason ?? "Đã đánh giá nội dung mẫu."}
                      </p>
                      <p className="mt-1">
                        {dryRunResult.parsed_urls.length} URL đã nhận diện ·{" "}
                        {dryRunResult.would_queue
                          ? "sẽ đủ điều kiện vào hàng đợi sau bước duyệt"
                          : "không tạo mục hàng đợi"}
                        .
                      </p>
                    </AlertDescription>
                  </Alert>
                ) : null}
              </CardContent>
            </Card>
          </div>
        </>
      ) : null}
    </div>
  );
}

export default DashboardPage;
