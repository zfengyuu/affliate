import {
  type AttributionRecord,
  ATTRIBUTION_STATUS_METADATA,
  createUnverifiedAttribution,
  isValidAttributionRecord,
  VerifiedAttributionStatus as StatusEnum,
} from "@bonbon/contracts";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { AttributionBadge } from "./attribution-badge";
import { AttributionEvidenceCard } from "./attribution-evidence-card";
import { BookOpen } from "lucide-react";

export interface ConverterPageProps {
  /**
   * Optional genuine attribution record injected from a verified integration/backend.
   * Defaults strictly to UNVERIFIED. No demo or synthetic state promotion is permitted.
   */
  record?: AttributionRecord;
}

export function ConverterPage({ record }: ConverterPageProps) {
  // Fail-closed runtime validation: if record is absent or inconsistent, strictly default to UNVERIFIED.
  const activeRecord = record && isValidAttributionRecord(record) ? record : createUnverifiedAttribution();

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

      {/* 4 Distinct Statuses Reference Overview (Static Standard Definitions) */}
      <Card data-testid="distinct-statuses-overview">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <BookOpen className="size-4 text-muted-foreground" />
                <CardTitle className="text-base font-semibold">
                  Bốn mức bằng chứng xác minh (Định nghĩa chuẩn)
                </CardTitle>
              </div>
              <CardDescription className="text-sm">
                Mỗi trạng thái đại diện cho một mốc bằng chứng độc lập của hệ thống;
                không đại diện cho dữ liệu tài khoản khi chưa có bằng chứng thực tế.
              </CardDescription>
            </div>
            <Badge
              className="border-dashed text-xs text-muted-foreground"
              data-testid="reference-data-badge"
              variant="outline"
            >
              Tài liệu tham chiếu · Không phải dữ liệu tài khoản
            </Badge>
          </div>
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

      {/* Live Attribution Evidence Card - Strictly UNVERIFIED without real provenance */}
      <AttributionEvidenceCard record={activeRecord} />
    </div>
  );
}

export { AttributionBadge, AttributionEvidenceCard };
