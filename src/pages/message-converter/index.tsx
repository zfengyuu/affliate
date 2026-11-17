import { useState } from "react";
import { AlertTriangle, ClipboardCopy, RotateCcw, Sparkles } from "lucide-react";

import {
  rewriteMessageUrls,
  type MessageLinkOccurrence,
  type MessageRewriteResult,
} from "@bonbon/affiliate-core";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

type CopyState = "idle" | "copied" | "error";

function getLinkStatusText(link: MessageLinkOccurrence): string {
  if (link.status === "converted") return "Đã tạo link nháp";
  if (link.reason === "NON_SHOPEE_URL") return "Giữ nguyên link ngoài Shopee";
  if (link.reason === "CONVERSION_FAILED") return `Giữ nguyên · ${link.detail ?? "Lỗi chuyển đổi"}`;
  return "Giữ nguyên · URL Shopee chưa hỗ trợ";
}

export function MessageConverterPage() {
  const [messageText, setMessageText] = useState("");
  const [affiliateId, setAffiliateId] = useState("");
  const [subId, setSubId] = useState("");
  const [preview, setPreview] = useState<MessageRewriteResult | null>(null);
  const [draftText, setDraftText] = useState("");
  const [copyState, setCopyState] = useState<CopyState>("idle");
  const [isUndone, setIsUndone] = useState(false);
  const [isEdited, setIsEdited] = useState(false);

  const clearPreview = () => {
    setPreview(null);
    setDraftText("");
    setCopyState("idle");
    setIsUndone(false);
    setIsEdited(false);
  };

  const handlePreview = () => {
    const result = rewriteMessageUrls(messageText, { affiliateId, subId });
    setPreview(result);
    setDraftText(result.ok ? result.rewrittenText : result.originalText);
    setCopyState("idle");
    setIsUndone(false);
    setIsEdited(false);
  };

  const handleUndo = () => {
    if (!preview?.ok) return;
    setDraftText(preview.originalText);
    setCopyState("idle");
    setIsUndone(true);
    setIsEdited(false);
  };

  const handleCopy = async () => {
    if (!preview?.ok || draftText.length === 0) return;
    if (typeof navigator === "undefined" || typeof navigator.clipboard?.writeText !== "function") {
      setCopyState("error");
      return;
    }
    try {
      await navigator.clipboard.writeText(draftText);
      setCopyState("copied");
    } catch {
      setCopyState("error");
    }
  };

  const rewrittenCount = preview?.ok ? preview.convertedCount : 0;
  const unchangedShopeeCount = preview?.ok ? preview.unchangedShopeeCount : 0;
  const conversionErrors = preview?.ok
    ? preview.links.filter((link) => link.reason === "CONVERSION_FAILED").length
    : 0;
  const variantWarnings = preview?.ok
    ? preview.links.flatMap((link) => link.warnings)
    : [];

  return (
    <div className="space-y-6" data-testid="message-converter-page">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-bold tracking-tight">Chuyển đổi tin nhắn</h1>
          <Badge variant="outline">Chỉ tạo bản nháp</Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          Dán tin nhắn của bạn để xem trước link Shopee được thay tại chỗ. Nội dung không được gửi đi.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <Sparkles aria-hidden="true" className="size-4" />
            Nội dung và thông tin link nháp
          </CardTitle>
          <CardDescription>
            Link ngoài Shopee, dấu câu và phần văn bản còn lại được giữ nguyên. Mã tiếp thị do bạn nhập chỉ dùng để tạo bản nháp cục bộ.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="message-affiliate-id">Affiliate ID</Label>
              <Input
                id="message-affiliate-id"
                autoComplete="off"
                inputMode="numeric"
                maxLength={20}
                value={affiliateId}
                onChange={(event) => {
                  setAffiliateId(event.target.value);
                  clearPreview();
                }}
              />
              <p className="text-xs text-muted-foreground">1–20 chữ số ASCII.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="message-sub-id">Sub ID</Label>
              <Input
                id="message-sub-id"
                autoComplete="off"
                maxLength={64}
                value={subId}
                onChange={(event) => {
                  setSubId(event.target.value);
                  clearPreview();
                }}
              />
              <p className="text-xs text-muted-foreground">Chữ, số, gạch dưới hoặc gạch ngang.</p>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="message-source">Tin nhắn của bạn</Label>
            <Textarea
              id="message-source"
              aria-label="Tin nhắn của bạn"
              maxLength={100_000}
              rows={8}
              value={messageText}
              onChange={(event) => {
                setMessageText(event.target.value);
                clearPreview();
              }}
              placeholder="Ví dụ: Mình vừa tìm thấy sản phẩm này https://shopee.vn/product-i.123.456 — xem thêm tại đây."
              className="font-mono text-sm leading-relaxed"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" onClick={handlePreview} disabled={messageText.trim().length === 0}>
              Xem trước thay đổi
            </Button>
            <p className="text-xs text-muted-foreground">
              Không tự động sao chép hay gửi nội dung.
            </p>
          </div>
        </CardContent>
      </Card>

      {preview && !preview.ok && (
        <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
          Tin nhắn vượt giới hạn 100.000 ký tự. Hãy rút ngắn nội dung rồi thử lại.
        </p>
      )}

      {preview?.ok && (
        <section aria-labelledby="message-diff-heading" className="space-y-4" data-testid="message-rewrite-diff">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h2 id="message-diff-heading" className="text-lg font-semibold tracking-tight">
                Xem trước thay đổi
              </h2>
              <p role="status" aria-live="polite" data-testid="message-rewrite-status" className="text-sm text-muted-foreground">
                {isUndone
                  ? "Đã khôi phục nội dung gốc trong bản nháp."
                  : isEdited
                  ? "Bản nháp đã được chỉnh sửa thủ công."
                  : rewrittenCount > 0
                  ? `Đã tạo ${rewrittenCount} link nháp Shopee.`
                  : "Không có link Shopee nào được thay đổi; bản nháp giữ nguyên nội dung."}
                {unchangedShopeeCount > 0 && ` ${unchangedShopeeCount} link Shopee được giữ nguyên.`}
                {conversionErrors > 0 && ` ${conversionErrors} link chưa chuyển đổi được; hãy kiểm tra ID.`}
              </p>
            </div>
            <Badge variant="outline" aria-label="Trạng thái ghi nhận: UNVERIFIED">
              UNVERIFIED · Chưa xác minh
            </Badge>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card size="sm">
              <CardHeader>
                <CardTitle className="text-sm">Tin nhắn gốc</CardTitle>
              </CardHeader>
              <CardContent>
                <Textarea
                  aria-label="Nội dung gốc"
                  data-testid="message-original-text"
                  readOnly
                  rows={8}
                  value={preview.originalText}
                  className="font-mono text-sm leading-relaxed"
                />
              </CardContent>
            </Card>
            <Card size="sm">
              <CardHeader>
                <CardTitle className="text-sm">Bản nháp sau chuyển đổi</CardTitle>
                <CardDescription>Bạn có thể chỉnh sửa bản nháp trước khi sao chép.</CardDescription>
              </CardHeader>
              <CardContent>
                <Textarea
                  aria-label="Bản nháp sau chuyển đổi"
                  data-testid="message-draft-text"
                  maxLength={100_000}
                  rows={8}
                  value={draftText}
                  onChange={(event) => {
                    setDraftText(event.target.value);
                    setCopyState("idle");
                    setIsUndone(false);
                    setIsEdited(true);
                  }}
                  className="font-mono text-sm leading-relaxed"
                />
              </CardContent>
            </Card>
          </div>

          {preview.links.length > 0 && (
            <Card size="sm">
              <CardHeader>
                <CardTitle className="text-sm">Đối chiếu từng URL</CardTitle>
                <CardDescription>Vị trí dựa trên văn bản gốc; link không hỗ trợ được giữ nguyên.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {preview.links.map((link, index) => (
                  <div
                    key={`${link.start}-${link.end}`}
                    className="grid gap-1 border-t pt-3 first:border-0 first:pt-0"
                    data-testid={`message-link-${index + 1}`}
                  >
                    <p className="text-xs font-medium text-muted-foreground">
                      URL {index + 1} · {getLinkStatusText(link)}
                    </p>
                    <code className="break-all text-xs">{link.originalUrl}</code>
                    {link.replacementUrl && (
                      <code className="break-all text-xs text-primary">{link.replacementUrl}</code>
                    )}
                    {link.warnings.map((warning) => (
                      <p key={warning} className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300">
                        <AlertTriangle aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
                        {warning}
                      </p>
                    ))}
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={handleUndo}
              disabled={isUndone || rewrittenCount === 0}
            >
              <RotateCcw aria-hidden="true" className="mr-1.5 size-4" />
              Khôi phục bản gốc
            </Button>
            <Button
              type="button"
              onClick={handleCopy}
              disabled={draftText.length === 0}
              aria-label={copyState === "copied" ? "Đã chép bản nháp tin nhắn" : "Sao chép bản nháp tin nhắn"}
            >
              <ClipboardCopy aria-hidden="true" className="mr-1.5 size-4" />
              {copyState === "copied" ? "Đã chép bản nháp" : "Sao chép bản nháp"}
            </Button>
            {copyState === "error" && (
              <p role="alert" className="text-sm text-destructive">
                Không thể sao chép. Hãy kiểm tra quyền clipboard của ứng dụng.
              </p>
            )}
            {copyState === "copied" && (
              <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
                Đã sao chép bản nháp.
              </p>
            )}
          </div>

          {variantWarnings.length > 0 && (
            <p className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-sm text-amber-800 dark:text-amber-200">
              <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              {variantWarnings.join(" ")}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
