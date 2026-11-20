import { useEffect, useState } from "react";
import { createIsoUtcTimestamp } from "@bonbon/contracts";
import type {
  ChannelAccount,
  GroupPermission,
  GroupRole,
} from "@bonbon/contracts";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { tauriClient, TauriClientError } from "@/lib/tauri-client";

type PermissionDraft = {
  role: GroupRole;
  enabled: boolean;
  notes: string;
  expiresAtLocal: string;
};

const roleOptions: Array<{ value: GroupRole; label: string }> = [
  { value: "UNAUTHORIZED", label: "Chưa cấp quyền" },
  { value: "SOURCE", label: "Nguồn" },
  { value: "DESTINATION", label: "Đích" },
  { value: "BIDIRECTIONAL", label: "Nguồn và đích" },
];

function isDesktopWebView() {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function errorMessage(error: unknown) {
  return error instanceof TauriClientError
    ? error.message
    : "Không thể hoàn tất thao tác. Quyền đã lưu vẫn được giữ nguyên.";
}

function draftFor(group: GroupPermission): PermissionDraft {
  return {
    role: group.role,
    enabled: group.enabled,
    notes: group.notes ?? "",
    expiresAtLocal: toLocalDateTimeValue(group.expires_at),
  };
}

function toLocalDateTimeValue(value?: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}

function sourcePermissionReasonText(reason?: string | null): string | null {
  switch (reason) {
    case "ACCOUNT_MISSING":
      return "Không tìm thấy tài khoản nguồn; tin nhắn bị chặn.";
    case "CHANNEL_MISMATCH":
      return "Kênh tài khoản không khớp; tin nhắn bị chặn.";
    case "SOURCE_PERMISSION_MISSING":
      return "Chưa cấp quyền nhận tin nguồn.";
    case "SOURCE_PERMISSION_REVOKED":
      return "Quyền nhận tin nguồn đã bị thu hồi.";
    case "SOURCE_ROLE_REQUIRED":
      return "Vai trò hiện tại không cho phép nhận tin nguồn.";
    case "SOURCE_PERMISSION_DISABLED":
      return "Quyền nhận tin nguồn đang tắt.";
    case "SOURCE_EXPIRY_REQUIRED":
      return "Thiếu thời hạn đồng ý nguồn; quyền nhận tin bị chặn.";
    case "SOURCE_EXPIRY_INVALID":
      return "Thời hạn đồng ý nguồn không hợp lệ; quyền nhận tin bị chặn.";
    case "SOURCE_CONSENT_EXPIRED":
      return "Đồng ý nhận tin nguồn đã hết hạn.";
    default:
      return null;
  }
}

export function GroupsPage() {
  const [desktop] = useState(isDesktopWebView);
  const [loadingAccounts, setLoadingAccounts] = useState(desktop);
  const [accounts, setAccounts] = useState<ChannelAccount[]>([]);
  const [selectedAccountId, setSelectedAccountId] = useState("");
  const [groups, setGroups] = useState<GroupPermission[]>([]);
  const [groupsAccountId, setGroupsAccountId] = useState("");
  const [drafts, setDrafts] = useState<Record<string, PermissionDraft>>({});
  const [syncing, setSyncing] = useState(false);
  const [savingGroupId, setSavingGroupId] = useState("");
  const [error, setError] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const loadingGroups =
    Boolean(selectedAccountId) && groupsAccountId !== selectedAccountId;
  const visibleGroups = groupsAccountId === selectedAccountId ? groups : [];

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void tauriClient
      .listAccounts()
      .then((result) => {
        if (!active) return;
        setAccounts(result);
        setSelectedAccountId((current) => current || result[0]?.id || "");
      })
      .catch((reason: unknown) => {
        if (active) setError(errorMessage(reason));
      })
      .finally(() => {
        if (active) setLoadingAccounts(false);
      });
    return () => {
      active = false;
    };
  }, [desktop]);

  useEffect(() => {
    if (!desktop || !selectedAccountId) return;
    let active = true;
    void tauriClient
      .listGroups({ account_id: selectedAccountId })
      .then((result) => {
        if (!active) return;
        setGroupsAccountId(selectedAccountId);
        setGroups(result);
        setDrafts(
          Object.fromEntries(
            result.map((group) => [group.id, draftFor(group)]),
          ),
        );
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setGroupsAccountId(selectedAccountId);
        setGroups([]);
        setDrafts({});
        setError(errorMessage(reason));
      });
    return () => {
      active = false;
    };
  }, [desktop, selectedAccountId]);

  function changeDraft(groupId: string, update: Partial<PermissionDraft>) {
    setDrafts((current) => ({
      ...current,
      [groupId]: { ...current[groupId], ...update },
    }));
  }

  async function refreshGroups() {
    if (!selectedAccountId) return;
    setSyncing(true);
    setError("");
    setStatusMessage("");
    try {
      const result = await tauriClient.syncGroups({
        account_id: selectedAccountId,
      });
      setGroups(result);
      setDrafts(
        Object.fromEntries(result.map((group) => [group.id, draftFor(group)])),
      );
      setStatusMessage(`Đã cập nhật danh sách nhóm: ${result.length} nhóm.`);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSyncing(false);
    }
  }

  async function savePermission(group: GroupPermission) {
    const draft = drafts[group.id] ?? draftFor(group);
    const sourceRole =
      draft.role === "SOURCE" || draft.role === "BIDIRECTIONAL";
    if (draft.role !== "UNAUTHORIZED" && !draft.notes.trim()) {
      setError("Hãy ghi rõ lý do được phép sử dụng nhóm trước khi cấp quyền.");
      return;
    }
    if (sourceRole) {
      if (!draft.expiresAtLocal) {
        setError("Hãy đặt thời điểm hết hạn cho sự đồng ý nhận tin nguồn.");
        return;
      }
      const expiry = new Date(draft.expiresAtLocal);
      if (Number.isNaN(expiry.getTime()) || expiry.getTime() <= Date.now()) {
        setError("Thời điểm hết hạn đồng ý nguồn phải nằm trong tương lai.");
        return;
      }
    }
    if (draft.role === "UNAUTHORIZED" && draft.enabled) {
      setError("Hãy chọn vai trò trước khi bật quyền sử dụng nhóm.");
      return;
    }

    setSavingGroupId(group.id);
    setError("");
    setStatusMessage("");
    try {
      const updated = await tauriClient.setGroupPermission({
        account_id: group.account_id,
        group_id: group.group_id,
        role: draft.role,
        enabled: draft.enabled,
        notes: draft.role === "UNAUTHORIZED" ? undefined : draft.notes.trim(),
        expires_at: sourceRole
          ? createIsoUtcTimestamp(new Date(draft.expiresAtLocal))
          : undefined,
      });
      setGroups((current) =>
        current.map((item) => (item.id === updated.id ? updated : item)),
      );
      setDrafts((current) => ({ ...current, [updated.id]: draftFor(updated) }));
      setStatusMessage(`Đã lưu quyền cho nhóm ${updated.group_name}.`);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSavingGroupId("");
    }
  }

  return (
    <div className="space-y-6" data-testid="groups-page">
      <header className="space-y-2">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          Nhóm và quyền
        </h1>
        <p className="max-w-3xl text-sm leading-6 text-muted-foreground">
          Nhóm mới luôn bắt đầu chưa được cấp quyền. Chọn vai trò và ghi lý do
          rõ ràng trước khi bật sử dụng.
        </p>
      </header>

      {!desktop ? (
        <Card>
          <CardHeader>
            <h2 className="font-medium">Cần ứng dụng desktop</h2>
            <CardDescription>
              Danh sách nhóm và quyền chỉ được đọc từ cơ sở dữ liệu cục bộ trong
              Tauri. Trang này không dùng dữ liệu mẫu.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <>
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

          <Card>
            <CardContent className="flex flex-col gap-3 pt-4 sm:flex-row sm:items-end">
              <div className="min-w-0 flex-1 space-y-2">
                <Label htmlFor="group-account">Tài khoản</Label>
                <select
                  className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
                  disabled={loadingAccounts || accounts.length === 0}
                  id="group-account"
                  onChange={(event) => {
                    setError("");
                    setStatusMessage("");
                    setSelectedAccountId(event.target.value);
                  }}
                  value={selectedAccountId}
                >
                  {accounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.display_name} · {account.channel}
                    </option>
                  ))}
                </select>
              </div>
              <Button
                disabled={
                  !selectedAccountId ||
                  syncing ||
                  loadingAccounts ||
                  loadingGroups
                }
                onClick={() => void refreshGroups()}
                type="button"
                variant="outline"
              >
                {syncing ? "Đang đồng bộ…" : "Làm mới nhóm"}
              </Button>
            </CardContent>
          </Card>

          {loadingAccounts || loadingGroups ? (
            <div
              aria-busy="true"
              aria-label="Đang tải danh sách nhóm"
              className="space-y-3"
              role="status"
            >
              <Skeleton className="h-36" />
              <Skeleton className="h-36" />
            </div>
          ) : accounts.length === 0 ? (
            <section
              className="rounded-xl border border-dashed border-border bg-muted/20 p-8 text-center"
              aria-live="polite"
            >
              <h2 className="font-medium">Chưa có tài khoản</h2>
              <p className="mt-2 text-sm text-muted-foreground">
                Thêm tài khoản ở mục Kết nối trước khi đồng bộ nhóm.
              </p>
            </section>
          ) : visibleGroups.length === 0 ? (
            <section
              className="rounded-xl border border-dashed border-border bg-muted/20 p-8 text-center"
              aria-live="polite"
            >
              <h2 className="font-medium">Chưa có nhóm được lưu</h2>
              <p className="mt-2 text-sm text-muted-foreground">
                Làm mới nhóm sau khi connector của tài khoản sẵn sàng.
              </p>
            </section>
          ) : (
            <div className="space-y-3">
              {visibleGroups.map((group) => {
                const draft = drafts[group.id] ?? draftFor(group);
                const reasonMissing =
                  draft.role !== "UNAUTHORIZED" && !draft.notes.trim();
                const sourceRole =
                  draft.role === "SOURCE" || draft.role === "BIDIRECTIONAL";
                const expiryMissing = sourceRole && !draft.expiresAtLocal;
                const sourceReason = sourcePermissionReasonText(
                  group.source_access_reason,
                );
                const sourceBlocked =
                  (group.role === "SOURCE" || group.role === "BIDIRECTIONAL") &&
                  group.source_access_reason !== null &&
                  group.source_access_reason !== undefined;
                const invalidEnabled =
                  draft.role === "UNAUTHORIZED" && draft.enabled;
                const saving = savingGroupId === group.id;
                const roleId = `group-role-${group.id}`;
                const enabledId = `group-enabled-${group.id}`;
                const reasonId = `group-reason-${group.id}`;
                const expiryId = `group-expiry-${group.id}`;
                return (
                  <Card key={group.id} size="sm">
                    <CardHeader>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="font-heading text-base font-medium">
                          {group.group_name}
                        </h2>
                        <Badge
                          variant={
                            group.enabled && !sourceBlocked
                              ? "default"
                              : "outline"
                          }
                        >
                          {group.enabled && !sourceBlocked
                            ? "Đang được phép sử dụng"
                            : sourceBlocked
                              ? "Nguồn đang bị chặn"
                              : group.role === "UNAUTHORIZED"
                                ? "Chưa cấp quyền"
                                : "Đã cấp vai trò · đang tắt"}
                        </Badge>
                      </div>
                      <CardDescription>
                        {group.channel} · Mã nhóm: {group.group_id}
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <div className="grid gap-4 sm:grid-cols-2">
                        <div className="space-y-2">
                          <Label htmlFor={roleId}>Vai trò</Label>
                          <select
                            className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                            id={roleId}
                            onChange={(event) => {
                              const role = event.target.value as GroupRole;
                              changeDraft(
                                group.id,
                                role === "UNAUTHORIZED"
                                  ? {
                                      role,
                                      enabled: false,
                                      notes: "",
                                      expiresAtLocal: "",
                                    }
                                  : { role },
                              );
                            }}
                            value={draft.role}
                          >
                            {roleOptions.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor={reasonId}>Lý do cấp quyền</Label>
                          <Input
                            aria-describedby={`${reasonId}-help`}
                            autoComplete="off"
                            disabled={draft.role === "UNAUTHORIZED"}
                            id={reasonId}
                            maxLength={2_000}
                            onChange={(event) =>
                              changeDraft(group.id, {
                                notes: event.target.value,
                              })
                            }
                            placeholder="Ví dụ: Chủ nhóm đã cho phép nhận tin khuyến mại"
                            value={draft.notes}
                          />
                          <p
                            className="text-xs text-muted-foreground"
                            id={`${reasonId}-help`}
                          >
                            Ghi sự đồng ý đã nhận được; không nhập mật khẩu hoặc
                            mã đăng nhập.
                          </p>
                        </div>
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor={expiryId}>Hạn đồng ý nguồn</Label>
                        <Input
                          aria-describedby={`${expiryId}-help`}
                          disabled={!sourceRole || saving}
                          id={expiryId}
                          onChange={(event) =>
                            changeDraft(group.id, {
                              expiresAtLocal: event.target.value,
                            })
                          }
                          type="datetime-local"
                          value={draft.expiresAtLocal}
                        />
                        <p
                          className="text-xs text-muted-foreground"
                          id={`${expiryId}-help`}
                        >
                          Vai trò Nguồn hoặc Hai chiều cần thời hạn cụ thể;
                          không tự đặt hạn mặc định.
                        </p>
                        {expiryMissing ? (
                          <p className="text-xs text-destructive">
                            Cần đặt thời điểm hết hạn trong tương lai để cấp
                            quyền nguồn.
                          </p>
                        ) : null}
                      </div>
                      <div className="space-y-2">
                        <div className="flex items-start gap-2">
                          <input
                            checked={draft.enabled}
                            className="mt-0.5 size-4 rounded border-input accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed"
                            disabled={
                              draft.role === "UNAUTHORIZED" ||
                              reasonMissing ||
                              expiryMissing ||
                              saving
                            }
                            id={enabledId}
                            onChange={(event) =>
                              changeDraft(group.id, {
                                enabled: event.target.checked,
                              })
                            }
                            type="checkbox"
                          />
                          <Label htmlFor={enabledId}>
                            Cho phép ứng dụng sử dụng nhóm theo vai trò này
                          </Label>
                        </div>
                        {group.authorized_at ? (
                          <p className="text-xs text-muted-foreground">
                            Vai trò được cấp lúc:{" "}
                            {new Date(group.authorized_at).toLocaleString(
                              "vi-VN",
                            )}
                          </p>
                        ) : null}
                        {group.expires_at ? (
                          <p className="text-xs text-muted-foreground">
                            Đồng ý nguồn hết hạn lúc:{" "}
                            {new Date(group.expires_at).toLocaleString("vi-VN")}
                          </p>
                        ) : null}
                        {sourceReason ? (
                          <p className="text-xs text-destructive" role="status">
                            Nguồn bị chặn: {sourceReason}
                          </p>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-3">
                        <Button
                          disabled={
                            saving ||
                            reasonMissing ||
                            expiryMissing ||
                            invalidEnabled
                          }
                          onClick={() => void savePermission(group)}
                          type="button"
                        >
                          {saving ? "Đang lưu…" : "Lưu quyền"}
                        </Button>
                        {reasonMissing ? (
                          <span className="text-xs text-muted-foreground">
                            Cần có lý do trước khi chọn vai trò.
                          </span>
                        ) : null}
                        {expiryMissing ? (
                          <span className="text-xs text-muted-foreground">
                            Cần có thời hạn đồng ý nguồn trước khi lưu.
                          </span>
                        ) : null}
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}
