import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, ShieldAlert } from "lucide-react";
import type { ChannelAccount } from "@bonbon/contracts";

import {
  ConnectionCard,
  type ConnectionLogEntry,
} from "@/components/connections/connection-card";
import {
  QrDialog,
  type QrSessionView,
} from "@/components/connections/qr-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { telegramConnectionExample } from "@/mocks/mock-repositories";
import {
  ConnectionApiError,
  connectionApi,
  type ConnectionSnapshot,
  type ConnectionState,
} from "@/pages/connections/connection-api";

type ConnectionViewState = {
  snapshots: Record<string, ConnectionSnapshot | undefined>;
  unavailable: Record<string, boolean | undefined>;
  logs: Record<string, ConnectionLogEntry[] | undefined>;
};

function isDesktopWebView() {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function requestFor(account: ChannelAccount) {
  return { account_id: account.id, channel: account.channel };
}

function errorMessage(error: unknown) {
  return error instanceof ConnectionApiError
    ? error.message
    : "Không thể hoàn tất thao tác kết nối. Hãy thử lại.";
}

function snapshotForLogout(account: ChannelAccount): ConnectionSnapshot {
  return {
    schemaVersion: 1,
    accountId: account.id,
    channel: account.channel,
    state: "DISCONNECTED",
    connected: false,
    listening: false,
    attempt: 0,
    retryLimit: 3,
    qrExpiresAt: null,
    lastError: null,
    updatedAt: new Date().toISOString(),
  };
}

function accountStateLabel(state: ConnectionState) {
  const labels: Record<ConnectionState, string> = {
    DISCONNECTED: "Ngắt kết nối",
    CONNECTING: "Đang kết nối",
    QR_WAIT: "Chờ quét mã",
    CONNECTED: "Đã kết nối",
    LISTENING: "Đang lắng nghe",
    DEGRADED: "Cần chú ý",
    RECONNECTING: "Đang kết nối lại",
    STOPPED: "Đã dừng",
  };
  return labels[state];
}

function mergeSnapshot(
  previous: ConnectionViewState,
  snapshot: ConnectionSnapshot,
): ConnectionViewState {
  const previousSnapshot = previous.snapshots[snapshot.accountId];
  const changed = previousSnapshot?.state !== snapshot.state;
  const logs = previous.logs[snapshot.accountId] ?? [];
  const nextLogs = changed
    ? [
        {
          id: `${snapshot.accountId}-${snapshot.updatedAt}-${snapshot.state}`,
          state: snapshot.state,
          updatedAt: snapshot.updatedAt,
        },
        ...logs,
      ].slice(0, 5)
    : logs;

  return {
    snapshots: { ...previous.snapshots, [snapshot.accountId]: snapshot },
    unavailable: { ...previous.unavailable, [snapshot.accountId]: false },
    logs: { ...previous.logs, [snapshot.accountId]: nextLogs },
  };
}

export function ConnectionsPage() {
  const [desktop] = useState(isDesktopWebView);
  const [accounts, setAccounts] = useState<ChannelAccount[]>([]);
  const [viewState, setViewState] = useState<ConnectionViewState>({
    snapshots: {},
    unavailable: {},
    logs: {},
  });
  const [loading, setLoading] = useState(isDesktopWebView);
  const [refreshing, setRefreshing] = useState(false);
  const [creatingPersonalAccount, setCreatingPersonalAccount] = useState(false);
  const [zaloUserId, setZaloUserId] = useState("");
  const [busyAccountId, setBusyAccountId] = useState("");
  const [permissionGranted, setPermissionGranted] = useState(false);
  const [error, setError] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [qrOpen, setQrOpen] = useState(false);
  const [qrSession, setQrSession] = useState<QrSessionView | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [qrRefreshing, setQrRefreshing] = useState(false);
  const [qrError, setQrError] = useState("");
  const activeRef = useRef(true);
  const loadInFlightRef = useRef(false);
  const busyAccountIdRef = useRef("");
  const snapshotRevisionRef = useRef(0);
  const qrRequestIdRef = useRef(0);

  const refreshConnections = useCallback(
    async (announce = false) => {
      if (!desktop || loadInFlightRef.current || busyAccountIdRef.current)
        return;
      loadInFlightRef.current = true;
      const revision = snapshotRevisionRef.current;
      if (announce) setRefreshing(true);
      setError("");

      try {
        const nextAccounts = await connectionApi.listAccounts();
        if (
          !activeRef.current ||
          revision !== snapshotRevisionRef.current ||
          busyAccountIdRef.current
        ) {
          return;
        }
        setAccounts(nextAccounts);

        const results = await Promise.allSettled(
          nextAccounts.map((account) =>
            connectionApi.getState(requestFor(account)),
          ),
        );
        if (
          !activeRef.current ||
          revision !== snapshotRevisionRef.current ||
          busyAccountIdRef.current
        ) {
          return;
        }

        setViewState((current) => {
          const next: ConnectionViewState = {
            snapshots: {},
            unavailable: {},
            logs: { ...current.logs },
          };

          results.forEach((result, index) => {
            const account = nextAccounts[index];
            if (!account) return;
            if (result.status === "fulfilled") {
              const merged = mergeSnapshot(current, result.value);
              next.snapshots[account.id] = merged.snapshots[account.id];
              next.unavailable[account.id] = false;
              next.logs[account.id] = merged.logs[account.id];
            } else {
              next.snapshots[account.id] = current.snapshots[account.id];
              next.unavailable[account.id] = true;
            }
          });

          return next;
        });

        if (announce) {
          setStatusMessage("Đã làm mới trạng thái các kết nối.");
        }
      } catch (reason) {
        if (activeRef.current && revision === snapshotRevisionRef.current) {
          setError(errorMessage(reason));
          setStatusMessage("");
        }
      } finally {
        loadInFlightRef.current = false;
        if (activeRef.current) {
          setLoading(false);
          if (announce) setRefreshing(false);
        }
      }
    },
    [desktop],
  );

  useEffect(() => {
    activeRef.current = true;
    if (!desktop) return;

    const initialTimer = window.setTimeout(() => {
      void refreshConnections();
    }, 0);
    const timer = window.setInterval(() => {
      void refreshConnections();
    }, 5_000);

    return () => {
      activeRef.current = false;
      window.clearTimeout(initialTimer);
      window.clearInterval(timer);
    };
  }, [desktop, refreshConnections]);

  function applySnapshot(snapshot: ConnectionSnapshot) {
    setViewState((current) => mergeSnapshot(current, snapshot));
  }

  async function refreshQr(accountId: string, initial = false) {
    const requestId = ++qrRequestIdRef.current;
    setQrError("");
    if (initial) setQrLoading(true);
    else setQrRefreshing(true);

    try {
      const response = await connectionApi.getEphemeralQr(accountId);
      if (requestId !== qrRequestIdRef.current) return;
      setQrSession((current) => {
        if (!current || current.accountId !== accountId) return current;
        return {
          ...current,
          expiresAt: Date.now() + response.expiresInSeconds * 1000,
          generation: current.generation + 1,
          qrImage: response.qrImage,
        };
      });
    } catch (reason) {
      const account = accounts.find((item) => item.id === accountId);
      if (!initial && account && requestId === qrRequestIdRef.current) {
        try {
          const snapshot = await connectionApi.reconnect(requestFor(account));
          if (requestId !== qrRequestIdRef.current) return;
          applySnapshot(snapshot);
          if (snapshot.state !== "QR_WAIT") throw reason;
          const response = await connectionApi.getEphemeralQr(accountId);
          if (requestId !== qrRequestIdRef.current) return;
          setQrSession((current) => {
            if (!current || current.accountId !== accountId) return current;
            return {
              ...current,
              expiresAt: Date.now() + response.expiresInSeconds * 1000,
              generation: current.generation + 1,
              qrImage: response.qrImage,
            };
          });
        } catch (refreshError) {
          if (requestId === qrRequestIdRef.current)
            setQrError(errorMessage(refreshError));
        }
      } else if (requestId === qrRequestIdRef.current) {
        setQrError(errorMessage(reason));
      }
    } finally {
      if (requestId === qrRequestIdRef.current) {
        setQrLoading(false);
        setQrRefreshing(false);
      }
    }
  }

  async function showQr(account: ChannelAccount) {
    setQrSession({
      accountId: account.id,
      accountName: account.display_name,
      expiresAt: 0,
      generation: 0,
      qrImage: undefined,
    });
    setQrOpen(true);
    await refreshQr(account.id, true);
  }

  function closeQr(open: boolean) {
    setQrOpen(open);
    if (open) return;
    qrRequestIdRef.current += 1;
    setQrSession(null);
    setQrError("");
    setQrLoading(false);
    setQrRefreshing(false);
  }

  function clearExpiredQrImage() {
    setQrSession((current) =>
      current ? { ...current, qrImage: undefined } : current,
    );
  }

  async function runAccountAction(
    account: ChannelAccount,
    action: "connect" | "listen" | "reconnect" | "stop" | "logout",
  ) {
    if (busyAccountIdRef.current) return;
    busyAccountIdRef.current = account.id;
    snapshotRevisionRef.current += 1;
    setBusyAccountId(account.id);
    setError("");
    setStatusMessage("");

    try {
      if (action === "connect") {
        const snapshot = await connectionApi.startLogin(requestFor(account));
        applySnapshot(snapshot);
        if (snapshot.state === "QR_WAIT") {
          await showQr(account);
        } else {
          setStatusMessage(
            `Trạng thái ${account.display_name}: ${accountStateLabel(snapshot.state)}.`,
          );
        }
      } else if (action === "listen") {
        const snapshot = await connectionApi.startListening(
          requestFor(account),
        );
        applySnapshot(snapshot);
        setStatusMessage(`Đã cập nhật trạng thái ${account.display_name}.`);
      } else if (action === "reconnect") {
        const snapshot = await connectionApi.reconnect(requestFor(account));
        applySnapshot(snapshot);
        if (snapshot.state === "QR_WAIT") await showQr(account);
        else
          setStatusMessage(
            `Trạng thái ${account.display_name}: ${accountStateLabel(snapshot.state)}.`,
          );
      } else if (action === "stop") {
        const snapshot = await connectionApi.disconnect(requestFor(account));
        applySnapshot(snapshot);
        setStatusMessage(
          snapshot.listening
            ? "Listener vẫn đang chạy; trạng thái chưa được đánh dấu là đã dừng."
            : "Listener đã dừng.",
        );
      } else {
        await connectionApi.logoutAccount(account.id);
        applySnapshot(snapshotForLogout(account));
        setAccounts((current) =>
          current.map((item) =>
            item.id === account.id
              ? { ...item, status: "DISCONNECTED", last_heartbeat: undefined }
              : item,
          ),
        );
        setStatusMessage("Đã ngắt kết nối và xóa phiên cục bộ.");
        if (qrSession?.accountId === account.id) closeQr(false);
      }
    } catch (reason) {
      setError(errorMessage(reason));
      setStatusMessage("");
    } finally {
      busyAccountIdRef.current = "";
      setBusyAccountId("");
    }
  }

  async function createPersonalZaloTestAccount() {
    const expectedUserId = zaloUserId.trim();
    if (
      !desktop ||
      creatingPersonalAccount ||
      !/^[0-9]{1,64}$/.test(expectedUserId)
    )
      return;
    setCreatingPersonalAccount(true);
    setError("");
    setStatusMessage("");
    try {
      await connectionApi.createZaloPersonalTestAccount(
        `Zalo cá nhân thử nghiệm ${new Date().toLocaleString("vi-VN")}`,
        expectedUserId,
      );
      setZaloUserId("");
      await refreshConnections(true);
      setStatusMessage("Đã tạo tài khoản Zalo thử nghiệm cục bộ.");
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setCreatingPersonalAccount(false);
    }
  }

  return (
    <div className="space-y-6" data-testid="connections-page">
      <header className="space-y-2">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          Kết nối
        </h1>
        <p className="max-w-3xl text-sm leading-6 text-muted-foreground">
          Theo dõi trạng thái từng tài khoản cục bộ, bắt đầu listener khi cần và
          xóa phiên đăng nhập bằng một thao tác.
        </p>
      </header>

      <Alert>
        <ShieldAlert aria-hidden="true" />
        <AlertTitle>Lưu ý về quyền và mã ghép nối</AlertTitle>
        <AlertDescription>
          Chỉ kết nối tài khoản của bạn hoặc tài khoản có sự cho phép rõ ràng.
          Mã ghép nối có thời hạn; không chia sẻ ảnh chụp màn hình và không ghi
          mã vào nhật ký.
        </AlertDescription>
      </Alert>

      {!desktop ? (
        <Card>
          <CardHeader>
            <h2 className="font-medium">Cần ứng dụng desktop</h2>
            <CardDescription>
              Kết nối Telegram sử dụng Keychain trong ứng dụng macOS.
            </CardDescription>
            <div className="mt-2 grid gap-1 rounded-md border p-3">
              <p className="text-sm font-medium">
                {telegramConnectionExample.display_name}
              </p>
              <p className="text-sm text-muted-foreground">
                Dữ liệu mô phỏng ·{" "}
                {accountStateLabel(
                  snapshotForLogout(telegramConnectionExample).state,
                )}
              </p>
            </div>
          </CardHeader>
        </Card>
      ) : (
        <>
          <Card>
            <CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1">
                <h2 className="font-medium">Tài khoản cục bộ</h2>
                <CardDescription>
                  Trạng thái được làm mới tự động mỗi 5 giây; mã ghép nối không
                  được lưu vào trình duyệt.
                </CardDescription>
                <CardDescription>
                  Để thêm hoặc thay mã bot Telegram trên macOS, thoát ứng dụng,
                  chạy tệp thực thi với cờ <code>--setup-telegram</code> trong
                  Terminal, rồi mở lại ứng dụng.
                </CardDescription>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <div className="space-y-2">
                  <Label htmlFor="zalo-expected-user-id">
                    Mã người dùng Zalo thử nghiệm
                  </Label>
                  <Input
                    id="zalo-expected-user-id"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={64}
                    value={zaloUserId}
                    disabled={creatingPersonalAccount}
                    onChange={(event) => setZaloUserId(event.target.value)}
                  />
                </div>
                <Button
                  disabled={
                    creatingPersonalAccount ||
                    loading ||
                    !/^[0-9]{1,64}$/.test(zaloUserId.trim())
                  }
                  onClick={() => void createPersonalZaloTestAccount()}
                  type="button"
                  variant="outline"
                >
                  {creatingPersonalAccount
                    ? "Đang tạo tài khoản…"
                    : "Thêm tài khoản Zalo thử nghiệm"}
                </Button>
                <Button
                  disabled={refreshing || loading}
                  onClick={() => void refreshConnections(true)}
                  type="button"
                  variant="outline"
                >
                  <RefreshCw
                    aria-hidden="true"
                    className={refreshing ? "animate-spin" : ""}
                  />
                  {refreshing ? "Đang làm mới…" : "Làm mới trạng thái"}
                </Button>
              </div>
              <p className="text-xs leading-5 text-muted-foreground sm:max-w-2xl">
                Zalo cá nhân mặc định tắt. Mã người dùng dùng để đối chiếu với
                tài khoản ghép nối. Hồ sơ thử nghiệm cũ chưa có mã cần được tạo
                mới, với quyền nhóm được cấp riêng.
              </p>
              <div className="flex items-start gap-3 sm:max-w-md">
                <input
                  checked={permissionGranted}
                  className="mt-1 size-4 shrink-0 accent-primary"
                  id="connection-permission"
                  onChange={(event) =>
                    setPermissionGranted(event.target.checked)
                  }
                  type="checkbox"
                />
                <label
                  className="cursor-pointer text-sm leading-5"
                  htmlFor="connection-permission"
                >
                  Tôi xác nhận tài khoản thuộc về tôi hoặc chủ tài khoản đã cho
                  phép kết nối.
                </label>
              </div>
            </CardHeader>
          </Card>

          {error ? (
            <Alert variant="destructive">
              <AlertTitle>Không thể hoàn tất thao tác</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          {statusMessage ? (
            <p className="text-sm text-muted-foreground" role="status">
              {statusMessage}
            </p>
          ) : null}

          {loading ? (
            <div
              aria-busy="true"
              aria-label="Đang tải kết nối"
              className="space-y-3"
              role="status"
            >
              <Skeleton className="h-52" />
              <Skeleton className="h-52" />
            </div>
          ) : accounts.length === 0 ? (
            <section
              aria-live="polite"
              className="rounded-xl border border-dashed border-border bg-muted/20 p-8 text-center"
            >
              <h2 className="font-medium">Chưa có tài khoản cục bộ</h2>
              <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-muted-foreground">
                Khi tài khoản được thêm vào kho cục bộ, trạng thái kết nối và
                thao tác phiên sẽ xuất hiện tại đây.
              </p>
            </section>
          ) : (
            <div className="space-y-4">
              {accounts.map((account) => (
                <ConnectionCard
                  account={account}
                  busy={busyAccountId === account.id}
                  key={account.id}
                  logs={viewState.logs[account.id] ?? []}
                  onConnect={() => void runAccountAction(account, "connect")}
                  onLogout={() => void runAccountAction(account, "logout")}
                  onOpenQr={() => void showQr(account)}
                  onReconnect={() =>
                    void runAccountAction(account, "reconnect")
                  }
                  onStartListening={() =>
                    void runAccountAction(account, "listen")
                  }
                  onStop={() => void runAccountAction(account, "stop")}
                  permissionGranted={permissionGranted}
                  snapshot={viewState.snapshots[account.id] ?? null}
                  stateUnavailable={viewState.unavailable[account.id] ?? false}
                />
              ))}
            </div>
          )}
        </>
      )}

      <QrDialog
        error={qrError}
        loading={qrLoading}
        onExpire={clearExpiredQrImage}
        onOpenChange={closeQr}
        onRefresh={() => {
          if (qrSession) void refreshQr(qrSession.accountId);
        }}
        open={qrOpen}
        refreshing={qrRefreshing}
        session={qrSession}
      />
    </div>
  );
}
