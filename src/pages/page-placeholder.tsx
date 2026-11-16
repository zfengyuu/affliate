import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";

import type { AppError } from "@bonbon/contracts";
import type { DeclaredAppPage } from "@/app/navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { CloseToTraySetting } from "@/components/shell/close-to-tray-setting";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { loadRepositories } from "@/lib/repositories/provider";
import { parseRepositoryScenario } from "@/lib/repositories/scenario";
import type { PageData, RepositoryState } from "@/lib/repositories/types";

type PagePlaceholderProps = {
  page: DeclaredAppPage;
};

const sampleDataNotice =
  "Dữ liệu mô phỏng chỉ để xem bố cục; không phản ánh kết nối, tin nhắn hay giao dịch thực.";

function SummaryGrid({
  items,
}: {
  items: Array<{ label: string; value: string; detail?: string }>;
}) {
  return (
    <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {items.map((item) => (
        <div
          className="rounded-xl border border-border/70 bg-background p-4"
          key={item.label}
        >
          <dt className="text-sm text-muted-foreground">{item.label}</dt>
          <dd className="mt-2 text-base font-semibold">{item.value}</dd>
          {item.detail ? (
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              {item.detail}
            </p>
          ) : null}
        </div>
      ))}
    </dl>
  );
}

function SampleCard({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: React.ReactNode;
}) {
  return (
    <Card size="sm">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>{title}</CardTitle>
          <Badge variant="outline">Mẫu minh hoạ</Badge>
        </div>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      {children ? <CardContent>{children}</CardContent> : null}
    </Card>
  );
}

function PageDataSummary({ data }: { data: PageData }) {
  switch (data.kind) {
    case "onboarding":
      return (
        <SummaryGrid
          items={[
            {
              label: "Bước đã hoàn tất",
              value: `${data.completedSteps}/${data.totalSteps}`,
              detail: data.persisted ? "Đã lưu cục bộ" : "Chưa lưu cấu hình",
            },
            {
              label: "Trạng thái thiết lập",
              value: "Chưa bắt đầu",
              detail: "Không có dịch vụ hoặc tài khoản nào được kết nối.",
            },
          ]}
        />
      );
    case "dashboard":
      return (
        <SummaryGrid
          items={[
            {
              label: "Hoạt động cục bộ",
              value: "0",
              detail: "Chưa ghi nhận hoạt động thực.",
            },
            {
              label: "Tài khoản đang hoạt động",
              value: String(data.appStatus.active_accounts_count),
              detail: "Không có kết nối thực trong dữ liệu mẫu.",
            },
            {
              label: "Hàng đợi / cần duyệt",
              value: `${data.appStatus.queued_jobs_count} / ${data.appStatus.unreviewed_deals_count}`,
              detail: "Bộ đếm cục bộ khởi tạo ở 0.",
            },
            {
              label: "Lượt nhấp",
              value: data.clickMetricsAvailable
                ? "Đã xác minh"
                : "Không có dữ liệu",
            },
            {
              label: "Đơn hàng",
              value: data.orderMetricsAvailable
                ? "Đã xác minh"
                : "Không có dữ liệu",
            },
            {
              label: "Hoa hồng",
              value: data.commissionMetricsAvailable
                ? "Đã xác minh"
                : "Không có dữ liệu",
            },
          ]}
        />
      );
    case "connections":
      return (
        <div className="space-y-3">
          {data.accounts.map((account) => (
            <SampleCard
              description="Tài khoản kiểm thử mẫu; chưa tạo phiên kết nối."
              key={account.id}
              title={account.display_name}
            >
              <SummaryGrid
                items={[
                  { label: "Loại", value: account.channel },
                  { label: "Trạng thái", value: "Ngắt kết nối (mẫu)" },
                  {
                    label: "Tài khoản kiểm thử",
                    value: account.is_test_account ? "Có" : "Không",
                  },
                ]}
              />
            </SampleCard>
          ))}
        </div>
      );
    case "groups":
      return (
        <div className="space-y-3">
          {data.permissions.map((permission) => (
            <SampleCard
              description="Nhóm minh hoạ; quyền chưa được xác thực hoặc cấp."
              key={permission.id}
              title={permission.group_name}
            >
              <SummaryGrid
                items={[
                  { label: "Vai trò", value: permission.role },
                  {
                    label: "Được bật",
                    value: permission.enabled ? "Có" : "Không",
                  },
                  { label: "Kênh", value: permission.channel },
                ]}
              />
            </SampleCard>
          ))}
        </div>
      );
    case "converter":
      return (
        <div className="space-y-3">
          {data.deals.map((deal) => (
            <SampleCard
              description="Đường dẫn dùng miền example.invalid; không phải sản phẩm hoặc liên kết thật."
              key={deal.id}
              title={deal.title ?? "Bản ghi chuyển đổi mẫu"}
            >
              <SummaryGrid
                items={[
                  { label: "Trạng thái", value: "Mẫu · chưa xử lý" },
                  { label: "Ghi nhận attribution", value: "Chưa xác minh" },
                  { label: "Liên kết tiếp thị", value: "Chưa tạo" },
                ]}
              />
            </SampleCard>
          ))}
        </div>
      );
    case "routes":
      return (
        <div className="space-y-3">
          {data.routes.map((route) => (
            <SampleCard
              description="Quy tắc mô phỏng đang tắt; không có nội dung được chuyển tiếp."
              key={route.id}
              title={route.name}
            >
              <SummaryGrid
                items={[
                  { label: "Chế độ", value: route.mode },
                  { label: "Đang bật", value: route.enabled ? "Có" : "Không" },
                  {
                    label: "Cần duyệt",
                    value: route.requires_approval ? "Có" : "Không",
                  },
                ]}
              />
            </SampleCard>
          ))}
        </div>
      );
    case "queue":
      return (
        <div className="space-y-3">
          {data.jobs.map((job) => (
            <SampleCard
              description="Nội dung mẫu đang chờ duyệt; chưa có lệnh gửi nào được chạy."
              key={job.id}
              title="Bản nháp hàng đợi mẫu"
            >
              <p className="mb-4 rounded-lg bg-muted/50 p-3 text-sm leading-6">
                {job.payload_text}
              </p>
              <SummaryGrid
                items={[
                  { label: "Trạng thái", value: "Cần duyệt (mẫu)" },
                  { label: "Số lần thử", value: String(job.attempts) },
                  { label: "Kết quả gửi", value: "Chưa có" },
                ]}
              />
            </SampleCard>
          ))}
        </div>
      );
    case "history":
      return (
        <div className="space-y-3">
          {data.events.map((event) => (
            <SampleCard
              description="Bản ghi minh hoạ; không phản ánh hoạt động thực tế."
              key={event.id}
              title="Sự kiện mẫu"
            >
              <SummaryGrid
                items={[
                  { label: "Loại sự kiện", value: event.event_type },
                  { label: "Mức độ", value: event.severity },
                  { label: "Chi tiết", value: event.message },
                ]}
              />
            </SampleCard>
          ))}
        </div>
      );
    case "settings":
      return (
        <div className="space-y-4">
          <SummaryGrid
            items={[
              { label: "Giao diện", value: "Theo hệ thống" },
              { label: "Chế độ vận hành", value: data.operatingMode },
              {
                label: "Tạm dừng an toàn",
                value: data.paused ? "Bật" : "Tắt",
              },
              {
                label: "Lưu trữ",
                value: data.persisted ? "Đã lưu" : "Chưa lưu",
              },
            ]}
          />
          <CloseToTraySetting />
          <p className="text-sm text-muted-foreground">
            Sidecar và sender chưa được triển khai; thao tác tạm dừng chưa có
            tiến trình gửi nào để điều khiển.
          </p>
        </div>
      );
    case "message-converter":
      return (
        <div className="grid gap-3 md:grid-cols-2">
          <div className="rounded-xl border border-border/70 bg-background p-4">
            <h2 className="text-sm font-medium">Nội dung ban đầu · mẫu</h2>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">
              {data.preview.original_text}
            </p>
          </div>
          <div className="rounded-xl border border-border/70 bg-background p-4">
            <h2 className="text-sm font-medium">Bản xem trước · chưa gửi</h2>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">
              {data.preview.converted_text}
            </p>
          </div>
        </div>
      );
    case "broadcast":
      return (
        <SummaryGrid
          items={[
            { label: "Gửi theo nhóm", value: data.enabled ? "Bật" : "Tắt" },
            {
              label: "Nhóm được chọn",
              value: String(data.selectedRecipientCount),
            },
            { label: "Tin đã gửi", value: String(data.sentMessageCount) },
          ]}
        />
      );
  }
}

function LoadingState() {
  return (
    <section
      aria-busy="true"
      aria-label="Đang tải dữ liệu mẫu"
      className="space-y-4"
      role="status"
    >
      <p className="sr-only">Đang tải dữ liệu mẫu</p>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
      </div>
    </section>
  );
}

function ErrorState({ error }: { error: AppError }) {
  return (
    <Alert variant="destructive">
      <AlertTitle>Không thể đọc dữ liệu</AlertTitle>
      <AlertDescription>{error.message}</AlertDescription>
    </Alert>
  );
}

function StatePanel({
  state,
  isMock,
}: {
  state: RepositoryState<PageData> | null;
  isMock: boolean;
}) {
  if (!state || state.status === "loading") return <LoadingState />;
  if (state.status === "error") return <ErrorState error={state.error} />;
  if (state.status === "empty") {
    return (
      <section
        aria-live="polite"
        className="rounded-xl border border-dashed border-border bg-muted/20 p-8 text-center"
      >
        <h2 className="font-medium">Chưa có dữ liệu</h2>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          {state.message}
        </p>
        {isMock ? (
          <p className="mt-2 text-xs text-muted-foreground">
            {sampleDataNotice}
          </p>
        ) : null}
      </section>
    );
  }

  return (
    <Card aria-label="Trạng thái dữ liệu màn hình">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>Dữ liệu màn hình</CardTitle>
          <Badge variant="outline">
            {isMock ? "MẪU · KHÔNG PHẢI DỮ LIỆU THỰC" : "DỮ LIỆU CỤC BỘ"}
          </Badge>
        </div>
        <CardDescription>{isMock ? sampleDataNotice : ""}</CardDescription>
      </CardHeader>
      <CardContent>
        <PageDataSummary data={state.data} />
      </CardContent>
    </Card>
  );
}

function toSafeError(error: unknown): AppError {
  return {
    code: "INTERNAL_ERROR",
    message:
      error instanceof Error
        ? "Không thể tải dữ liệu màn hình trong môi trường này."
        : "Đã xảy ra lỗi khi tải dữ liệu màn hình.",
    retryable: false,
    timestamp: "2026-01-01T00:00:00.000Z" as AppError["timestamp"],
  };
}

export function PagePlaceholder({ page }: PagePlaceholderProps) {
  const Icon = page.icon;
  const [searchParams] = useSearchParams();
  const scenario = parseRepositoryScenario(searchParams.get("mock"));
  const requestKey = `${page.path}?mock=${scenario}`;
  const [response, setResponse] = useState<{
    requestKey: string;
    state: RepositoryState<PageData>;
    isMock: boolean;
  } | null>(null);
  const currentResponse = response?.requestKey === requestKey ? response : null;

  useEffect(() => {
    let cancelled = false;

    void loadRepositories(scenario)
      .then(async (repositories) => ({
        source: repositories.source,
        state: await repositories.pages.read(page.path),
      }))
      .then(({ source, state: nextState }) => {
        if (!cancelled) {
          setResponse({
            requestKey,
            state: nextState,
            isMock: source === "mock",
          });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setResponse({
            requestKey,
            state: { status: "error", error: toSafeError(error) },
            isMock: false,
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [page.path, requestKey, scenario]);

  return (
    <div className="mx-auto w-full max-w-[1440px]">
      <header className="mb-8 max-w-3xl space-y-2">
        <p className="text-xs font-semibold tracking-[0.14em] text-muted-foreground">
          KHÔNG GIAN LÀM VIỆC
        </p>
        <h1 className="text-balance text-3xl font-semibold tracking-tight sm:text-4xl">
          {page.title}
        </h1>
        <p className="text-pretty text-base leading-7 text-muted-foreground">
          {page.description}
        </p>
      </header>
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(250px,0.6fr)]">
        <section aria-labelledby="page-state-heading" className="space-y-3">
          <div className="flex items-center gap-2">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted text-foreground">
              <Icon aria-hidden="true" className="size-4" />
            </span>
            <h2 className="font-medium" id="page-state-heading">
              Trạng thái màn hình
            </h2>
          </div>
          <StatePanel
            isMock={currentResponse?.isMock ?? false}
            state={currentResponse?.state ?? null}
          />
        </section>
        <aside
          aria-label="Thông tin nguồn dữ liệu"
          className="flex min-h-44 flex-col justify-between rounded-2xl border border-dashed border-border bg-muted/30 p-5 sm:p-6"
        >
          <div className="flex items-center gap-2 text-sm font-medium">
            <Badge variant="secondary">
              {import.meta.env.DEV ? "DEV" : "LOCAL"}
            </Badge>
            {currentResponse?.isMock
              ? "Kho mô phỏng cục bộ"
              : "Kho dữ liệu cục bộ"}
          </div>
          <p className="mt-6 text-sm leading-6 text-muted-foreground">
            {currentResponse?.isMock
              ? sampleDataNotice
              : "Màn hình chưa kết nối cơ sở dữ liệu. Chưa có thao tác sản phẩm nào được thực hiện."}
          </p>
        </aside>
      </div>
    </div>
  );
}
