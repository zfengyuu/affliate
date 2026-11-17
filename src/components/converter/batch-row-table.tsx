import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import type { ConvertedRow } from "./types";
import { Copy, Check, AlertCircle, AlertTriangle } from "lucide-react";

export interface BatchRowTableProps {
  rows: ConvertedRow[];
  onCopyRow: (row: ConvertedRow) => void;
  copiedRowId: string | null;
}

export function BatchRowTable({
  rows,
  onCopyRow,
  copiedRowId,
}: BatchRowTableProps) {
  if (rows.length === 0) {
    return (
      <div
        data-testid="empty-batch-state"
        className="p-8 text-center border rounded-lg bg-muted/20 text-muted-foreground text-sm"
      >
        <p>Chưa có liên kết nào được nhập. Hãy dán liên kết Shopee vào ô bên trên và bấm "Chuyển đổi ngay".</p>
      </div>
    );
  }

  return (
    <div className="border rounded-lg overflow-x-auto" data-testid="batch-row-table">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-12 text-center text-xs">#</TableHead>
            <TableHead className="w-44 text-xs">Trạng thái</TableHead>
            <TableHead className="min-w-[200px] text-xs">Chi tiết sản phẩm & IDs</TableHead>
            <TableHead className="min-w-[280px] text-xs">URL chuẩn hoá & Affiliate link</TableHead>
            <TableHead className="w-28 text-right text-xs">Thao tác</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, index) => {
            const isCopied = copiedRowId === row.id;

            return (
              <TableRow
                key={row.id}
                data-testid={`batch-row-${row.id}`}
                className={!row.isValid ? "bg-destructive/5" : undefined}
              >
                {/* 1. STT */}
                <TableCell className="text-center font-mono text-xs text-muted-foreground align-top py-3">
                  {index + 1}
                </TableCell>

                {/* 2. Trạng thái & Attribution */}
                <TableCell className="align-top py-3 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {row.isValid ? (
                      <Badge
                        variant="secondary"
                        className="text-[11px] font-medium"
                        data-testid={`row-status-valid-${row.id}`}
                      >
                        Hợp lệ
                      </Badge>
                    ) : (
                      <Badge
                        variant="outline"
                        className="text-[11px] font-medium text-destructive border-destructive/40"
                        data-testid={`row-status-invalid-${row.id}`}
                      >
                        Lỗi phân tích
                      </Badge>
                    )}

                    {/* Attribution Status: strictly UNVERIFIED per P03-T06 */}
                    <Badge
                      variant="outline"
                      className="text-[10px] text-muted-foreground border-muted-foreground/30"
                      data-testid={`row-attribution-badge-${row.id}`}
                    >
                      Chưa xác minh
                    </Badge>
                  </div>

                  {row.subId && (
                    <div className="text-[11px] text-muted-foreground font-mono">
                      sub_id: <span className="text-foreground">{row.subId}</span>
                    </div>
                  )}
                </TableCell>

                {/* 3. Chi tiết sản phẩm & IDs */}
                <TableCell className="align-top py-3 space-y-2">
                  {/* Raw input */}
                  <div className="space-y-0.5">
                    <span className="text-[10px] uppercase font-semibold text-muted-foreground tracking-wider block">
                      Đầu vào gốc
                    </span>
                    <div
                      className="text-xs font-mono break-all text-muted-foreground line-clamp-2"
                      title={row.rawInput}
                      data-testid={`raw-url-${row.id}`}
                    >
                      {row.rawInput}
                    </div>
                  </div>

                  {/* IDs */}
                  {row.isValid && row.shopId && row.itemId && (
                    <div className="flex flex-wrap items-center gap-2 text-xs" data-testid={`ids-preview-${row.id}`}>
                      <span className="bg-muted px-1.5 py-0.5 rounded text-[11px] font-mono">
                        shop_id: <strong>{row.shopId}</strong>
                      </span>
                      <span className="bg-muted px-1.5 py-0.5 rounded text-[11px] font-mono">
                        item_id: <strong>{row.itemId}</strong>
                      </span>
                      {row.selectedModelId && (
                        <span className="bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20 px-1.5 py-0.5 rounded text-[11px] font-mono">
                          model_id: <strong>{row.selectedModelId}</strong>
                        </span>
                      )}
                    </div>
                  )}

                  {/* Redirects trace preview */}
                  {row.redirects && row.redirects.length > 1 && (
                    <div
                      className="text-[11px] text-muted-foreground font-mono space-y-0.5"
                      data-testid={`redirects-preview-${row.id}`}
                    >
                      <span className="text-[10px] font-semibold text-muted-foreground uppercase block">
                        Các bước chuyển hướng ({row.redirects.length} bước)
                      </span>
                      {row.redirects.map((hop, hopIdx) => (
                        <div key={hopIdx} className="flex items-center gap-1 text-[11px] truncate max-w-sm">
                          <span className="text-muted-foreground">[{hopIdx + 1}]</span>
                          <span className="truncate">{hop}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Inline Error */}
                  {!row.isValid && row.error && (
                    <Alert variant="destructive" className="py-2 px-3 text-xs" data-testid={`row-error-${row.id}`}>
                      <AlertCircle className="size-3.5 inline mr-1" />
                      <AlertDescription className="inline font-medium">
                        {row.error}
                      </AlertDescription>
                    </Alert>
                  )}

                  {/* Variant Warning */}
                  {row.variantWarning && (
                    <Alert className="py-2 px-3 text-xs bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800" data-testid={`row-warning-${row.id}`}>
                      <AlertTriangle className="size-3.5 inline mr-1 text-amber-600 dark:text-amber-400" />
                      <AlertDescription className="inline">
                        {row.variantWarning}
                      </AlertDescription>
                    </Alert>
                  )}
                </TableCell>

                {/* 4. URL Chuẩn hoá & Affiliate Link */}
                <TableCell className="align-top py-3 space-y-2">
                  {row.isValid ? (
                    <>
                      {/* Canonical URL */}
                      <div className="space-y-0.5">
                        <span className="text-[10px] uppercase font-semibold text-muted-foreground tracking-wider block">
                          URL Chuẩn hóa (sạch)
                        </span>
                        <div
                          className="text-xs font-mono text-foreground break-all"
                          data-testid={`canonical-url-${row.id}`}
                        >
                          {row.canonicalUrl}
                        </div>
                      </div>

                      {/* Affiliate URL */}
                      <div className="space-y-0.5">
                        <span className="text-[10px] uppercase font-semibold text-primary tracking-wider block">
                          URL Tiếp thị (an_redir)
                        </span>
                        <div
                          className="text-xs font-mono font-medium text-primary break-all bg-primary/5 p-1.5 rounded border border-primary/10"
                          data-testid={`affiliate-url-${row.id}`}
                        >
                          {row.affiliateUrl}
                        </div>
                      </div>
                    </>
                  ) : (
                    <div className="text-xs text-muted-foreground italic">
                      Không tạo liên kết do phát hiện lỗi định dạng.
                    </div>
                  )}
                </TableCell>

                {/* 5. Thao tác */}
                <TableCell className="text-right align-top py-3">
                  <Button
                    type="button"
                    variant={isCopied ? "outline" : "secondary"}
                    size="sm"
                    disabled={!row.isValid}
                    onClick={() => onCopyRow(row)}
                    data-testid={`copy-row-btn-${row.id}`}
                    aria-label={
                      isCopied
                        ? `Đã chép liên kết hàng ${index + 1}`
                        : `Sao chép liên kết hàng ${index + 1}`
                    }
                    className="text-xs font-medium w-full sm:w-auto"
                  >
                    {isCopied ? (
                      <>
                        <Check className="size-3.5 mr-1 text-emerald-600" />
                        <span>Đã chép</span>
                      </>
                    ) : (
                      <>
                        <Copy className="size-3.5 mr-1" />
                        <span>Sao chép</span>
                      </>
                    )}
                  </Button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
