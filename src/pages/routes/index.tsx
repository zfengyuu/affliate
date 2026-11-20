import { useEffect, useMemo, useRef, useState } from "react";
import {
  RouteMode,
  validateRouteSafety,
  type DryRunResultDto,
  type GroupPermission,
  type RouteRule,
} from "@bonbon/contracts";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { tauriClient, TauriClientError } from "@/lib/tauri-client";

type RouteDraft = {
  id?: string;
  name: string;
  mode: (typeof RouteMode)[keyof typeof RouteMode];
  sourcePermissionId: string;
  destinationPermissionId: string;
  keywordFiltersText: string;
  sendPacingSeconds: number;
  maxPostsPerHour: number;
  enabled: boolean;
  requiresApproval: boolean;
};

function emptyDraft(): RouteDraft {
  return {
    name: "",
    mode: RouteMode.CROSS_GROUP_REPUBLISH,
    sourcePermissionId: "",
    destinationPermissionId: "",
    keywordFiltersText: "",
    sendPacingSeconds: 5,
    maxPostsPerHour: 20,
    enabled: false,
    requiresApproval: true,
  };
}

function isDesktopWebView() {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function errorMessage(error: unknown) {
  return error instanceof TauriClientError
    ? error.appError.message
    : "Không thể hoàn tất thao tác. Hãy thử lại.";
}

function endpointKey(group: Pick<GroupPermission, "channel" | "group_id">) {
  return `${group.channel}\u0000${group.group_id}`;
}

function unambiguousGroups(groups: GroupPermission[]) {
  const accountsByEndpoint = new Map<string, Set<string>>();
  const firstGroupByEndpoint = new Map<string, GroupPermission>();
  for (const group of groups) {
    const key = endpointKey(group);
    const accounts = accountsByEndpoint.get(key) ?? new Set<string>();
    accounts.add(group.account_id);
    accountsByEndpoint.set(key, accounts);
    if (!firstGroupByEndpoint.has(key)) firstGroupByEndpoint.set(key, group);
  }

  return [...firstGroupByEndpoint.entries()]
    .filter(([key]) => accountsByEndpoint.get(key)?.size === 1)
    .map(([, group]) => group);
}

function sourceOptions(groups: GroupPermission[], mode: RouteDraft["mode"]) {
  return unambiguousGroups(groups).filter((group) => {
    if (!group.enabled || group.source_access_reason) return false;
    if (mode === RouteMode.IN_GROUP_REPLY)
      return group.role === "BIDIRECTIONAL";
    return group.role === "SOURCE" || group.role === "BIDIRECTIONAL";
  });
}

function destinationOptions(groups: GroupPermission[]) {
  return unambiguousGroups(groups).filter(
    (group) =>
      group.enabled &&
      (group.role === "DESTINATION" || group.role === "BIDIRECTIONAL"),
  );
}

function groupLabel(group: GroupPermission) {
  return `${group.group_name} · ${group.channel} · ${group.group_id}`;
}

function modeLabel(mode: RouteDraft["mode"]) {
  return mode === RouteMode.IN_GROUP_REPLY
    ? "Trả lời trong cùng nhóm"
    : "Đăng lại sang nhóm khác";
}

function parseKeywordFilters(value: string) {
  return value
    .split(/[\n,]/)
    .map((filter) => filter.trim())
    .filter(Boolean);
}

function findPermissionId(
  groups: GroupPermission[],
  channel: RouteRule["source_channel"],
  groupId: string,
) {
  const match = unambiguousGroups(groups).find(
    (group) => group.channel === channel && group.group_id === groupId,
  );
  return match?.id ?? "";
}

function validateDraft(draft: RouteDraft, groups: GroupPermission[]) {
  if (!draft.name.trim()) return "Nhập tên quy tắc.";
  const source = sourceOptions(groups, draft.mode).find(
    (group) => group.id === draft.sourcePermissionId,
  );
  const destination = destinationOptions(groups).find(
    (group) => group.id === draft.destinationPermissionId,
  );
  if (!source) return "Chọn nhóm nguồn đã được cấp quyền rõ ràng.";
  if (!destination) return "Chọn nhóm đích đã được cấp quyền rõ ràng.";

  const safeEndpoints = validateRouteSafety({
    sourceChannel: source.channel,
    sourceGroupId: source.group_id,
    destChannel: destination.channel,
    destGroupId: destination.group_id,
    mode: draft.mode,
  });
  if (!safeEndpoints.valid)
    return safeEndpoints.error ?? "Nguồn hoặc đích không hợp lệ.";

  const filters = parseKeywordFilters(draft.keywordFiltersText);
  if (filters.length > 100 || filters.some((filter) => filter.length > 200)) {
    return "Mỗi bộ lọc tối đa 200 ký tự và tổng cộng tối đa 100 bộ lọc.";
  }
  if (
    !Number.isInteger(draft.sendPacingSeconds) ||
    draft.sendPacingSeconds < 1 ||
    draft.sendPacingSeconds > 86_400
  ) {
    return "Khoảng cách gửi phải từ 1 đến 86400 giây.";
  }
  if (
    !Number.isInteger(draft.maxPostsPerHour) ||
    draft.maxPostsPerHour < 1 ||
    draft.maxPostsPerHour > 1_000
  ) {
    return "Giới hạn bài mỗi giờ phải từ 1 đến 1000.";
  }
  return "";
}

function resultSummary(result: DryRunResultDto) {
  if (!result.matched)
    return "Loại trừ: nội dung không đủ điều kiện cho quy tắc này.";
  if (result.would_queue) {
    return "Bao gồm: nội dung khớp; mô phỏng cho biết có thể đưa vào hàng chờ.";
  }
  return "Khớp quy tắc nhưng hiện chưa được đưa vào hàng chờ.";
}

export function RoutesPage() {
  const [desktop] = useState(isDesktopWebView);
  const [routes, setRoutes] = useState<RouteRule[]>([]);
  const [groups, setGroups] = useState<GroupPermission[]>([]);
  const [loading, setLoading] = useState(desktop);
  const [loadError, setLoadError] = useState("");
  const [retry, setRetry] = useState(0);
  const [statusMessage, setStatusMessage] = useState("");
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardStep, setWizardStep] = useState<"configure" | "review">(
    "configure",
  );
  const [draft, setDraft] = useState<RouteDraft>(emptyDraft);
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [dryRunRoute, setDryRunRoute] = useState<RouteRule | null>(null);
  const [sampleText, setSampleText] = useState("");
  const [dryRunLoading, setDryRunLoading] = useState(false);
  const [dryRunError, setDryRunError] = useState("");
  const [dryRunResult, setDryRunResult] = useState<DryRunResultDto | null>(
    null,
  );
  const dryRunRequestGenerationRef = useRef(0);

  const ambiguousEndpointCount = useMemo(() => {
    const accountsByEndpoint = new Map<string, Set<string>>();
    for (const group of groups) {
      const key = endpointKey(group);
      const accounts = accountsByEndpoint.get(key) ?? new Set<string>();
      accounts.add(group.account_id);
      accountsByEndpoint.set(key, accounts);
    }
    return [...accountsByEndpoint.values()].filter(
      (accounts) => accounts.size > 1,
    ).length;
  }, [groups]);
  const sourceGroupOptions = useMemo(
    () => sourceOptions(groups, draft.mode),
    [draft.mode, groups],
  );
  const destinationGroupOptions = useMemo(
    () => destinationOptions(groups),
    [groups],
  );
  const selectedSource = sourceGroupOptions.find(
    (group) => group.id === draft.sourcePermissionId,
  );
  const selectedDestination = destinationGroupOptions.find(
    (group) => group.id === draft.destinationPermissionId,
  );

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void Promise.all([tauriClient.listRoutes(), tauriClient.listGroups({})])
      .then(([routeResult, groupResult]) => {
        if (!active) return;
        setRoutes(routeResult);
        setGroups(groupResult);
      })
      .catch((reason: unknown) => {
        if (active) setLoadError(errorMessage(reason));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [desktop, retry]);

  function openNewWizard() {
    setDraft(emptyDraft());
    setWizardStep("configure");
    setFormError("");
    setWizardOpen(true);
  }

  function openEditWizard(route: RouteRule) {
    setDraft({
      id: route.id,
      name: route.name,
      mode: route.mode,
      sourcePermissionId: findPermissionId(
        groups,
        route.source_channel,
        route.source_group_id,
      ),
      destinationPermissionId: findPermissionId(
        groups,
        route.destination_channel,
        route.destination_group_id,
      ),
      keywordFiltersText: (route.keyword_filters ?? []).join("\n"),
      sendPacingSeconds: route.send_pacing_seconds,
      maxPostsPerHour: route.max_posts_per_hour,
      enabled: route.enabled,
      requiresApproval: route.requires_approval,
    });
    setWizardStep("configure");
    setFormError("");
    setWizardOpen(true);
  }

  function updateDraft(update: Partial<RouteDraft>) {
    setDraft((current) => ({ ...current, ...update }));
    setFormError("");
  }

  function continueToReview() {
    const validationError = validateDraft(draft, groups);
    if (validationError) {
      setFormError(validationError);
      return;
    }
    setWizardStep("review");
    setFormError("");
  }

  async function saveDraft() {
    const validationError = validateDraft(draft, groups);
    if (validationError) {
      setFormError(validationError);
      setWizardStep("configure");
      return;
    }
    if (!selectedSource || !selectedDestination) {
      setFormError("Hãy chọn nguồn và đích có quyền hợp lệ.");
      setWizardStep("configure");
      return;
    }

    setSaving(true);
    setFormError("");
    setStatusMessage("");
    try {
      const saved = await tauriClient.saveRoute({
        id: draft.id,
        name: draft.name.trim(),
        source_channel: selectedSource.channel,
        source_group_id: selectedSource.group_id,
        destination_channel: selectedDestination.channel,
        destination_group_id: selectedDestination.group_id,
        mode: draft.mode,
        enabled: draft.enabled,
        requires_approval: draft.requiresApproval,
        send_pacing_seconds: draft.sendPacingSeconds,
        max_posts_per_hour: draft.maxPostsPerHour,
        keyword_filters: parseKeywordFilters(draft.keywordFiltersText),
      });
      setRoutes((current) => {
        const withoutSaved = current.filter((route) => route.id !== saved.id);
        return [...withoutSaved, saved].sort((left, right) =>
          left.name.localeCompare(right.name, "vi"),
        );
      });
      setWizardOpen(false);
      setStatusMessage(`Đã lưu quy tắc “${saved.name}”.`);
    } catch (reason) {
      setFormError(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  }

  function openDryRun(route: RouteRule) {
    dryRunRequestGenerationRef.current += 1;
    setDryRunRoute(route);
    setSampleText("");
    setDryRunLoading(false);
    setDryRunError("");
    setDryRunResult(null);
  }

  async function runDryRun() {
    if (!dryRunRoute) return;
    if (!sampleText.trim()) {
      setDryRunError("Nhập nội dung mẫu trước khi chạy thử.");
      setDryRunResult(null);
      return;
    }
    const requestGeneration = ++dryRunRequestGenerationRef.current;
    setDryRunLoading(true);
    setDryRunError("");
    setDryRunResult(null);
    try {
      const result = await tauriClient.dryRunRoute({
        route_id: dryRunRoute.id,
        sample_text: sampleText,
      });
      if (dryRunRequestGenerationRef.current !== requestGeneration) return;
      setDryRunResult(result);
    } catch (reason) {
      if (dryRunRequestGenerationRef.current !== requestGeneration) return;
      setDryRunError(errorMessage(reason));
    } finally {
      if (dryRunRequestGenerationRef.current === requestGeneration) {
        setDryRunLoading(false);
      }
    }
  }

  return (
    <div className="space-y-6" data-testid="routes-page">
      <header className="space-y-2">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          Quy tắc chuyển tiếp
        </h1>
        <p className="max-w-3xl text-sm leading-6 text-muted-foreground">
          Chỉ chọn nhóm đã được cấp quyền rõ ràng. Quy tắc mới mặc định tắt và
          luôn được kiểm tra trước khi lưu.
        </p>
      </header>

      {!desktop ? (
        <Card>
          <CardHeader>
            <CardTitle>Cần ứng dụng desktop</CardTitle>
            <CardDescription>
              Quy tắc và quyền nhóm được đọc từ kho dữ liệu cục bộ trong Tauri;
              trang này không tạo dữ liệu mô phỏng.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <>
          {loadError ? (
            <Alert variant="destructive">
              <AlertTitle>Không thể tải quy tắc</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                <span>{loadError}</span>
                <Button
                  onClick={() => {
                    setLoading(true);
                    setLoadError("");
                    setRetry((current) => current + 1);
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
            <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <CardTitle>Danh sách quy tắc</CardTitle>
                <CardDescription>
                  Chạy thử chỉ mô phỏng kết quả; thao tác này không gửi tin hay
                  tạo hàng chờ.
                </CardDescription>
              </div>
              <Button
                disabled={loading || Boolean(loadError)}
                onClick={openNewWizard}
                type="button"
              >
                Tạo quy tắc
              </Button>
            </CardHeader>
            <CardContent>
              {loading ? (
                <div
                  aria-label="Đang tải quy tắc"
                  aria-busy="true"
                  role="status"
                >
                  <Skeleton className="h-10" />
                  <Skeleton className="mt-3 h-40" />
                </div>
              ) : loadError ? null : routes.length === 0 ? (
                <section
                  aria-live="polite"
                  className="rounded-xl border border-dashed border-border bg-muted/20 p-8 text-center"
                >
                  <h2 className="font-medium">Chưa có quy tắc</h2>
                  <p className="mt-2 text-sm text-muted-foreground">
                    Tạo quy tắc sau khi nguồn và đích đã được cấp quyền trong
                    mục Nhóm.
                  </p>
                </section>
              ) : (
                <Table aria-label="Danh sách quy tắc chuyển tiếp">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Quy tắc</TableHead>
                      <TableHead>Nguồn → đích</TableHead>
                      <TableHead>Chế độ và duyệt</TableHead>
                      <TableHead>Trạng thái</TableHead>
                      <TableHead className="text-right">Thao tác</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {routes.map((route) => (
                      <TableRow key={route.id}>
                        <TableCell className="max-w-56 whitespace-normal">
                          <p className="font-medium">{route.name}</p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {route.keyword_filters?.length
                              ? `${route.keyword_filters.length} từ khóa bắt buộc`
                              : "Không lọc từ khóa"}
                          </p>
                        </TableCell>
                        <TableCell className="max-w-80 whitespace-normal text-sm">
                          <span>
                            {route.source_channel} · {route.source_group_id}
                          </span>
                          <span
                            aria-hidden="true"
                            className="mx-2 text-muted-foreground"
                          >
                            →
                          </span>
                          <span>
                            {route.destination_channel} ·{" "}
                            {route.destination_group_id}
                          </span>
                        </TableCell>
                        <TableCell className="whitespace-normal">
                          <p className="text-sm">{modeLabel(route.mode)}</p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {route.requires_approval
                              ? "Cần duyệt"
                              : "Không cần duyệt"}
                          </p>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={route.enabled ? "default" : "outline"}
                          >
                            {route.enabled ? "Đang bật" : "Đang tắt"}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap justify-end gap-2">
                            <Button
                              aria-label={`Sửa ${route.name}`}
                              onClick={() => openEditWizard(route)}
                              size="sm"
                              type="button"
                              variant="outline"
                            >
                              Sửa
                            </Button>
                            <Button
                              aria-label={`Chạy thử ${route.name}`}
                              onClick={() => openDryRun(route)}
                              size="sm"
                              type="button"
                              variant="outline"
                            >
                              Chạy thử
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          {ambiguousEndpointCount > 0 ? (
            <Alert>
              <AlertTitle>
                Một số nhóm bị ẩn để chặn định tuyến mơ hồ
              </AlertTitle>
              <AlertDescription>
                Cùng mã nhóm xuất hiện trên nhiều tài khoản, nhưng quy tắc chỉ
                lưu kênh và mã nhóm. Chỉ nhóm có một tài khoản duy nhất mới được
                chọn.
              </AlertDescription>
            </Alert>
          ) : null}

          {groups.length > 0 &&
          sourceOptions(groups, RouteMode.CROSS_GROUP_REPUBLISH).length ===
            0 ? (
            <p className="text-sm text-muted-foreground" role="status">
              Chưa có nhóm nguồn được cấp quyền rõ ràng. Hãy cấp quyền nguồn ở
              mục Nhóm trước khi tạo quy tắc.
            </p>
          ) : null}
        </>
      )}

      <Dialog open={wizardOpen} onOpenChange={setWizardOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {draft.id ? "Chỉnh sửa quy tắc" : "Tạo quy tắc"}
            </DialogTitle>
            <DialogDescription>
              {wizardStep === "configure"
                ? "Chọn nguồn, đích và điều kiện lọc. Chỉ nhóm đã được cấp quyền mới xuất hiện."
                : "Kiểm tra cấu hình trước khi lưu. Quy tắc mới vẫn tắt trừ khi bạn bật rõ ràng."}
            </DialogDescription>
          </DialogHeader>

          {formError ? (
            <Alert variant="destructive" role="alert">
              <AlertTitle>Không thể tiếp tục</AlertTitle>
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          ) : null}

          {wizardStep === "configure" ? (
            <div className="space-y-5">
              <div className="space-y-2">
                <Label htmlFor="route-name">Tên quy tắc</Label>
                <Input
                  autoComplete="off"
                  id="route-name"
                  maxLength={200}
                  onChange={(event) =>
                    updateDraft({ name: event.target.value })
                  }
                  value={draft.name}
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="route-mode">Chế độ</Label>
                <select
                  className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                  id="route-mode"
                  onChange={(event) => {
                    const mode = event.target.value as RouteDraft["mode"];
                    if (mode === RouteMode.IN_GROUP_REPLY) {
                      const replySource = sourceOptions(groups, mode).find(
                        (group) => group.id === draft.sourcePermissionId,
                      );
                      updateDraft({
                        mode,
                        sourcePermissionId: replySource?.id ?? "",
                        destinationPermissionId: replySource?.id ?? "",
                      });
                    } else {
                      updateDraft({ mode, destinationPermissionId: "" });
                    }
                  }}
                  value={draft.mode}
                >
                  <option value={RouteMode.CROSS_GROUP_REPUBLISH}>
                    Đăng lại sang nhóm khác
                  </option>
                  <option value={RouteMode.IN_GROUP_REPLY}>
                    Trả lời trong cùng nhóm
                  </option>
                </select>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="route-source">Nhóm nguồn</Label>
                  <select
                    aria-invalid={!sourceGroupOptions.length}
                    className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60"
                    id="route-source"
                    onChange={(event) => {
                      const sourcePermissionId = event.target.value;
                      updateDraft({
                        sourcePermissionId,
                        ...(draft.mode === RouteMode.IN_GROUP_REPLY
                          ? { destinationPermissionId: sourcePermissionId }
                          : {}),
                      });
                    }}
                    value={draft.sourcePermissionId}
                  >
                    <option value="">Chọn nhóm nguồn</option>
                    {sourceGroupOptions.map((group) => (
                      <option key={group.id} value={group.id}>
                        {groupLabel(group)}
                      </option>
                    ))}
                  </select>
                  {draft.mode === RouteMode.IN_GROUP_REPLY ? (
                    <p className="text-xs text-muted-foreground">
                      Chế độ trả lời chỉ cho phép nhóm có cả quyền nguồn và
                      đích.
                    </p>
                  ) : null}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="route-destination">Nhóm đích</Label>
                  <select
                    className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60"
                    disabled={draft.mode === RouteMode.IN_GROUP_REPLY}
                    id="route-destination"
                    onChange={(event) =>
                      updateDraft({
                        destinationPermissionId: event.target.value,
                      })
                    }
                    value={draft.destinationPermissionId}
                  >
                    <option value="">
                      {draft.mode === RouteMode.IN_GROUP_REPLY
                        ? "Cùng nhóm với nguồn"
                        : "Chọn nhóm đích"}
                    </option>
                    {destinationGroupOptions.map((group) => (
                      <option key={group.id} value={group.id}>
                        {groupLabel(group)}
                      </option>
                    ))}
                  </select>
                  {draft.mode === RouteMode.IN_GROUP_REPLY ? (
                    <p className="text-xs text-muted-foreground">
                      Đích được khóa cùng nhóm nguồn theo chế độ trả lời.
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="route-filters">Từ khóa bắt buộc</Label>
                <Textarea
                  id="route-filters"
                  onChange={(event) =>
                    updateDraft({ keywordFiltersText: event.target.value })
                  }
                  placeholder="Một từ khóa mỗi dòng; để trống nếu không lọc"
                  value={draft.keywordFiltersText}
                />
                <p className="text-xs text-muted-foreground">
                  Mọi từ khóa phải xuất hiện trong nội dung mẫu. Có thể phân
                  tách bằng dấu phẩy hoặc xuống dòng.
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="route-pacing">Khoảng cách gửi (giây)</Label>
                  <Input
                    id="route-pacing"
                    max={86_400}
                    min={1}
                    onChange={(event) =>
                      updateDraft({
                        sendPacingSeconds: Number(event.target.value),
                      })
                    }
                    type="number"
                    value={draft.sendPacingSeconds}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="route-max-posts">Giới hạn bài mỗi giờ</Label>
                  <Input
                    id="route-max-posts"
                    max={1_000}
                    min={1}
                    onChange={(event) =>
                      updateDraft({
                        maxPostsPerHour: Number(event.target.value),
                      })
                    }
                    type="number"
                    value={draft.maxPostsPerHour}
                  />
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              <section
                aria-labelledby="route-review-heading"
                className="space-y-3"
              >
                <h3 className="font-medium" id="route-review-heading">
                  Kiểm tra quy tắc
                </h3>
                <dl className="grid gap-3 rounded-xl border border-border/70 bg-muted/20 p-4 sm:grid-cols-2">
                  <div>
                    <dt className="text-xs text-muted-foreground">Tên</dt>
                    <dd className="mt-1 font-medium">{draft.name.trim()}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Chế độ</dt>
                    <dd className="mt-1">{modeLabel(draft.mode)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Nguồn</dt>
                    <dd className="mt-1">
                      {selectedSource ? groupLabel(selectedSource) : "—"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Đích</dt>
                    <dd className="mt-1">
                      {selectedDestination
                        ? groupLabel(selectedDestination)
                        : "—"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      Từ khóa bắt buộc
                    </dt>
                    <dd className="mt-1">
                      {parseKeywordFilters(draft.keywordFiltersText).join(
                        ", ",
                      ) || "Không lọc"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Giới hạn</dt>
                    <dd className="mt-1">
                      {draft.sendPacingSeconds} giây · {draft.maxPostsPerHour}{" "}
                      bài/giờ
                    </dd>
                  </div>
                </dl>
              </section>

              <section className="space-y-3">
                <div className="flex items-start gap-2">
                  <input
                    checked={draft.enabled}
                    className="mt-0.5 size-4 rounded border-input accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                    id="route-enabled"
                    onChange={(event) =>
                      updateDraft({ enabled: event.target.checked })
                    }
                    type="checkbox"
                  />
                  <div>
                    <Label htmlFor="route-enabled">
                      Bật quy tắc sau khi lưu
                    </Label>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Quy tắc mới mặc định tắt. Chỉ bật khi bạn đã xác nhận rõ
                      nguồn và đích.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-2">
                  <input
                    checked={draft.requiresApproval}
                    className="mt-0.5 size-4 rounded border-input accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                    id="route-requires-approval"
                    onChange={(event) =>
                      updateDraft({ requiresApproval: event.target.checked })
                    }
                    type="checkbox"
                  />
                  <div>
                    <Label htmlFor="route-requires-approval">
                      Yêu cầu duyệt trước khi vào hàng chờ
                    </Label>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Bật chế độ duyệt để giữ nội dung chờ xác nhận của người
                      vận hành.
                    </p>
                  </div>
                </div>
              </section>
            </div>
          )}

          <DialogFooter className="flex-wrap">
            <DialogClose render={<Button type="button" variant="outline" />}>
              Hủy
            </DialogClose>
            {wizardStep === "configure" ? (
              <Button onClick={continueToReview} type="button">
                Tiếp tục xem lại
              </Button>
            ) : (
              <>
                <Button
                  onClick={() => {
                    setWizardStep("configure");
                    setFormError("");
                  }}
                  type="button"
                  variant="outline"
                >
                  Quay lại chỉnh sửa
                </Button>
                <Button
                  disabled={saving}
                  onClick={() => void saveDraft()}
                  type="button"
                >
                  {saving ? "Đang lưu…" : "Lưu quy tắc"}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={dryRunRoute !== null}
        onOpenChange={(open) => {
          if (!open) {
            dryRunRequestGenerationRef.current += 1;
            setDryRunRoute(null);
            setDryRunLoading(false);
          }
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>
              Chạy thử: {dryRunRoute?.name ?? "quy tắc"}
            </DialogTitle>
            <DialogDescription>
              Mô phỏng dùng cấu hình đã lưu; kết quả không gửi tin và không tạo
              hàng chờ.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Label htmlFor="route-sample-text">Nội dung mẫu</Label>
            <Textarea
              aria-invalid={Boolean(dryRunError)}
              id="route-sample-text"
              maxLength={4_000}
              onChange={(event) => {
                dryRunRequestGenerationRef.current += 1;
                setSampleText(event.target.value);
                setDryRunLoading(false);
                setDryRunError("");
                setDryRunResult(null);
              }}
              placeholder="Nhập tin nhắn kiểm thử"
              value={sampleText}
            />
            {dryRunError ? (
              <p className="text-sm text-destructive" role="alert">
                {dryRunError}
              </p>
            ) : null}
          </div>
          {dryRunResult ? (
            <section
              aria-live="polite"
              className="space-y-3 rounded-xl border border-border/70 bg-muted/20 p-4"
              data-testid="route-dry-run-result"
            >
              <div className="flex flex-wrap items-center gap-2">
                <Badge
                  variant={dryRunResult.matched ? "default" : "destructive"}
                >
                  {dryRunResult.matched ? "Bao gồm" : "Loại trừ"}
                </Badge>
                <p className="text-sm font-medium">
                  {resultSummary(dryRunResult)}
                </p>
              </div>
              {dryRunResult.reason ? (
                <p className="text-sm text-muted-foreground">
                  Lý do: {dryRunResult.reason}
                </p>
              ) : null}
              <p className="text-sm">
                Sẽ vào hàng chờ trong mô phỏng:{" "}
                {dryRunResult.would_queue ? "Có" : "Không"}
              </p>
              {dryRunResult.parsed_urls.length ? (
                <div className="space-y-1">
                  <h3 className="text-sm font-medium">
                    Liên kết được nhận diện
                  </h3>
                  <ul className="list-inside list-disc break-all text-sm text-muted-foreground">
                    {dryRunResult.parsed_urls.map((url, index) => (
                      <li key={`${url}-${index}`}>{url}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {dryRunResult.variant_warning ? (
                <p className="text-sm text-destructive">
                  Cảnh báo biến thể: {dryRunResult.variant_warning}
                </p>
              ) : null}
              {dryRunResult.output_caption_preview ? (
                <div className="space-y-1">
                  <h3 className="text-sm font-medium">Bản xem trước</h3>
                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-background p-3 text-sm">
                    {dryRunResult.output_caption_preview}
                  </pre>
                </div>
              ) : null}
            </section>
          ) : null}
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>
              Đóng
            </DialogClose>
            <Button
              disabled={dryRunLoading}
              onClick={() => void runDryRun()}
              type="button"
            >
              {dryRunLoading ? "Đang chạy thử…" : "Chạy thử"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
