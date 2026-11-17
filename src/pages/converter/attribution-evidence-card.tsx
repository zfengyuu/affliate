import {
  type AttributionRecord,
  ATTRIBUTION_STATUS_METADATA,
  createUnverifiedAttribution,
  isAttributionVerified,
  isValidAttributionRecord,
} from "@bonbon/contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { AttributionBadge } from "./attribution-badge";
import { Info, ShieldAlert, ShieldCheck } from "lucide-react";
import { cn } from "cn";

export interface AttributionEvidenceCardProps {
  record: AttributionRecord;
  className?: string;
}

export function AttributionEvidenceCard({
  record,
  className,
}: AttributionEvidenceCardProps) {
  // Fail-closed validation: if record is malformed or inconsistent, treat as unverified
  const safeRecord = isValidAttributionRecord(record)
    ? record
    : createUnverifiedAttribution();
  const meta = ATTRIBUTION_STATUS_METADATA[safeRecord.status];
  const hasEvidence = isAttributionVerified(safeRecord);

  return (
    <Card className={cn("space-y-4", className)} data-testid="attribution-evidence-card">
      <CardHeader className="gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base font-semibold">
            Trạng thái xác minh Attribution
          </CardTitle>
          <AttributionBadge
            data-testid="header-attribution-badge"
            record={safeRecord}
            status={safeRecord.status}
          />
        </div>
        <CardDescription className="text-sm">
          {meta.descriptionVi}
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* Audit summary */}
        <div className="grid gap-3 rounded-lg border border-border/60 bg-muted/20 p-3 sm:grid-cols-2">
          <div>
            <div className="text-xs font-medium text-muted-foreground">
              Nguồn xác minh gần nhất
            </div>
            <div
              className="mt-0.5 text-sm font-semibold font-mono"
              data-testid="last-source"
            >
              {safeRecord.lastSource ?? "Chưa có nguồn xác minh"}
            </div>
          </div>
          <div>
            <div className="text-xs font-medium text-muted-foreground">
              Thời gian xác minh gần nhất
            </div>
            <div
              className="mt-0.5 text-sm font-semibold font-mono"
              data-testid="last-verified-at"
            >
              {safeRecord.lastVerifiedAt ?? "Chưa ghi nhận thời gian"}
            </div>
          </div>
        </div>

        {/* Invariant Warnings & Explanations */}
        {!hasEvidence && (
          <Alert
            className="border-dashed"
            data-testid="unverified-warning"
            variant="default"
          >
            <Info className="size-4" />
            <AlertTitle>Chưa có bản ghi xác minh thực tế</AlertTitle>
            <AlertDescription className="text-xs text-muted-foreground">
              Trạng thái mặc định là Chưa xác minh (UNVERIFIED). Ứng dụng không
              suy diễn lượt click, tỷ lệ chuyển đổi hay hoa hồng khi chưa có bằng
              chứng đối soát thực tế từ Shopee.
            </AlertDescription>
          </Alert>
        )}

        {safeRecord.status === "DASHBOARD_CLICK_VERIFIED" && (
          <Alert
            data-testid="dashboard-click-notice"
            variant="default"
          >
            <ShieldCheck className="size-4 text-primary" />
            <AlertTitle>Bằng chứng click từ Shopee Dashboard</AlertTitle>
            <AlertDescription className="text-xs text-muted-foreground">
              Bản ghi xác nhận có lượt click thực tế từ báo cáo Shopee Affiliate
              Dashboard. Không tạo hoặc hiển thị số đo KPI click giả lập, và không
              suy diễn thành đơn hàng hoặc hoa hồng.
            </AlertDescription>
          </Alert>
        )}

        {safeRecord.status === "REDIRECT_TESTED" && (
          <Alert
            data-testid="redirect-tested-notice"
            variant="default"
          >
            <ShieldAlert className="size-4 text-amber-500" />
            <AlertTitle>Đã thử nghiệm chuyển hướng kỹ thuật</AlertTitle>
            <AlertDescription className="text-xs text-muted-foreground">
              Liên kết chuyển hướng thành công đến đúng sản phẩm Shopee đích.
              Kiểm tra này không xác nhận lượt click hay phát sinh hoa hồng.
            </AlertDescription>
          </Alert>
        )}

        {/* Audit Trail Table */}
        <div className="space-y-2">
          <div className="text-xs font-medium text-muted-foreground">
            Lịch sử đối soát bằng chứng ({safeRecord.evidenceTrail.length})
          </div>

          {safeRecord.evidenceTrail.length === 0 ? (
            <div
              className="rounded-md border border-dashed border-border/80 p-4 text-center text-xs text-muted-foreground"
              data-testid="empty-evidence-trail"
            >
              Chưa có bản ghi xác minh nào trong nhật ký.
            </div>
          ) : (
            <Table data-testid="evidence-trail-table">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">#</TableHead>
                  <TableHead>Trạng thái</TableHead>
                  <TableHead>Nguồn xác minh</TableHead>
                  <TableHead>Thời gian (UTC)</TableHead>
                  <TableHead>Chi tiết</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {safeRecord.evidenceTrail.map((ev, idx) => {
                  return (
                    <TableRow
                      key={`${ev.status}-${ev.verifiedAt}-${idx}`}
                      data-testid={`evidence-row-${idx}`}
                    >
                      <TableCell className="font-mono text-xs text-muted-foreground">
                        {idx + 1}
                      </TableCell>
                      <TableCell>
                        <AttributionBadge status={ev.status} />
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        {ev.source}
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        {ev.verifiedAt}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {ev.details ?? "—"}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
