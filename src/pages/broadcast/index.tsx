import { useEffect, useRef, useState } from "react";
import {
  MAX_BROADCAST_MESSAGE_LENGTH,
  MAX_BROADCAST_TARGETS,
  type BroadcastJob,
  type GroupPermission,
  type PaginatedResponse,
} from "@bonbon/contracts";
import { Link } from "react-router";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { tauriClient, TauriClientError } from "@/lib/tauri-client";

import {
  BROADCAST_TIMEZONE,
  canBroadcastTo,
  makeBroadcastPreview,
  type BroadcastPreview,
} from "./model";
import {
  createMockBroadcastQueue,
  mockBroadcastGroups,
  type MockBroadcastJob,
} from "./mock-queue";

type GroupState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; groups: GroupPermission[] };

const scheduleFormat = new Intl.DateTimeFormat("vi-VN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: BROADCAST_TIMEZONE,
});

const PAGE_SIZE = 20;
const QUEUE_REFRESH_MS = 3000;

const mockJobLabels: Record<MockBroadcastJob["status"], string> = {
  PENDING_REVIEW: "Chờ duyệt mô phỏng",
  QUEUED: "Đang chờ mô phỏng",
  DUE: "Đã đến giờ mô phỏng",
  CANCELLED: "Đã hủy",
};

const desktopJobLabels: Partial<Record<BroadcastJob["status"], string>> = {
  PENDING_REVIEW: "Chờ duyệt",
  QUEUED: "Đã lên lịch",
  SENDING: "Đang gửi",
  SENT: "Đã gửi",
  CANCELLED: "Đã hủy",
  FAILED: "Gửi thất bại",
  UNKNOWN: "Chưa rõ kết quả",
};

type JobListState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; page: PaginatedResponse<BroadcastJob> };

type QueueRow = {
  id: string | number;
  name: string;
  message: string;
  scheduledAt: string;
  label: string;
  canApprove: boolean;
  canCancel: boolean;
};

function appErrorMessage(error: unknown, fallback: string) {
  return error instanceof TauriClientError ? error.appError.message : fallback;
}

function formatSchedule(value: string) {
  return scheduleFormat.format(new Date(value));
}

function withSelection(
  selection: ReadonlySet<string>,
  id: string,
  checked: boolean,
) {
  const next = new Set(selection);
  if (checked) next.add(id);
  else next.delete(id);
  return next;
}

function groupDetails(group: GroupPermission) {
  return group.channel + " · " + group.account_id;
}

export function BroadcastPage() {
  const desktop =
    typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  const demo = import.meta.env.DEV && !desktop;
  const [groupState, setGroupState] = useState<GroupState>(() =>
    desktop
      ? { status: "loading" }
      : { status: "ready", groups: demo ? mockBroadcastGroups : [] },
  );
  const [groupRequest, setGroupRequest] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [message, setMessage] = useState("");
  const [localTime, setLocalTime] = useState("");
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());
  const [preview, setPreview] = useState<
    (BroadcastPreview & { requestId: string }) | null
  >(null);
  const [dialogError, setDialogError] = useState("");
  const [busy, setBusy] = useState(false);
  const [desktopJobs, setDesktopJobs] = useState<JobListState>({
    status: "loading",
  });
  const [jobOffset, setJobOffset] = useState(0);
  const [jobRequest, setJobRequest] = useState(0);
  const [confirmed, setConfirmed] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [mockQueue] = useState(createMockBroadcastQueue);
  const messageInput = useRef<HTMLTextAreaElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void tauriClient.listGroups({}).then(
      (groups) => {
        if (active) {
          setGroupState({ status: "ready", groups });
          setNow(Date.now());
        }
      },
      (error: unknown) => {
        if (!active) return;
        setGroupState({
          status: "error",
          message: appErrorMessage(
            error,
            "Không thể tải quyền nhóm. Hãy thử lại.",
          ),
        });
      },
    );
    return () => {
      active = false;
    };
  }, [desktop, groupRequest]);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    let timer: number | undefined;
    async function refresh() {
      try {
        const page = await tauriClient.listBroadcastJobs({
          limit: PAGE_SIZE,
          offset: jobOffset,
        });
        if (active) {
          setDesktopJobs({ status: "ready", page });
          setNow(Date.now());
        }
      } catch (error) {
        if (active) {
          setDesktopJobs({
            status: "error",
            message: appErrorMessage(
              error,
              "Không thể tải lịch gửi. Hãy thử lại.",
            ),
          });
        }
      } finally {
        if (active)
          timer = window.setTimeout(() => void refresh(), QUEUE_REFRESH_MS);
      }
    }
    void refresh();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [desktop, jobOffset, jobRequest]);

  const allConfirmed =
    preview?.targets.every((target) => confirmed.has(target.id)) ?? false;
  const groups = groupState.status === "ready" ? groupState.groups : [];
  const options = groups.filter((group) => canBroadcastTo(group, now));
  const selectedCount = options.filter((group) =>
    selection.has(group.id),
  ).length;
  const mockJobs = demo ? mockQueue.list(now) : [];
  const desktopPage = desktopJobs.status === "ready" ? desktopJobs.page : null;
  const rows: QueueRow[] = demo
    ? mockJobs.map((job) => ({
        id: job.id,
        name: job.group.group_name,
        message: job.message,
        scheduledAt: job.scheduledAt,
        label: mockJobLabels[job.status],
        canApprove:
          job.status === "PENDING_REVIEW" && Date.parse(job.scheduledAt) > now,
        canCancel: job.status === "PENDING_REVIEW" || job.status === "QUEUED",
      }))
    : (desktopPage?.items ?? []).map((job) => ({
        id: job.id,
        name:
          groups.find((group) => group.id === job.broadcast_permission_id)
            ?.group_name ?? job.destination_group_id,
        message: job.payload_text,
        scheduledAt: job.scheduled_at,
        label: desktopJobLabels[job.status] ?? job.status,
        canApprove:
          job.status === "PENDING_REVIEW" && Date.parse(job.scheduled_at) > now,
        canCancel: job.status === "PENDING_REVIEW" || job.status === "QUEUED",
      }));
  const nextDueAt = mockJobs.reduce(
    (soonest, job) =>
      job.status === "QUEUED"
        ? Math.min(soonest, Date.parse(job.scheduledAt))
        : soonest,
    Infinity,
  );

  useEffect(() => {
    if (!Number.isFinite(nextDueAt)) return;
    const timeout = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(2_147_000_000, Math.max(0, nextDueAt - now)),
    );
    return () => window.clearTimeout(timeout);
  }, [nextDueAt, now]);

  function refreshGroups() {
    setGroupState({ status: "loading" });
    setSelection(new Set());
    setPreview(null);
    setError("");
    setGroupRequest((request) => request + 1);
  }

  function openPreview() {
    setNotice("");
    const checkedAt = Date.now();
    const result = makeBroadcastPreview(
      groups,
      selection,
      message,
      localTime,
      checkedAt,
    );
    setNow(checkedAt);
    if (!result.ok) {
      setError(result.message);
      return;
    }

    setError("");
    setConfirmed(new Set());
    setDialogError("");
    setPreview({ ...result.preview, requestId: crypto.randomUUID() });
  }

  async function savePreview() {
    if (!preview || busy || !allConfirmed) return;
    const savedAt = Date.now();
    setBusy(true);
    setDialogError("");
    try {
      if (demo) {
        if (!mockQueue.enqueue(preview, confirmed, savedAt)) {
          setDialogError(
            "Chưa thể lưu lịch mô phỏng. Kiểm tra lại giờ và nhóm đích.",
          );
          return;
        }
      } else if (desktop) {
        await tauriClient.createBroadcast({
          id: preview.requestId,
          message: preview.message,
          scheduled_at: preview.scheduledAt,
          schedule_timezone: BROADCAST_TIMEZONE,
          confirmed_targets: preview.targets.map((target) => ({
            permission_id: target.id,
            channel: target.channel,
            account_id: target.account_id,
            group_id: target.group_id,
          })),
        });
        setJobOffset(0);
        setJobRequest((request) => request + 1);
      } else {
        return;
      }

      setPreview(null);
      setSelection(new Set());
      setConfirmed(new Set());
      setNow(savedAt);
      setNotice(
        "Đã lưu lịch chờ duyệt cho " + preview.targets.length + " nhóm.",
      );
    } catch (error) {
      setDialogError(
        appErrorMessage(error, "Không thể lưu lịch gửi. Hãy thử lại."),
      );
    } finally {
      setBusy(false);
    }
  }

  async function updateJob(
    job: QueueRow,
    action: "approve" | "cancel",
    updatedAt: number,
  ) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (typeof job.id === "number" && demo) {
        if (!mockQueue[action](job.id, updatedAt)) {
          setError("Lịch mô phỏng đã đổi trạng thái. Hãy kiểm tra lại.");
          return;
        }
      } else if (typeof job.id === "string" && desktop) {
        if (action === "approve") {
          await tauriClient.approveBroadcastJob({
            id: job.id,
            allow_publish: true,
          });
        } else {
          await tauriClient.cancelBroadcastJob({ id: job.id });
        }
      } else {
        return;
      }
      setNotice(
        (action === "approve" ? "Đã duyệt lịch cho " : "Đã hủy lịch cho ") +
          job.name +
          ".",
      );
    } catch (error) {
      setError(
        appErrorMessage(
          error,
          "Lịch đã thay đổi hoặc chưa cập nhật được. Hãy thử lại.",
        ),
      );
    } finally {
      setNow(updatedAt);
      if (desktop) setJobRequest((request) => request + 1);
      setBusy(false);
    }
  }

  function changeJobPage(offset: number) {
    setDesktopJobs({ status: "loading" });
    setJobOffset(offset);
  }

  return (
    <section className="flex flex-col gap-5" data-testid="broadcast-page">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">Gửi theo nhóm</h1>
        <p className="text-sm text-muted-foreground">
          Soạn tin, chọn từng nhóm đích và xem lại nội dung trước khi lập lịch.
        </p>
      </header>

      <Alert>
        <AlertTitle>
          {demo
            ? "Chế độ mô phỏng"
            : desktop
              ? "Duyệt lịch theo từng nhóm"
              : "Cần ứng dụng desktop"}
        </AlertTitle>
        <AlertDescription>
          {demo
            ? "Các nhóm và lịch gửi là dữ liệu mẫu. Lịch chỉ tồn tại trong phiên mô phỏng này."
            : desktop
              ? "Lịch mới chờ duyệt. Hàng đợi chỉ gửi khi chế độ gửi đang bật và tài khoản đã kết nối."
              : "Mở ứng dụng desktop để tải danh sách nhóm được cấp quyền."}
        </AlertDescription>
      </Alert>

      {(desktop || demo) && (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Nội dung và lịch gửi</CardTitle>
              </CardHeader>
              <CardContent>
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="broadcast-message">
                      Tin nhắn
                    </FieldLabel>
                    <Textarea
                      ref={messageInput}
                      id="broadcast-message"
                      rows={5}
                      maxLength={MAX_BROADCAST_MESSAGE_LENGTH}
                      value={message}
                      onChange={(event) => {
                        setMessage(event.currentTarget.value);
                        setError("");
                      }}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="broadcast-schedule">
                      Giờ gửi
                    </FieldLabel>
                    <Input
                      id="broadcast-schedule"
                      type="datetime-local"
                      aria-describedby="broadcast-timezone"
                      value={localTime}
                      onChange={(event) => {
                        setLocalTime(event.currentTarget.value);
                        setError("");
                      }}
                    />
                    <FieldDescription id="broadcast-timezone">
                      Giờ Việt Nam (UTC+7)
                    </FieldDescription>
                  </Field>
                </FieldGroup>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Nhóm đích</CardTitle>
                <CardDescription role="status" aria-live="polite">
                  Đã chọn {selectedCount} nhóm · tối đa {MAX_BROADCAST_TARGETS}
                </CardDescription>
              </CardHeader>
              <CardContent>
                {groupState.status === "loading" && (
                  <div role="status" className="flex flex-col gap-2">
                    Đang tải quyền nhóm…
                    <Skeleton className="h-8" />
                  </div>
                )}
                {groupState.status === "error" && (
                  <div className="flex flex-col items-start gap-3">
                    <Alert variant="destructive">
                      <AlertDescription>{groupState.message}</AlertDescription>
                    </Alert>
                    <Button variant="outline" onClick={refreshGroups}>
                      Thử lại
                    </Button>
                  </div>
                )}
                {groupState.status === "ready" && (
                  <div className="flex flex-col items-start gap-3">
                    {options.length ? (
                      <FieldSet>
                        <FieldLegend variant="label">
                          Nhóm có quyền gửi
                        </FieldLegend>
                        {options.map((group) => (
                          <Field key={group.id} orientation="horizontal">
                            <Checkbox
                              aria-label={
                                group.group_name + " · " + groupDetails(group)
                              }
                              checked={selection.has(group.id)}
                              disabled={
                                selectedCount >= MAX_BROADCAST_TARGETS &&
                                !selection.has(group.id)
                              }
                              onCheckedChange={(checked) => {
                                setSelection((current) =>
                                  withSelection(current, group.id, checked),
                                );
                                setError("");
                              }}
                            />
                            <div className="min-w-0">
                              <p className="break-words font-medium">
                                {group.group_name}
                              </p>
                              <p className="break-words text-xs text-muted-foreground">
                                {groupDetails(group)}
                              </p>
                            </div>
                          </Field>
                        ))}
                      </FieldSet>
                    ) : (
                      <p className="text-sm text-muted-foreground">
                        Chưa có nhóm được cấp quyền gửi.
                      </p>
                    )}
                    {desktop && (
                      <Link
                        className={buttonVariants({ variant: "outline" })}
                        to="/groups"
                      >
                        Quản lý quyền nhóm
                      </Link>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {notice && (
            <p role="status" className="text-sm">
              {notice}
            </p>
          )}
          <div>
            <Button
              ref={previewButton}
              disabled={
                busy ||
                groupState.status !== "ready" ||
                selectedCount === 0 ||
                !message.trim() ||
                !localTime
              }
              onClick={openPreview}
            >
              Xem trước cho {selectedCount} nhóm
            </Button>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>
                {demo ? "Lịch mô phỏng" : "Lịch gửi theo nhóm"}
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {desktop && desktopJobs.status === "loading" && (
                <div role="status">Đang tải lịch gửi…</div>
              )}
              {desktop && desktopJobs.status === "error" && (
                <Alert variant="destructive">
                  <AlertDescription>{desktopJobs.message}</AlertDescription>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setJobRequest((request) => request + 1)}
                  >
                    Tải lại lịch
                  </Button>
                </Alert>
              )}
              {!rows.length && (demo || desktopJobs.status === "ready") && (
                <p className="text-sm text-muted-foreground">
                  Chưa có lịch gửi.
                </p>
              )}
              <ul className="divide-y">
                {rows.map((job) => (
                  <li
                    key={job.id}
                    className="flex flex-wrap items-start justify-between gap-2 py-2"
                  >
                    <div className="min-w-0">
                      <p className="break-words font-medium">{job.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {formatSchedule(job.scheduledAt)}
                      </p>
                      <p className="whitespace-pre-wrap break-words">
                        {job.message}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline">{job.label}</Badge>
                      {job.canApprove && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          onClick={() =>
                            void updateJob(job, "approve", Date.now())
                          }
                        >
                          Duyệt lịch {job.name}
                        </Button>
                      )}
                      {job.canCancel && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          onClick={() =>
                            void updateJob(job, "cancel", Date.now())
                          }
                        >
                          Hủy lịch {job.name}
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
              {desktopPage && (jobOffset > 0 || desktopPage.has_more) && (
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    disabled={busy || jobOffset === 0}
                    onClick={() => changeJobPage(jobOffset - PAGE_SIZE)}
                  >
                    Trang trước
                  </Button>
                  <Button
                    variant="outline"
                    disabled={busy || !desktopPage.has_more}
                    onClick={() => changeJobPage(jobOffset + PAGE_SIZE)}
                  >
                    Trang sau
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}

      <Dialog
        open={preview !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setPreview(null);
        }}
      >
        {preview && (
          <DialogContent
            className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-lg"
            showCloseButton={false}
            finalFocus={() =>
              previewButton.current?.disabled
                ? messageInput.current
                : previewButton.current
            }
          >
            <DialogHeader>
              <DialogTitle>
                Xem trước cho {preview.targets.length} nhóm
              </DialogTitle>
              <DialogDescription>
                {formatSchedule(preview.scheduledAt)} · Giờ Việt Nam. Xác nhận
                từng nhóm để lưu lịch chờ duyệt.
              </DialogDescription>
            </DialogHeader>
            <ul className="flex min-w-0 flex-col gap-3 overflow-y-auto">
              {preview.targets.map((group) => (
                <li key={group.id} className="min-w-0 rounded-lg border p-3">
                  <div className="flex items-start gap-2">
                    <Checkbox
                      aria-label={
                        "Xác nhận " +
                        group.group_name +
                        " · " +
                        groupDetails(group)
                      }
                      checked={confirmed.has(group.id)}
                      disabled={busy}
                      onCheckedChange={(checked) =>
                        setConfirmed((current) =>
                          withSelection(current, group.id, checked),
                        )
                      }
                    />
                    <div className="min-w-0">
                      <strong className="break-words">
                        {group.group_name}
                      </strong>
                      <p className="break-words text-xs text-muted-foreground">
                        {groupDetails(group)}
                      </p>
                    </div>
                  </div>
                  <p className="mt-2 whitespace-pre-wrap break-words">
                    {preview.message}
                  </p>
                </li>
              ))}
            </ul>
            <DialogFooter className="flex-wrap">
              {dialogError && (
                <Alert variant="destructive">
                  <AlertDescription>{dialogError}</AlertDescription>
                </Alert>
              )}
              <DialogClose
                render={<Button variant="outline" disabled={busy} />}
              >
                Quay lại chỉnh sửa
              </DialogClose>
              <Button
                disabled={busy || !allConfirmed}
                onClick={() => void savePreview()}
              >
                {demo ? "Lưu lịch mô phỏng" : "Lưu lịch chờ duyệt"}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </section>
  );
}
