import { Button } from "@/components/ui/button";
import { Copy, Check, FileSpreadsheet, FileJson } from "lucide-react";

export interface BatchActionsBarProps {
  validCount: number;
  totalCount: number;
  onCopyAll: () => void;
  onExportCsv: () => void;
  onExportJson: () => void;
  copiedAll: boolean;
}

export function BatchActionsBar({
  validCount,
  totalCount,
  onCopyAll,
  onExportCsv,
  onExportJson,
  copiedAll,
}: BatchActionsBarProps) {
  const isActionDisabled = validCount === 0;

  return (
    <div
      data-testid="batch-actions-bar"
      className="flex flex-wrap items-center justify-between gap-3 p-3 bg-muted/40 rounded-lg border"
    >
      <div className="text-xs text-muted-foreground">
        {totalCount === 0 ? (
          <span>Chưa có dữ liệu chuyển đổi.</span>
        ) : (
          <span>
            Sẵn sàng xử lý: <strong className="text-foreground">{validCount}</strong> / {totalCount} liên kết hợp lệ
            {validCount < totalCount && (
              <span className="text-muted-foreground ml-1">
                (các hàng lỗi bị loại trừ khỏi thao tác xuất/chép).
              </span>
            )}
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={onCopyAll}
          disabled={isActionDisabled}
          data-testid="copy-all-btn"
          aria-label={
            copiedAll
              ? "Đã sao chép tất cả liên kết hợp lệ"
              : `Sao chép tất cả (${validCount}) liên kết hợp lệ`
          }
          className="text-xs font-medium"
        >
          {copiedAll ? (
            <>
              <Check className="size-3.5 mr-1 text-emerald-600" />
              <span>Đã sao chép tất cả</span>
            </>
          ) : (
            <>
              <Copy className="size-3.5 mr-1" />
              <span>Sao chép tất cả ({validCount})</span>
            </>
          )}
        </Button>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onExportCsv}
          disabled={isActionDisabled}
          data-testid="export-csv-btn"
          aria-label="Xuất CSV danh sách liên kết hợp lệ"
          className="text-xs"
        >
          <FileSpreadsheet className="size-3.5 mr-1 text-muted-foreground" />
          <span>Xuất CSV</span>
        </Button>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onExportJson}
          disabled={isActionDisabled}
          data-testid="export-json-btn"
          aria-label="Xuất JSON danh sách liên kết hợp lệ"
          className="text-xs"
        >
          <FileJson className="size-3.5 mr-1 text-muted-foreground" />
          <span>Xuất JSON</span>
        </Button>
      </div>
    </div>
  );
}
