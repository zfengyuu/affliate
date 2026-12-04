import {
  createIsoUtcTimestamp,
  isValidIsoUtcTimestamp,
  MAX_BROADCAST_MESSAGE_LENGTH,
  MAX_BROADCAST_TARGETS,
  type GroupPermission,
  type IsoUtcTimestamp,
} from "@bonbon/contracts";

export const BROADCAST_TIMEZONE = "Asia/Ho_Chi_Minh";

export type BroadcastPreview = {
  message: string;
  scheduledAt: IsoUtcTimestamp;
  targets: GroupPermission[];
};

type PreviewResult =
  { ok: true; preview: BroadcastPreview } | { ok: false; message: string };

export function canBroadcastTo(group: GroupPermission, at: number): boolean {
  return (
    group.enabled &&
    (group.role === "DESTINATION" || group.role === "BIDIRECTIONAL") &&
    group.authorized_at != null &&
    Date.parse(group.authorized_at) <= at &&
    Boolean(group.notes?.trim()) &&
    (group.expires_at == null
      ? group.role === "DESTINATION"
      : Date.parse(group.expires_at) > at)
  );
}

function scheduleToUtc(value: string): IsoUtcTimestamp | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const localAsUtc = value + ":00Z";
  if (!isValidIsoUtcTimestamp(localAsUtc)) return null;

  // The scheduler's supported Vietnamese timezone is UTC+07:00.
  const time = Date.parse(value + ":00+07:00");
  return Number.isFinite(time) ? createIsoUtcTimestamp(new Date(time)) : null;
}

export function makeBroadcastPreview(
  groups: readonly GroupPermission[],
  selected: ReadonlySet<string>,
  message: string,
  localTime: string,
  now: number,
): PreviewResult {
  if (!message.trim()) return { ok: false, message: "Nhập nội dung tin nhắn." };
  if (message.length > MAX_BROADCAST_MESSAGE_LENGTH) {
    return { ok: false, message: "Tin nhắn vượt giới hạn ký tự." };
  }
  if (selected.size > MAX_BROADCAST_TARGETS) {
    return {
      ok: false,
      message:
        "Mỗi lần chỉ có thể xác nhận tối đa " +
        MAX_BROADCAST_TARGETS +
        " nhóm.",
    };
  }
  if (!selected.size)
    return { ok: false, message: "Chọn ít nhất một nhóm đích." };

  const scheduledAt = scheduleToUtc(localTime);
  if (!scheduledAt || Date.parse(scheduledAt) <= now) {
    return { ok: false, message: "Chọn giờ gửi hợp lệ trong tương lai." };
  }

  const targets = groups.filter((group) => selected.has(group.id));
  if (
    targets.length !== selected.size ||
    new Set(targets.map((group) => group.id)).size !== selected.size ||
    targets.some((group) => !canBroadcastTo(group, Date.parse(scheduledAt)))
  ) {
    return {
      ok: false,
      message:
        "Có nhóm đã chọn thiếu quyền gửi tại giờ đã hẹn. Kiểm tra lại nhóm đích.",
    };
  }

  const destinations = new Set(
    targets.map((group) => JSON.stringify([group.channel, group.group_id])),
  );
  if (destinations.size !== targets.length) {
    return {
      ok: false,
      message: "Chỉ chọn một tài khoản gửi cho mỗi nhóm đích.",
    };
  }
  return { ok: true, preview: { message, scheduledAt, targets } };
}
