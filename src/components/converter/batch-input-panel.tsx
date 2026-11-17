import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import type { BatchConvertSummary } from "./types";
import { Sparkles, Trash2, ArrowRight, ShieldCheck, AlertTriangle } from "lucide-react";

export interface BatchInputPanelProps {
  inputText: string;
  onInputChange: (val: string) => void;
  affiliateId: string;
  onAffiliateIdChange: (val: string) => void;
  subId: string;
  onSubIdChange: (val: string) => void;
  onConvert: () => void;
  onClear: () => void;
  onPasteSample: () => void;
  summary: BatchConvertSummary;
}

export function BatchInputPanel({
  inputText,
  onInputChange,
  affiliateId,
  onAffiliateIdChange,
  subId,
  onSubIdChange,
  onConvert,
  onClear,
  onPasteSample,
  summary,
}: BatchInputPanelProps) {
  return (
    <Card data-testid="batch-input-panel" className="space-y-4">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-1">
            <CardTitle className="text-lg font-semibold flex items-center gap-2">
              <span>Dán danh sách liên kết Shopee</span>
              <Badge variant="outline" className="text-xs font-normal">
                DRAFT_AN_REDIR
              </Badge>
            </CardTitle>
            <CardDescription className="text-sm">
              Hỗ trợ dán một hoặc nhiều liên kết (mỗi dòng một liên kết hoặc đoạn văn bản chứa liên kết).
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onPasteSample}
              data-testid="paste-sample-btn"
              className="text-xs"
            >
              <Sparkles className="size-3.5 mr-1" />
              Dán mẫu thử
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onClear}
              data-testid="clear-input-btn"
              disabled={!inputText && !summary.total}
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              <Trash2 className="size-3.5 mr-1" />
              Xóa
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* Input Configuration Parameters */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <Label htmlFor="converter-affiliate-id" className="text-xs font-medium">
              Affiliate ID (Mã tiếp thị)
            </Label>
            <Input
              id="converter-affiliate-id"
              data-testid="converter-affiliate-id"
              aria-label="Mã Affiliate ID"
              placeholder="Ví dụ: 17493820019"
              value={affiliateId}
              onChange={(e) => onAffiliateIdChange(e.target.value)}
              className="font-mono text-sm"
            />
            <p className="text-[11px] text-muted-foreground">
              Quy tắc cục bộ: 1-20 chữ số ASCII.
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="converter-sub-id" className="text-xs font-medium">
              Sub ID (Mã theo dõi phụ)
            </Label>
            <Input
              id="converter-sub-id"
              data-testid="converter-sub-id"
              aria-label="Mã Sub ID"
              placeholder="Ví dụ: bonbon_batch"
              value={subId}
              onChange={(e) => onSubIdChange(e.target.value)}
              className="font-mono text-sm"
            />
            <p className="text-[11px] text-muted-foreground">
              Quy tắc cục bộ: Chữ, số, gạch dưới hoặc gạch ngang (tối đa 64 ký tự).
            </p>
          </div>
        </div>

        {/* Textarea for Paste */}
        <div className="space-y-1.5">
          <Label htmlFor="converter-raw-input" className="text-xs font-medium">
            Danh sách liên kết (mỗi dòng một liên kết)
          </Label>
          <Textarea
            id="converter-raw-input"
            data-testid="converter-raw-input"
            aria-label="Nhập danh sách liên kết Shopee"
            placeholder="Dán các liên kết Shopee vào đây, ví dụ:&#10;https://shopee.vn/redmi-note-12-i.78946027.47360009741&#10;https://shopee.vn/product/12345/67890?extraParams=%7B%22display_model_id%22%3A%22999%22%7D&#10;https://s.shopee.vn/xyz"
            rows={5}
            value={inputText}
            onChange={(e) => onInputChange(e.target.value)}
            className="font-mono text-xs leading-relaxed"
          />
        </div>

        {/* Action Button & Summary Badges */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <Button
            type="button"
            onClick={onConvert}
            data-testid="convert-btn"
            className="font-medium"
          >
            <span>Chuyển đổi ngay</span>
            <ArrowRight className="size-4 ml-1.5" />
          </Button>

          {summary.total > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs" data-testid="batch-summary">
              <span className="text-muted-foreground">
                Tổng: <strong className="text-foreground">{summary.total}</strong>
              </span>
              <Badge variant="secondary" className="gap-1 font-normal" data-testid="summary-valid-badge">
                <ShieldCheck className="size-3 text-emerald-600 dark:text-emerald-400" />
                <span>{summary.valid} hợp lệ</span>
              </Badge>
              {summary.invalid > 0 && (
                <Badge variant="outline" className="gap-1 font-normal text-destructive border-destructive/30" data-testid="summary-invalid-badge">
                  <span>{summary.invalid} lỗi</span>
                </Badge>
              )}
              {summary.warnings > 0 && (
                <Badge variant="outline" className="gap-1 font-normal text-amber-600 dark:text-amber-400 border-amber-500/30" data-testid="summary-warning-badge">
                  <AlertTriangle className="size-3" />
                  <span>{summary.warnings} biến thể</span>
                </Badge>
              )}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
