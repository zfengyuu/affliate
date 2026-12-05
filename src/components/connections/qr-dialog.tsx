import { useEffect, useState } from "react";
import { AlertCircle, RefreshCw } from "lucide-react";

import { QrPreview } from "@/components/connections/qr-preview";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export type QrSessionView = {
  accountId: string;
  accountName: string;
  expiresAt: number;
  generation: number;
  qrImage?: string;
};

type QrDialogProps = {
  open: boolean;
  session: QrSessionView | null;
  loading: boolean;
  refreshing: boolean;
  error: string;
  onRefresh: () => void;
  onExpire?: () => void;
  onOpenChange: (open: boolean) => void;
};

function formatRemaining(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${minutes}:${String(remainder).padStart(2, "0")}`;
}

export function QrDialog({
  open,
  session,
  loading,
  refreshing,
  error,
  onRefresh,
  onExpire,
  onOpenChange,
}: QrDialogProps) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [open, session?.expiresAt]);

  const remaining = session
    ? Math.max(0, Math.ceil((session.expiresAt - now) / 1000))
    : 0;
  const expired = Boolean(session) && remaining === 0;

  useEffect(() => {
    if (expired && session?.qrImage) onExpire?.();
  }, [expired, onExpire, session?.qrImage]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            Ghép nối {session?.accountName ?? "tài khoản"}
          </DialogTitle>
          <DialogDescription>
            Mã ghép nối chỉ được giữ tạm trong bộ nhớ và sẽ hết hạn sau thời
            gian hiển thị.
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <div
            className="flex gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
            role="alert"
          >
            <AlertCircle
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0"
            />
            <p>{error}</p>
          </div>
        ) : null}

        {loading || refreshing ? (
          <div className="grid min-h-64 place-items-center" role="status">
            <span className="text-sm text-muted-foreground">
              {refreshing
                ? "Đang làm mới mã ghép nối…"
                : "Đang tải mã ghép nối…"}
            </span>
          </div>
        ) : session && !expired ? (
          <div className="space-y-4 text-center">
            {session.qrImage ? (
              <img
                alt="Mã QR ghép nối Zalo cá nhân dùng một lần"
                className="mx-auto size-56 rounded-xl border border-border bg-white p-3 shadow-sm"
                src={session.qrImage}
              />
            ) : (
              <QrPreview generation={session.generation} />
            )}
            <p className="text-sm font-medium">
              {session.qrImage ? "Quét bằng ứng dụng Zalo" : "Mã QR mô phỏng"}
            </p>
            <p className="text-xs leading-5 text-muted-foreground">
              {session.qrImage
                ? "Ảnh QR chỉ tồn tại tạm thời trên màn hình. Không chụp hoặc chia sẻ mã này."
                : "Bản xem trước này không thể quét để đăng nhập."}
            </p>
            <p className="text-sm tabular-nums" role="status">
              Còn {formatRemaining(remaining)}
            </p>
          </div>
        ) : expired ? (
          <div className="grid min-h-64 place-items-center rounded-xl border border-dashed border-border bg-muted/20 p-6 text-center">
            <div>
              <h3 className="font-medium">Mã ghép nối đã hết hạn</h3>
              <p className="mt-2 text-sm text-muted-foreground">
                Làm mới để tạo một phiên mô phỏng mới.
              </p>
            </div>
          </div>
        ) : (
          <div className="grid min-h-64 place-items-center rounded-xl border border-dashed border-border bg-muted/20 p-6 text-center">
            <p className="text-sm text-muted-foreground">
              Chưa có mã ghép nối để hiển thị.
            </p>
          </div>
        )}

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            disabled={refreshing}
            onClick={onRefresh}
            type="button"
            variant="outline"
          >
            <RefreshCw aria-hidden="true" />
            Làm mới mã QR
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
