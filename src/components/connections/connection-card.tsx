import { Activity, Cable, CircleAlert, LoaderCircle } from "lucide-react";
import type { ChannelAccount } from "@bonbon/contracts";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/ui/card";
import type {
  ConnectionSnapshot,
  ConnectionState,
} from "@/pages/connections/connection-api";

export type ConnectionLogEntry = {
  id: string;
  state: ConnectionState;
  updatedAt: string;
};

type ConnectionCardProps = {
  account: ChannelAccount;
  snapshot: ConnectionSnapshot | null;
  stateUnavailable: boolean;
  busy: boolean;
  permissionGranted: boolean;
  logs: ConnectionLogEntry[];
  onConnect: () => void;
  onOpenQr: () => void;
  onStartListening: () => void;
  onReconnect: () => void;
  onStop: () => void;
  onLogout: () => void;
};

const stateLabels: Record<ConnectionState, string> = {
  DISCONNECTED: "Ngắt kết nối",
  CONNECTING: "Đang kết nối",
  QR_WAIT: "Chờ quét mã",
  CONNECTED: "Đã kết nối",
  LISTENING: "Đang lắng nghe",
  DEGRADED: "Cần chú ý",
  RECONNECTING: "Đang kết nối lại",
  STOPPED: "Đã dừng",
};

const persistedState: Record<ChannelAccount["status"], ConnectionState> = {
  DISCONNECTED: "DISCONNECTED",
  CONNECTING: "CONNECTING",
  ONLINE: "CONNECTED",
  DEGRADED: "DEGRADED",
  QR_REQUIRED: "QR_WAIT",
  ERROR: "DEGRADED",
};

const safeErrorLabels: Record<string, string> = {
  CONNECTOR_UNAVAILABLE: "Connector hiện chưa khả dụng.",
  DISCONNECT_INCOMPLETE: "Chưa xác nhận được listener đã dừng.",
  INVALID_CONNECTOR_RESPONSE: "Connector trả về trạng thái không hợp lệ.",
  ZALO_IDENTITY_MISMATCH:
    "Tài khoản ghép nối không khớp mã người dùng của hồ sơ thử nghiệm.",
  ZALO_IDENTITY_REQUIRED: "Hồ sơ thử nghiệm cần có mã người dùng Zalo.",
  KILL_SWITCH_ACTIVE: "Ứng dụng đang tạm dừng.",
  SECRET_STORE_LOCKED: "Kho bảo mật cục bộ chưa sẵn sàng.",
  TELEGRAM_SETUP_REQUIRED: "Hãy cấu hình mã bot Telegram trong Terminal.",
  TELEGRAM_IDENTITY_MISMATCH: "Mã bot không khớp với tài khoản Telegram.",
  TELEGRAM_WEBHOOK_CONFIGURED: "Bot đang nhận cập nhật qua webhook.",
  TELEGRAM_POLL_UNAVAILABLE:
    "Chưa nhận được cập nhật Telegram. Hãy kiểm tra bot và kết nối lại.",
  AUTH_EXPIRED:
    "Telegram đã từ chối mã bot. Hãy cập nhật mã bot trong Terminal.",
};

function stateVariant(state: ConnectionState) {
  if (state === "LISTENING" || state === "CONNECTED")
    return "secondary" as const;
  if (state === "DEGRADED" || state === "RECONNECTING")
    return "destructive" as const;
  return "outline" as const;
}

function formatUpdateTime(value?: string) {
  if (!value) return "Chưa có";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "Chưa xác minh";
  return parsed.toLocaleString("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function safeErrorLabel(code?: string) {
  if (!code) return "";
  return safeErrorLabels[code] ?? "Connector báo lỗi; hãy làm mới trạng thái.";
}

export function ConnectionCard({
  account,
  snapshot,
  stateUnavailable,
  busy,
  permissionGranted,
  logs,
  onConnect,
  onOpenQr,
  onStartListening,
  onReconnect,
  onStop,
  onLogout,
}: ConnectionCardProps) {
  const state = snapshot?.state ?? persistedState[account.status];
  const canRemoveSession =
    account.channel === "TELEGRAM" ||
    state !== "DISCONNECTED" ||
    account.status !== "DISCONNECTED";
  const errorLabel = safeErrorLabel(snapshot?.lastError?.code);
  const channelName =
    account.channel === "MOCK"
      ? "Mô phỏng"
      : account.channel === "ZALO_PERSONAL"
        ? "Zalo cá nhân"
        : account.channel === "ZALO_GMF"
          ? "Zalo OA GMF"
          : "Telegram bot";

  return (
    <Card className="gap-0" data-testid={`connection-card-${account.id}`}>
      <CardHeader className="gap-3 border-b border-border/70 pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
              <Cable aria-hidden="true" className="size-5" />
            </span>
            <div className="min-w-0 space-y-1">
              <h2 className="truncate font-heading text-base font-semibold">
                {account.display_name}
              </h2>
              <CardDescription>
                {channelName} ·{" "}
                {account.is_test_account
                  ? "Tài khoản thử nghiệm"
                  : "Tài khoản cục bộ"}
              </CardDescription>
            </div>
          </div>
          <Badge variant={stateVariant(state)}>{stateLabels[state]}</Badge>
        </div>
        {stateUnavailable ? (
          <p
            className="flex items-center gap-2 text-xs text-muted-foreground"
            role="status"
          >
            <CircleAlert aria-hidden="true" className="size-3.5" />
            Trạng thái đang hiển thị là bản lưu cục bộ, chưa xác minh trực tiếp.
          </p>
        ) : null}
        {errorLabel ? (
          <p className="text-xs text-destructive" role="status">
            {errorLabel}
          </p>
        ) : null}
      </CardHeader>

      <CardContent className="space-y-4 py-4">
        <dl className="grid gap-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-xs text-muted-foreground">Kết nối</dt>
            <dd className="mt-1 font-medium">
              {snapshot
                ? snapshot.connected
                  ? "Đã xác nhận"
                  : "Chưa kết nối"
                : "Chưa xác minh"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Listener</dt>
            <dd className="mt-1 font-medium">
              {snapshot
                ? snapshot.listening
                  ? "Đang chạy"
                  : "Đã dừng"
                : "Chưa xác minh"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Cập nhật</dt>
            <dd className="mt-1 font-medium">
              {formatUpdateTime(snapshot?.updatedAt)}
            </dd>
          </div>
        </dl>

        <div className="flex flex-wrap gap-2">
          {state === "DISCONNECTED" || state === "STOPPED" ? (
            <Button
              disabled={busy || !permissionGranted}
              onClick={onConnect}
              type="button"
            >
              {busy ? (
                <LoaderCircle aria-hidden="true" className="animate-spin" />
              ) : null}
              Bắt đầu kết nối
            </Button>
          ) : null}
          {state === "CONNECTING" ? (
            <Button disabled type="button">
              <LoaderCircle aria-hidden="true" className="animate-spin" />
              Đang kết nối…
            </Button>
          ) : null}
          {state === "QR_WAIT" ? (
            <Button
              disabled={busy || !permissionGranted}
              onClick={onOpenQr}
              type="button"
              variant="outline"
            >
              Mở mã ghép nối
            </Button>
          ) : null}
          {state === "CONNECTED" ? (
            <Button disabled={busy} onClick={onStartListening} type="button">
              Bắt đầu lắng nghe
            </Button>
          ) : null}
          {state === "LISTENING" ? (
            <Button
              disabled={busy}
              onClick={onStop}
              type="button"
              variant="outline"
            >
              {busy ? (
                <LoaderCircle aria-hidden="true" className="animate-spin" />
              ) : null}
              Dừng lắng nghe
            </Button>
          ) : null}
          {state === "DEGRADED" || state === "RECONNECTING" ? (
            <Button
              disabled={busy || !permissionGranted}
              onClick={onReconnect}
              type="button"
            >
              Thử kết nối lại
            </Button>
          ) : null}
          {canRemoveSession ? (
            <Button
              disabled={busy}
              onClick={onLogout}
              type="button"
              variant="destructive"
            >
              Ngắt kết nối &amp; xóa phiên
            </Button>
          ) : null}
        </div>

        <section
          aria-label={`Nhật ký kết nối ${account.display_name}`}
          className="border-t border-border/70 pt-3"
        >
          <h3 className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <Activity aria-hidden="true" className="size-3.5" />
            Nhật ký trạng thái gần đây
          </h3>
          {logs.length ? (
            <ol
              className="mt-2 space-y-1 text-xs text-muted-foreground"
              aria-live="polite"
            >
              {logs.map((entry) => (
                <li
                  className="flex items-center justify-between gap-3"
                  key={entry.id}
                >
                  <span>{stateLabels[entry.state]}</span>
                  <time dateTime={entry.updatedAt}>
                    {formatUpdateTime(entry.updatedAt)}
                  </time>
                </li>
              ))}
            </ol>
          ) : (
            <p className="mt-2 text-xs text-muted-foreground">
              Chưa có thay đổi trạng thái ghi nhận.
            </p>
          )}
        </section>
      </CardContent>
    </Card>
  );
}
