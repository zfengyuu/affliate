import { useEffect, useRef, useState } from "react";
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
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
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
  const sourceRole = group.role === "SOURCE" || group.role === "BIDIRECTIONAL";
  return {
    role: group.role,
    enabled:
      group.role !== "UNAUTHORIZED" &&
      group.enabled &&
      !(sourceRole && group.source_access_reason),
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
      return reason
        ? "Không xác định được quyền nguồn; thao tác bị chặn."
        : null;
  }
}

function roleLabel(role: GroupRole): string {
  return roleOptions.find((option) => option.value === role)?.label ?? role;
}

function groupPermissionStatus(group: GroupPermission): {
  label: string;
  explanation: string;
  enabled: boolean;
} {
  if (group.role === "UNAUTHORIZED") {
    return {
      label: "Chưa cấp quyền",
      explanation:
        "Nhóm xuất hiện trong danh sách không đồng nghĩa với sự đồng ý. Ứng dụng chưa được phép sử dụng nhóm này.",
      enabled: false,
    };
  }

  const sourceRole = group.role === "SOURCE" || group.role === "BIDIRECTIONAL";
  const sourceReason = sourceRole
    ? sourcePermissionReasonText(group.source_access_reason)
    : null;
  if (sourceReason) {
    return {
      label: "Nguồn đang bị chặn",
      explanation: `Quyền nhận tin nguồn đang bị chặn: ${sourceReason}`,
      enabled: false,
    };
  }

  if (!group.enabled) {
    return {
      label: "Đã cấp vai trò · đang tắt",
      explanation: `Vai trò ${roleLabel(group.role)} đã lưu nhưng đang tắt. Ứng dụng không được sử dụng nhóm cho đến khi quyền được bật rõ ràng.`,
      enabled: false,
    };
  }

  return {
    label: "Đang được phép sử dụng",
    explanation: `Đã lưu quyền ${roleLabel(group.role)}. Chỉ vai trò và trạng thái được lưu rõ ràng mới cho phép ứng dụng sử dụng nhóm.`,
    enabled: true,
  };
}

type GroupDetailsDrawerProps = {
  group: GroupPermission;
  draft: PermissionDraft;
  saving: boolean;
  error: string;
  onDraftChange: (update: Partial<PermissionDraft>) => void;
  onSave: () => void;
};

function GroupDetailsDrawer({
  group,
  draft,
  saving,
  error,
  onDraftChange,
  onSave,
}: GroupDetailsDrawerProps) {
  const sourceRole = draft.role === "SOURCE" || draft.role === "BIDIRECTIONAL";
  const reasonMissing = draft.role !== "UNAUTHORIZED" && !draft.notes.trim();
  const expiryDate = draft.expiresAtLocal
    ? new Date(draft.expiresAtLocal)
    : null;
  const expiryInvalid =
    sourceRole && (!expiryDate || Number.isNaN(expiryDate.getTime()));
  const invalidEnabled = draft.role === "UNAUTHORIZED" && draft.enabled;
  const status = groupPermissionStatus(group);
  const roleId = `group-role-${group.id}`;
  const enabledId = `group-enabled-${group.id}`;
  const reasonId = `group-reason-${group.id}`;
  const expiryId = `group-expiry-${group.id}`;
  const revokeIntent =
    draft.role === "UNAUTHORIZED" &&
    (group.role !== "UNAUTHORIZED" || group.enabled);

  return (
    <Dialog>
      <DialogTrigger
        aria-label={`Chi tiết ${group.group_name}`}
        render={<Button size="sm" variant="outline" />}
      >
        Chi tiết
      </DialogTrigger>
      <DialogContent
        className="fixed inset-y-0 right-0 left-auto top-0 flex h-dvh max-h-dvh w-full max-w-xl translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none border-l border-border bg-background p-0 text-foreground shadow-xl sm:max-w-xl"
        showCloseButton={false}
      >
        <div className="shrink-0 border-b border-border p-6 pr-14">
          <DialogHeader>
            <DialogTitle>{group.group_name}</DialogTitle>
            <DialogDescription>
              {group.channel} · Mã nhóm: {group.group_id}
            </DialogDescription>
          </DialogHeader>
        </div>
        <div className="flex-1 space-y-6 overflow-y-auto p-6">
          <section aria-label="Trạng thái quyền đã lưu" className="space-y-2">
            <Badge variant={status.enabled ? "default" : "outline"}>
              {status.label}
            </Badge>
            <p className="text-sm text-muted-foreground">
              {status.explanation}
            </p>
            {group.notes?.trim() ? (
              <p className="text-sm">
                <span className="font-medium">Lý do đã lưu:</span> {group.notes}
              </p>
            ) : null}
            {group.authorized_at ? (
              <p className="text-xs text-muted-foreground">
                Vai trò được cấp lúc:{" "}
                {new Date(group.authorized_at).toLocaleString("vi-VN")}
              </p>
            ) : null}
            {group.expires_at ? (
              <p className="text-xs text-muted-foreground">
                Đồng ý nguồn hết hạn lúc:{" "}
                {new Date(group.expires_at).toLocaleString("vi-VN")}
              </p>
            ) : null}
          </section>

          {error ? (
            <Alert variant="destructive">
              <AlertTitle>Không thể lưu quyền</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}

          <section aria-label="Chỉnh sửa quyền nhóm" className="space-y-5">
            <div className="space-y-2">
              <Label htmlFor={roleId}>Vai trò</Label>
              <select
                className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
                disabled={saving}
                id={roleId}
                onChange={(event) => {
                  const role = event.target.value as GroupRole;
                  onDraftChange(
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
              <p className="text-xs text-muted-foreground">
                Chọn Nguồn để nhận tin, Đích để định tuyến tin, hoặc Hai chiều
                cho cả hai. Thay đổi chỉ có hiệu lực sau khi lưu.
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor={reasonId}>Lý do cấp quyền</Label>
              <Input
                aria-describedby={`${reasonId}-help`}
                autoComplete="off"
                disabled={draft.role === "UNAUTHORIZED" || saving}
                id={reasonId}
                maxLength={2_000}
                onChange={(event) =>
                  onDraftChange({ notes: event.target.value })
                }
                placeholder="Ví dụ: Chủ nhóm đã cho phép nhận tin khuyến mại"
                value={draft.notes}
              />
              <p
                className="text-xs text-muted-foreground"
                id={`${reasonId}-help`}
              >
                Ghi sự đồng ý đã nhận được; không nhập mật khẩu hoặc mã đăng
                nhập.
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor={expiryId}>Hạn đồng ý nguồn</Label>
              <Input
                aria-describedby={`${expiryId}-help`}
                disabled={!sourceRole || saving}
                id={expiryId}
                onChange={(event) =>
                  onDraftChange({ expiresAtLocal: event.target.value })
                }
                type="datetime-local"
                value={draft.expiresAtLocal}
              />
              <p
                className="text-xs text-muted-foreground"
                id={`${expiryId}-help`}
              >
                Vai trò Nguồn hoặc Hai chiều cần thời hạn cụ thể; không tự đặt
                hạn mặc định.
              </p>
              {expiryInvalid ? (
                <p className="text-xs text-destructive" role="status">
                  Cần đặt thời điểm hết hạn đồng ý nguồn trong tương lai.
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
                    expiryInvalid ||
                    saving
                  }
                  id={enabledId}
                  onChange={(event) =>
                    onDraftChange({ enabled: event.target.checked })
                  }
                  type="checkbox"
                />
                <Label htmlFor={enabledId}>
                  Cho phép ứng dụng sử dụng nhóm theo vai trò này
                </Label>
              </div>
              {reasonMissing ? (
                <p className="text-xs text-muted-foreground">
                  Ghi lý do trước khi bật quyền.
                </p>
              ) : null}
              {invalidEnabled ? (
                <p className="text-xs text-destructive">
                  Nhóm chưa có vai trò nên không thể được bật.
                </p>
              ) : null}
            </div>
          </section>
        </div>
        <DialogFooter className="shrink-0 border-t border-border bg-muted/30 p-4">
          <DialogClose render={<Button type="button" variant="outline" />}>
            Đóng
          </DialogClose>
          <Button
            disabled={
              saving || reasonMissing || expiryInvalid || invalidEnabled
            }
            onClick={onSave}
            type="button"
            variant={revokeIntent ? "destructive" : "default"}
          >
            {saving
              ? "Đang lưu…"
              : revokeIntent
                ? "Thu hồi quyền"
                : "Lưu quyền"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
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
  const [accountLoadError, setAccountLoadError] = useState("");
  const [groupLoadError, setGroupLoadError] = useState("");
  const [syncError, setSyncError] = useState("");
  const [permissionErrors, setPermissionErrors] = useState<
    Record<string, string>
  >({});
  const [statusMessage, setStatusMessage] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [accountRetry, setAccountRetry] = useState(0);
  const [groupRetry, setGroupRetry] = useState(0);
  const syncRequestGenerationRef = useRef(0);
  const loadingGroups =
    Boolean(selectedAccountId) && groupsAccountId !== selectedAccountId;
  const visibleGroups = groupsAccountId === selectedAccountId ? groups : [];
  const normalizedSearch = searchQuery.trim().toLocaleLowerCase("vi-VN");
  const filteredGroups = normalizedSearch
    ? visibleGroups.filter((group) =>
        [
          group.group_name,
          group.group_id,
          group.channel,
          roleLabel(group.role),
          groupPermissionStatus(group).label,
        ].some((value) =>
          value.toLocaleLowerCase("vi-VN").includes(normalizedSearch),
        ),
      )
    : visibleGroups;

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    setLoadingAccounts(true);
    setAccountLoadError("");
    void tauriClient
      .listAccounts()
      .then((result) => {
        if (!active) return;
        setAccounts(result);
        setSelectedAccountId((current) => current || result[0]?.id || "");
      })
      .catch((reason: unknown) => {
        if (active) setAccountLoadError(errorMessage(reason));
      })
      .finally(() => {
        if (active) setLoadingAccounts(false);
      });
    return () => {
      active = false;
    };
  }, [accountRetry, desktop]);

  useEffect(() => {
    if (!desktop || !selectedAccountId) return;
    let active = true;
    setGroupLoadError("");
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
        setGroupLoadError(errorMessage(reason));
      });
    return () => {
      active = false;
    };
  }, [desktop, groupRetry, selectedAccountId]);

  function changeDraft(groupId: string, update: Partial<PermissionDraft>) {
    setDrafts((current) => ({
      ...current,
      [groupId]: { ...current[groupId], ...update },
    }));
    setPermissionErrors((current) => ({ ...current, [groupId]: "" }));
  }

  async function refreshGroups() {
    if (!selectedAccountId) return;
    const accountId = selectedAccountId;
    const requestGeneration = ++syncRequestGenerationRef.current;
    setSyncing(true);
    setSyncError("");
    setStatusMessage("");
    try {
      const result = await tauriClient.syncGroups({
        account_id: accountId,
      });
      if (requestGeneration !== syncRequestGenerationRef.current) return;
      setGroupsAccountId(accountId);
      setGroups(result);
      setDrafts(
        Object.fromEntries(result.map((group) => [group.id, draftFor(group)])),
      );
      setGroupLoadError("");
      setStatusMessage(
        "Đã cập nhật danh sách nhóm: " + result.length + " nhóm.",
      );
    } catch (reason) {
      if (requestGeneration !== syncRequestGenerationRef.current) return;
      setSyncError(errorMessage(reason));
    } finally {
      if (requestGeneration === syncRequestGenerationRef.current) {
        setSyncing(false);
      }
    }
  }

  async function savePermission(group: GroupPermission) {
    const draft = drafts[group.id] ?? draftFor(group);
    const sourceRole =
      draft.role === "SOURCE" || draft.role === "BIDIRECTIONAL";
    if (draft.role !== "UNAUTHORIZED" && !draft.notes.trim()) {
      setPermissionErrors((current) => ({
        ...current,
        [group.id]:
          "Hãy ghi rõ lý do được phép sử dụng nhóm trước khi cấp quyền.",
      }));
      return;
    }
    if (sourceRole) {
      if (!draft.expiresAtLocal) {
        setPermissionErrors((current) => ({
          ...current,
          [group.id]: "Hãy đặt thời điểm hết hạn cho sự đồng ý nhận tin nguồn.",
        }));
        return;
      }
      const expiry = new Date(draft.expiresAtLocal);
      if (Number.isNaN(expiry.getTime()) || expiry.getTime() <= Date.now()) {
        setPermissionErrors((current) => ({
          ...current,
          [group.id]:
            "Thời điểm hết hạn đồng ý nguồn phải nằm trong tương lai.",
        }));
        return;
      }
    }
    if (draft.role === "UNAUTHORIZED" && draft.enabled) {
      setPermissionErrors((current) => ({
        ...current,
        [group.id]: "Hãy chọn vai trò trước khi bật quyền sử dụng nhóm.",
      }));
      return;
    }

    setSavingGroupId(group.id);
    setPermissionErrors((current) => ({ ...current, [group.id]: "" }));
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
      setStatusMessage("Đã lưu quyền cho nhóm " + updated.group_name + ".");
    } catch (reason) {
      setPermissionErrors((current) => ({
        ...current,
        [group.id]: errorMessage(reason),
      }));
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
          {syncError ? (
            <Alert variant="destructive">
              <AlertTitle>Không thể đồng bộ nhóm</AlertTitle>
              <AlertDescription>{syncError}</AlertDescription>
            </Alert>
          ) : null}
          {accountLoadError || groupLoadError ? (
            <Alert variant="destructive">
              <AlertTitle>
                {accountLoadError
                  ? "Không thể tải tài khoản"
                  : "Không thể tải danh sách nhóm"}
              </AlertTitle>
              <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                <span>{accountLoadError || groupLoadError}</span>
                <Button
                  onClick={() => {
                    if (accountLoadError) {
                      setLoadingAccounts(true);
                      setAccountRetry((current) => current + 1);
                    } else {
                      setGroupsAccountId("");
                      setGroupRetry((current) => current + 1);
                    }
                  }}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  Thử tải lại
                </Button>
              </AlertDescription>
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
                    syncRequestGenerationRef.current += 1;
                    setSyncing(false);
                    setSyncError("");
                    setGroupLoadError("");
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
              aria-label={
                loadingAccounts
                  ? "Đang tải tài khoản và danh sách nhóm"
                  : "Đang tải danh sách nhóm"
              }
              className="space-y-3"
              role="status"
            >
              <Skeleton className="h-10" />
              <Skeleton className="h-72" />
            </div>
          ) : accountLoadError || groupLoadError ? null : accounts.length ===
            0 ? (
            <section
              className="rounded-xl border border-dashed border-border bg-muted/20 p-8 text-center"
              aria-live="polite"
            >
              <h2 className="font-medium">Chưa có tài khoản</h2>
              <p className="mt-2 text-sm text-muted-foreground">
                Thêm tài khoản ở mục Kết nối trước khi đồng bộ nhóm.
              </p>
            </section>
          ) : (
            <>
              <Card>
                <CardContent className="pt-4">
                  <div className="space-y-2">
                    <Label htmlFor="groups-search">Tìm nhóm</Label>
                    <Input
                      autoComplete="off"
                      id="groups-search"
                      onChange={(event) => setSearchQuery(event.target.value)}
                      placeholder="Tên nhóm, mã nhóm hoặc vai trò"
                      type="search"
                      value={searchQuery}
                    />
                  </div>
                </CardContent>
              </Card>

              {visibleGroups.length === 0 ? (
                <section
                  className="rounded-xl border border-dashed border-border bg-muted/20 p-8 text-center"
                  aria-live="polite"
                >
                  <h2 className="font-medium">Chưa có nhóm được lưu</h2>
                  <p className="mt-2 text-sm text-muted-foreground">
                    Làm mới nhóm sau khi connector của tài khoản sẵn sàng.
                  </p>
                </section>
              ) : filteredGroups.length === 0 ? (
                <section
                  className="rounded-xl border border-dashed border-border bg-muted/20 p-8 text-center"
                  aria-live="polite"
                >
                  <h2 className="font-medium">Không tìm thấy nhóm phù hợp</h2>
                  <p className="mt-2 text-sm text-muted-foreground">
                    Thử tên nhóm, mã nhóm hoặc vai trò khác.
                  </p>
                </section>
              ) : (
                <Table aria-label="Danh sách nhóm theo tài khoản">
                  <TableCaption>
                    Nhóm được phát hiện không tự được cấp quyền; chỉ trạng thái
                    đã lưu rõ ràng mới có hiệu lực.
                  </TableCaption>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Nhóm</TableHead>
                      <TableHead>Vai trò</TableHead>
                      <TableHead>Quyền và sự đồng ý</TableHead>
                      <TableHead className="text-right">Thao tác</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredGroups.map((group) => {
                      const draft = drafts[group.id] ?? draftFor(group);
                      const status = groupPermissionStatus(group);
                      return (
                        <TableRow key={group.id}>
                          <TableCell className="max-w-64 whitespace-normal">
                            <div className="space-y-1">
                              <p className="font-medium">{group.group_name}</p>
                              <p className="text-xs text-muted-foreground">
                                {group.channel} · {group.group_id}
                              </p>
                            </div>
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline">
                              {roleLabel(group.role)}
                            </Badge>
                          </TableCell>
                          <TableCell className="min-w-64 whitespace-normal">
                            <div className="space-y-1">
                              <Badge
                                variant={status.enabled ? "default" : "outline"}
                              >
                                {status.label}
                              </Badge>
                              <p className="max-w-xl text-xs text-muted-foreground">
                                {status.explanation}
                              </p>
                            </div>
                          </TableCell>
                          <TableCell className="text-right">
                            <GroupDetailsDrawer
                              draft={draft}
                              error={permissionErrors[group.id] ?? ""}
                              group={group}
                              onDraftChange={(update) =>
                                changeDraft(group.id, update)
                              }
                              onSave={() => void savePermission(group)}
                              saving={savingGroupId === group.id}
                            />
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
