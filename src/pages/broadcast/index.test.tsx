import type { BroadcastJob } from "@bonbon/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { tauriClient } from "@/lib/tauri-client";

import { BroadcastPage } from "./index";
import { createMockBroadcastQueue, mockBroadcastGroups } from "./mock-queue";
import { canBroadcastTo, makeBroadcastPreview } from "./model";

const scheduledLocal = "2099-05-01T19:00";
const message = "Tin mẫu https://example.invalid/item";
const groupA = mockBroadcastGroups[0];
const groupB = mockBroadcastGroups[1];
const eligibleA = /Nhóm ưu đãi mẫu/;
const eligibleB = /Nhóm hỗ trợ mẫu/;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function renderPage() {
  return render(
    <MemoryRouter>
      <BroadcastPage />
    </MemoryRouter>,
  );
}

function fillDraft() {
  fireEvent.change(screen.getByLabelText("Tin nhắn"), {
    target: { value: message },
  });
  fireEvent.change(screen.getByLabelText("Giờ gửi"), {
    target: { value: scheduledLocal },
  });
}

function desktopFixtures() {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  vi.spyOn(tauriClient, "listGroups").mockResolvedValue(mockBroadcastGroups);
  let jobs: BroadcastJob[] = [];
  vi.spyOn(tauriClient, "listBroadcastJobs").mockImplementation(async () => ({
    items: jobs,
    offset: 0,
    limit: 20,
    total: jobs.length,
    has_more: false,
  }));
  const create = vi
    .spyOn(tauriClient, "createBroadcast")
    .mockImplementation(async (request) => {
      jobs = request.confirmed_targets.map((target, index) => ({
        id: "mock-job-" + index,
        broadcast_id: request.id,
        broadcast_permission_id: target.permission_id,
        destination_account_id: target.account_id,
        destination_channel: target.channel,
        destination_group_id: target.group_id,
        status: "PENDING_REVIEW",
        payload_text: request.message,
        scheduled_at: request.scheduled_at,
        schedule_timezone: request.schedule_timezone,
        attempts: 0,
        created_at: request.scheduled_at,
        updated_at: request.scheduled_at,
      }));
      return jobs;
    });
  const approve = vi
    .spyOn(tauriClient, "approveBroadcastJob")
    .mockImplementation(async () => {
      const job: BroadcastJob = { ...jobs[0], status: "QUEUED" };
      jobs = [job];
      return job;
    });
  const cancel = vi
    .spyOn(tauriClient, "cancelBroadcastJob")
    .mockImplementation(async () => {
      jobs = [{ ...jobs[0], status: "SENDING" }];
      throw new Error("Lease won before cancellation");
    });
  return { create, approve, cancel };
}

describe("broadcast composer", () => {
  it("previews only selected authorized groups and requires a separate confirmation for each", async () => {
    const user = userEvent.setup();
    const create = vi.spyOn(tauriClient, "createBroadcast");
    renderPage();

    expect(screen.getByText("Chế độ mô phỏng")).toBeTruthy();
    expect(
      screen.queryByRole("checkbox", { name: /Nhóm nguồn mẫu/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("checkbox", { name: /Nhóm đã tắt mẫu/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("checkbox", { name: /Nhóm chưa cấp quyền mẫu/ }),
    ).toBeNull();
    fillDraft();
    await user.click(screen.getByRole("checkbox", { name: eligibleA }));
    await user.click(screen.getByRole("checkbox", { name: eligibleB }));
    await user.click(
      screen.getByRole("button", { name: "Xem trước cho 2 nhóm" }),
    );

    const dialog = await screen.findByRole("dialog", {
      name: "Xem trước cho 2 nhóm",
    });
    expect(within(dialog).getAllByText(message)).toHaveLength(2);
    const save = within(dialog).getByRole<HTMLButtonElement>("button", {
      name: "Lưu lịch mô phỏng",
    });
    expect(save.disabled).toBe(true);
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: /Xác nhận Nhóm ưu đãi mẫu/,
      }),
    );
    expect(save.disabled).toBe(true);
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: /Xác nhận Nhóm hỗ trợ mẫu/,
      }),
    );
    await user.click(save);
    expect(
      await screen.findByText("Đã lưu lịch chờ duyệt cho 2 nhóm."),
    ).toBeTruthy();
    expect(screen.getAllByText("Chờ duyệt mô phỏng")).toHaveLength(2);
    expect(create).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("button", { name: "Hủy lịch Nhóm ưu đãi mẫu" }),
    );
    expect(screen.getByText("Đã hủy")).toBeTruthy();
    expect(screen.getAllByText("Chờ duyệt mô phỏng")).toHaveLength(1);
  });

  it("uses typed desktop queue calls for one selected target and refreshes after a lost cancellation race", async () => {
    const { create, approve, cancel } = desktopFixtures();
    const user = userEvent.setup();
    renderPage();

    fillDraft();
    await user.click(await screen.findByRole("checkbox", { name: eligibleB }));
    const permissionsLink = screen.getByRole("link", {
      name: "Quản lý quyền nhóm",
    });
    expect(permissionsLink.getAttribute("href")).toBe("/groups");
    expect(permissionsLink.hasAttribute("type")).toBe(false);
    await user.click(
      screen.getByRole("button", { name: "Xem trước cho 1 nhóm" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByText(groupA.group_name)).toBeNull();
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: /Xác nhận Nhóm hỗ trợ mẫu/,
      }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Lưu lịch chờ duyệt" }),
    );
    await waitFor(() => {
      expect(create).toHaveBeenCalledWith({
        id: expect.any(String),
        message,
        scheduled_at: "2099-05-01T12:00:00.000Z",
        schedule_timezone: "Asia/Ho_Chi_Minh",
        confirmed_targets: [
          {
            permission_id: groupB.id,
            channel: groupB.channel,
            account_id: groupB.account_id,
            group_id: groupB.group_id,
          },
        ],
      });
    });

    await user.click(
      await screen.findByRole("button", { name: "Duyệt lịch Nhóm hỗ trợ mẫu" }),
    );
    expect(approve).toHaveBeenCalledWith({
      id: "mock-job-0",
      allow_publish: true,
    });
    expect(await screen.findByText("Đã lên lịch")).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: "Hủy lịch Nhóm hỗ trợ mẫu" }),
    );
    expect(cancel).toHaveBeenCalledWith({ id: "mock-job-0" });
    expect(await screen.findByText("Đang gửi")).toBeTruthy();
    expect(screen.queryByText("Đã hủy")).toBeNull();
    expect(screen.queryByRole("button", { name: /Hủy lịch/ })).toBeNull();
  });

  it("shows an unavailable state in a production browser without creating a synthetic queue", () => {
    vi.stubEnv("DEV", false);
    const list = vi.spyOn(tauriClient, "listBroadcastJobs");
    renderPage();

    expect(screen.getByText("Cần ứng dụng desktop")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByText("Chế độ mô phỏng")).toBeNull();
    expect(list).not.toHaveBeenCalled();
  });
});

describe("broadcast validation", () => {
  it("rejects missing, disabled and expired authorizations and impossible calendar dates", () => {
    const now = Date.parse("2099-05-01T11:00:00Z");
    for (const target of mockBroadcastGroups.slice(2)) {
      expect(canBroadcastTo(target, now)).toBe(false);
      expect(
        makeBroadcastPreview(
          mockBroadcastGroups,
          new Set([target.id]),
          message,
          scheduledLocal,
          now,
        ).ok,
      ).toBe(false);
    }
    for (const target of [
      { ...groupA, authorized_at: undefined },
      { ...groupA, notes: " \t " },
      { ...groupB, expires_at: undefined },
    ]) {
      expect(canBroadcastTo(target, now)).toBe(false);
    }

    const expired = {
      ...groupA,
      expires_at: "2099-05-01T11:59:00Z" as BroadcastJob["scheduled_at"],
    };
    expect(
      makeBroadcastPreview(
        [expired],
        new Set([expired.id]),
        message,
        scheduledLocal,
        now,
      ).ok,
    ).toBe(false);
    expect(
      makeBroadcastPreview(
        [groupA],
        new Set([groupA.id]),
        message,
        "2099-02-29T19:00",
        now,
      ).ok,
    ).toBe(false);
  });

  it("permits cancellation before the mock delivery boundary and refuses it at or after that boundary", () => {
    const due = Date.parse("2099-05-01T12:00:00Z");
    const selected = new Set([groupA.id]);
    const result = makeBroadcastPreview(
      mockBroadcastGroups,
      selected,
      message,
      scheduledLocal,
      due - 60_000,
    );
    if (!result.ok) throw new Error(result.message);

    const queue = createMockBroadcastQueue();
    expect(queue.enqueue(result.preview, new Set(), due - 60_000)).toBe(false);
    expect(queue.enqueue(result.preview, selected, due - 60_000)).toBe(true);
    const [cancelled] = queue.list(due - 60_000);
    expect(cancelled.status).toBe("PENDING_REVIEW");
    expect(queue.approve(cancelled.id, due - 30_000)).toBe(true);
    expect(queue.cancel(cancelled.id, due - 1)).toBe(true);
    expect(queue.list(due)[0].status).toBe("CANCELLED");

    expect(queue.enqueue(result.preview, selected, due - 60_000)).toBe(true);
    const [, dueJob] = queue.list(due - 60_000);
    expect(queue.approve(dueJob.id, due - 30_000)).toBe(true);
    expect(queue.cancel(dueJob.id, due)).toBe(false);
    expect(queue.list(due)[1].status).toBe("DUE");
    expect(queue.list(due).every((job) => job.group.id === groupA.id)).toBe(
      true,
    );
  });
});
