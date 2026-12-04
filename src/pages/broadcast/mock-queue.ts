import {
  createIsoUtcTimestamp,
  type GroupPermission,
  type IsoUtcTimestamp,
} from "@bonbon/contracts";

import { canBroadcastTo, type BroadcastPreview } from "./model";

type MockJobStatus = "PENDING_REVIEW" | "QUEUED" | "DUE" | "CANCELLED";

export type MockBroadcastJob = {
  id: number;
  group: GroupPermission;
  message: string;
  scheduledAt: IsoUtcTimestamp;
  status: MockJobStatus;
};

const mockPermissions = [
  {
    id: "sample-deals",
    name: "Nhóm ưu đãi mẫu",
    role: "DESTINATION",
    enabled: true,
  },
  {
    id: "sample-support",
    name: "Nhóm hỗ trợ mẫu",
    role: "BIDIRECTIONAL",
    enabled: true,
  },
  {
    id: "sample-source",
    name: "Nhóm nguồn mẫu",
    role: "SOURCE",
    enabled: true,
  },
  {
    id: "sample-disabled",
    name: "Nhóm đã tắt mẫu",
    role: "DESTINATION",
    enabled: false,
  },
  {
    id: "sample-unauthorized",
    name: "Nhóm chưa cấp quyền mẫu",
    role: "UNAUTHORIZED",
    enabled: false,
  },
] as const;

const sampleGrant = createIsoUtcTimestamp(new Date("2026-01-01T00:00:00Z"));
const sampleExpiry = createIsoUtcTimestamp(new Date("2100-01-01T00:00:00Z"));

export const mockBroadcastGroups: GroupPermission[] = mockPermissions.map(
  ({ id, name, role, enabled }) => ({
    id,
    group_id: id,
    group_name: name,
    role,
    enabled,
    channel: "MOCK",
    account_id: "sample-account-01",
    authorized_at: role === "UNAUTHORIZED" ? undefined : sampleGrant,
    notes: role === "UNAUTHORIZED" ? undefined : "Quyền mẫu để thử lập lịch.",
    expires_at: role === "BIDIRECTIONAL" ? sampleExpiry : undefined,
  }),
);

function statusAt(job: MockBroadcastJob, now: number): MockJobStatus {
  if (job.status === "QUEUED" && Date.parse(job.scheduledAt) <= now)
    return "DUE";
  return job.status;
}

export function createMockBroadcastQueue() {
  const jobs = new Map<number, MockBroadcastJob>();
  let nextId = 1;
  return {
    enqueue(
      preview: BroadcastPreview,
      confirmed: ReadonlySet<string>,
      now: number,
    ) {
      const dueAt = Date.parse(preview.scheduledAt);
      const targets = preview.targets;
      if (
        !targets.length ||
        !preview.message.trim() ||
        !Number.isFinite(dueAt) ||
        dueAt <= now ||
        confirmed.size !== targets.length ||
        targets.some(
          (target) =>
            target.channel !== "MOCK" ||
            !confirmed.has(target.id) ||
            !canBroadcastTo(target, dueAt),
        )
      ) {
        return false;
      }

      for (const target of targets) {
        const id = nextId++;
        jobs.set(id, {
          id,
          group: target,
          message: preview.message,
          scheduledAt: preview.scheduledAt,
          status: "PENDING_REVIEW",
        });
      }
      return true;
    },
    list(now: number): MockBroadcastJob[] {
      return Array.from(jobs.values(), (job) => ({
        ...job,
        status: statusAt(job, now),
      }));
    },
    approve(id: number, now: number) {
      const job = jobs.get(id);
      if (
        !job ||
        job.status !== "PENDING_REVIEW" ||
        Date.parse(job.scheduledAt) <= now
      )
        return false;
      jobs.set(id, { ...job, status: "QUEUED" });
      return true;
    },
    cancel(id: number, now: number) {
      const job = jobs.get(id);
      if (!job || !["PENDING_REVIEW", "QUEUED"].includes(statusAt(job, now)))
        return false;
      jobs.set(id, { ...job, status: "CANCELLED" });
      return true;
    },
  };
}
