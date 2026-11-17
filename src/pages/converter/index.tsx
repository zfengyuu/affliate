import { useState } from "react";
import {
  type AttributionRecord,
  type VerifiedAttributionStatus,
  ATTRIBUTION_STATUS_METADATA,
  createIsoUtcTimestamp,
  createUnverifiedAttribution,
  recordAttributionEvidence,
  VerifiedAttributionStatus as StatusEnum,
} from "@bonbon/contracts";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { AttributionBadge } from "./attribution-badge";
import { AttributionEvidenceCard } from "./attribution-evidence-card";
import { ArrowRight, CheckCircle2, RotateCcw } from "lucide-react";

export function ConverterPage() {
  const [record, setRecord] = useState<AttributionRecord>(() =>
    createUnverifiedAttribution(),
  );
  const [transitionError, setTransitionError] = useState<string | null>(null);

  const handleAdvance = (
    targetStatus: VerifiedAttributionStatus,
    source: string,
    details?: string,
  ) => {
    setTransitionError(null);
    const result = recordAttributionEvidence(record, {
      status: targetStatus,
      source,
      verifiedAt: createIsoUtcTimestamp(),
      details,
    });

    if (result.ok) {
      setRecord(result.data);
    } else {
      setTransitionError(result.error.message);
    }
  };

  const handleReset = () => {
    setTransitionError(null);
    setRecord(createUnverifiedAttribution());
  };

  return (
    <div className="space-y-6" data-testid="converter-page">
      {/* Page Header */}
      <div>
        <h1 className="text-2xl font-bold tracking-tight">
          Chuyển đổi liên kết & Attribution
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Quản lý và xác minh trạng thái ghi nhận tiếp thị Shopee với bằng chứng
          kiểm toán thời gian thực; không suy diễn KPI click.
        </p>
      </div>

      {/* 4 Distinct Statuses Overview */}
      <Card data-testid="distinct-statuses-overview">
        <CardHeader>
          <CardTitle className="text-base font-semibold">
            Bốn trạng thái xác minh độc lập
          </CardTitle>
          <CardDescription className="text-sm">
            Mỗi trạng thái đại diện cho một mốc bằng chứng kỹ thuật hoặc đối soát
            riêng biệt, không được đánh đồng hoặc suy diễn vượt quá bằng chứng.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {(
              [
                StatusEnum.REDIRECT_TESTED,
                StatusEnum.DASHBOARD_CLICK_VERIFIED,
                StatusEnum.ORDER_VERIFIED,
                StatusEnum.COMMISSION_APPROVED,
              ] as const
            ).map((st) => {
              const meta = ATTRIBUTION_STATUS_METADATA[st];
              return (
                <div
                  key={st}
                  className="rounded-lg border border-border/70 p-3"
                  data-testid={`overview-${st}`}
                >
                  <AttributionBadge status={st} />
                  <p className="mt-2 text-xs text-muted-foreground leading-relaxed">
                    {meta.descriptionVi}
                  </p>
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {/* Interactive State Machine Demo */}
      <Card data-testid="transition-control-panel">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base font-semibold">
                Kiểm tra chuyển trạng thái với bằng chứng
              </CardTitle>
              <CardDescription className="text-sm">
                Xác minh từng bước kèm định danh nguồn và thời gian UTC; ngăn chặn
                hạ cấp trạng thái.
              </CardDescription>
            </div>
            <Button
              aria-label="Đặt lại về chưa xác minh"
              data-testid="reset-button"
              onClick={handleReset}
              size="sm"
              variant="outline"
            >
              <RotateCcw className="mr-1.5 size-3.5" />
              Đặt lại UNVERIFIED
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Button
              data-testid="step-redirect-tested"
              onClick={() =>
                handleAdvance(
                  StatusEnum.REDIRECT_TESTED,
                  "probe://local-http-client",
                  "Chuyển hướng HTTP 302 thành công tới shopee.vn/product-i.*.*",
                )
              }
              size="sm"
              variant="secondary"
            >
              <ArrowRight className="mr-1.5 size-3.5" />
              1. Thử nghiệm chuyển hướng
            </Button>
            <Button
              data-testid="step-dashboard-click"
              onClick={() =>
                handleAdvance(
                  StatusEnum.DASHBOARD_CLICK_VERIFIED,
                  "shopee_dashboard://report_export_csv",
                  "Khớp click_id trong báo cáo lượt click Shopee Affiliate Dashboard",
                )
              }
              size="sm"
              variant="secondary"
            >
              <ArrowRight className="mr-1.5 size-3.5" />
              2. Xác minh click Dashboard
            </Button>
            <Button
              data-testid="step-order-verified"
              onClick={() =>
                handleAdvance(
                  StatusEnum.ORDER_VERIFIED,
                  "shopee_orders://sync_report",
                  "Đơn hàng hợp lệ ghi nhận từ sub_id trên Shopee Conversion Report",
                )
              }
              size="sm"
              variant="secondary"
            >
              <ArrowRight className="mr-1.5 size-3.5" />
              3. Xác minh đơn hàng
            </Button>
            <Button
              data-testid="step-commission-approved"
              onClick={() =>
                handleAdvance(
                  StatusEnum.COMMISSION_APPROVED,
                  "shopee_settlement://billing_statement_payout",
                  "Hoa hồng được duyệt và thanh toán trong kỳ đối soát Shopee",
                )
              }
              size="sm"
              variant="default"
            >
              <CheckCircle2 className="mr-1.5 size-3.5" />
              4. Phê duyệt hoa hồng
            </Button>
          </div>

          {transitionError && (
            <div
              className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive"
              data-testid="transition-error-message"
            >
              {transitionError}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Main Attribution Evidence Card */}
      <AttributionEvidenceCard record={record} />
    </div>
  );
}

export { AttributionBadge, AttributionEvidenceCard };
