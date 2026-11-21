/**
 * End-to-End Mock Flow B: Cross-Group Review Mode & Deal Review Queue UI
 *
 * Exercises the complete offline cross-group review and publish lifecycle:
 * - Inbound deal extraction and durable queueing in PENDING_REVIEW state
 * - Full React UI rendering of QueuePage in jsdom with desktop bridge
 * - Review queue interaction: caption edit/undo, destination confirmation
 * - Explicit publish consent checkbox requirement
 * - Approval transition to durable queue
 * - Simulated dispatch to destination group via mock channel adapter
 * - Unhappy paths: skip deal & undo, future schedule lock, unauthorized source/dest, same-group reject
 */

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  AttributionStatus,
  ChannelType,
  JobStatus,
  RouteMode,
  validateRouteSafety,
  type Deal,
  type IsoUtcTimestamp,
  type Job,
} from "@bonbon/contracts";
import {
  createE2EMockAdapter,
  createSampleDeal,
  createSampleJob,
  ScenarioLogger,
  enforceZeroNetwork,
  DETERMINISTIC_TIMESTAMP,
} from "./helpers/mock-environment.ts";

const { tauriClient } = vi.hoisted(() => ({
  tauriClient: {
    listDeals: vi.fn(),
    listJobs: vi.fn(),
    updateDeal: vi.fn(),
    approveDeal: vi.fn(),
    rejectDeal: vi.fn(),
    undoSkipDeal: vi.fn(),
    scheduleDeal: vi.fn(),
    simulateMockSend: vi.fn(),
  },
}));

vi.mock("@/lib/tauri-client", () => ({
  tauriClient,
  TauriClientError: class extends Error {
    appError: { message: string };
    constructor(appError: { message: string }) {
      super(appError.message);
      this.appError = appError;
    }
  },
}));

import { QueuePage } from "@/pages/queue";

function setupDesktop() {
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    configurable: true,
    value: {},
  });
}

function paginated<T>(items: T[]) {
  return {
    items,
    total: items.length,
    limit: 100,
    offset: 0,
    has_more: false,
  };
}

describe("E2E Flow B: Cross-Group Review Mode & Queue UI", () => {
  let restoreNetwork: () => void;
  let logger: ScenarioLogger;

  beforeEach(() => {
    restoreNetwork = enforceZeroNetwork();
    setupDesktop();
    logger = new ScenarioLogger("Flow-B-Cross-Group-Review");
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    restoreNetwork();
  });

  it("happy path: reviews deal in UI, edits caption, checks consent, approves, and mock-sends to destination group", async () => {
    const user = userEvent.setup();
    const adapter = createE2EMockAdapter({ account_id: "mock-account-1" });
    await adapter.connect({ account_id: "mock-account-1", command_id: "b-conn" });

    // 1. Inbound deal in Source Group A (mock-group-deals) creates pending review job
    const deal = createSampleDeal({
      id: "deal-b-01",
      title: "Váy hoa vintage mùa hè",
      original_caption: "Bản nháp gốc có link",
      status: JobStatus.NEEDS_REVIEW,
    });
    const job = createSampleJob(deal, {
      id: "job-b-01",
      destination_group_id: "mock-group-support",
      destination_channel: ChannelType.MOCK,
      destination_account_id: "mock-account-1",
      status: JobStatus.PENDING_REVIEW,
      payload_text: "Bản nháp gốc có link",
    });

    logger.log("1_INBOUND_DEAL_QUEUED", { deal_id: deal.id, job_id: job.id, status: job.status });

    let currentDeal = { ...deal };
    let currentJob = { ...job };

    tauriClient.listDeals.mockImplementation(async () => paginated([currentDeal]));
    tauriClient.listJobs.mockImplementation(async () => paginated([currentJob]));
    tauriClient.updateDeal.mockImplementation(async (req: { id: string; edited_caption?: string }) => {
      if (req.edited_caption !== undefined) {
        currentDeal = { ...currentDeal, edited_caption: req.edited_caption };
        currentJob = { ...currentJob, payload_text: req.edited_caption };
      }
      return currentDeal;
    });
    tauriClient.approveDeal.mockImplementation(async () => {
      currentDeal = { ...currentDeal, status: JobStatus.QUEUED };
      currentJob = { ...currentJob, status: JobStatus.QUEUED };
      return { deal: currentDeal, jobs_queued: 1 };
    });
    tauriClient.simulateMockSend.mockImplementation(async () => {
      currentJob = { ...currentJob, status: JobStatus.SENT, sent_at: DETERMINISTIC_TIMESTAMP as IsoUtcTimestamp };
      await adapter.send({
        account_id: "mock-account-1",
        command_id: "send-sim-b",
        group_id: currentJob.destination_group_id,
        thread_id: `thread:MOCK:mock-account-1:${currentJob.destination_group_id}`,
        text: currentJob.payload_text,
        idempotency_key: `idemp-${currentJob.id}`,
      });
      return currentJob;
    });

    // 2. Render Queue UI
    logger.log("2_RENDER_QUEUE_UI");
    render(<QueuePage />);

    // Wait for deal to be displayed in queue
    await waitFor(() => {
      expect(screen.getAllByText("Váy hoa vintage mùa hè").length).toBeGreaterThanOrEqual(1);
    });

    // Destination preview and status
    expect(screen.getAllByText("MOCK · mock-group-support").length).toBeGreaterThanOrEqual(1);

    // 3. Edit caption and verify undo capability
    await user.click(await screen.findByRole("button", { name: "Sửa nội dung" }));
    const textarea = screen.getByRole("textbox", { name: "Chú thích gửi" });
    await user.clear(textarea);
    await user.type(textarea, "Nội dung đã sửa: Váy hoa cực đẹp!");
    await user.click(screen.getByRole("button", { name: "Lưu nội dung" }));

    await waitFor(() => {
      expect(tauriClient.updateDeal).toHaveBeenCalledWith({
        id: deal.id,
        edited_caption: "Nội dung đã sửa: Váy hoa cực đẹp!",
      });
    });

    // Undo caption edit
    await user.click(screen.getByRole("button", { name: "Hoàn tác sửa nội dung" }));
    await waitFor(() => {
      expect(tauriClient.updateDeal).toHaveBeenLastCalledWith({
        id: deal.id,
        edited_caption: "Bản nháp gốc có link",
      });
    });
    logger.log("3_CAPTION_EDIT_AND_UNDO_VERIFIED");

    // 4. Verify explicit publish consent checkbox is required
    await user.click(await screen.findByRole("button", { name: "Duyệt & xếp hàng" }));
    expect(await screen.findByRole("heading", { name: "Duyệt và đưa vào hàng chờ" })).toBeTruthy();

    const consentCheckbox = screen.getByRole("checkbox", { name: /Tôi đã xem nội dung/i });
    expect(consentCheckbox.getAttribute("aria-checked")).toBe("false");

    const confirmApproveButton = screen.getByRole("button", { name: "Đồng ý xếp hàng" });
    expect(confirmApproveButton.getAttribute("disabled")).not.toBeNull();

    // Check consent
    await user.click(consentCheckbox);
    expect(consentCheckbox.getAttribute("aria-checked")).toBe("true");
    expect(confirmApproveButton.getAttribute("disabled")).toBeNull();

    // 5. Approve deal
    await user.click(confirmApproveButton);
    await waitFor(() => {
      expect(tauriClient.approveDeal).toHaveBeenCalledWith({
        id: deal.id,
        allow_publish: true,
      });
    });
    logger.log("4_DEAL_APPROVED_TRANSACTIONALLY");

    // 6. Simulate mock dispatch
    await user.click(await screen.findByRole("button", { name: /Đang chờ/i }));
    const mockSendButton = await screen.findByRole("button", { name: "Mô phỏng gửi MOCK" });
    await user.click(mockSendButton);

    await waitFor(() => {
      expect(tauriClient.simulateMockSend).toHaveBeenCalledWith({ id: job.id });
    });

    expect(adapter.sentMessages.length).toBe(1);
    expect(adapter.sentMessages[0].group_id).toBe("mock-group-support");
    logger.log("5_MOCK_DISPATCH_COMPLETED", {
      sent_to: adapter.sentMessages[0].group_id,
      text_snippet: adapter.sentMessages[0].text.slice(0, 50),
    });
  });

  describe("unhappy paths and guardrails", () => {
    it("unhappy: skip deal transitions to rejected and undo skip restores it", async () => {
      const user = userEvent.setup();
      const deal = createSampleDeal({ id: "deal-skip-01", title: "Sản phẩm bỏ qua" });
      const job = createSampleJob(deal, { id: "job-skip-01" });
      const skippedDeal = {
        ...deal,
        status: JobStatus.SKIPPED,
        updated_at: "2026-11-21T12:05:00.000Z" as IsoUtcTimestamp,
      };

      let currentDeal = { ...deal };
      tauriClient.listDeals.mockImplementation(async () => paginated([currentDeal]));
      tauriClient.listJobs.mockImplementation(async () => paginated([job]));
      tauriClient.rejectDeal.mockResolvedValue(skippedDeal);
      tauriClient.undoSkipDeal.mockResolvedValue({
        ...deal,
        status: JobStatus.NEEDS_REVIEW,
      });

      render(<QueuePage />);
      await waitFor(() => {
        expect(screen.getAllByText("Sản phẩm bỏ qua").length).toBeGreaterThanOrEqual(1);
      });

      // Click Skip
      await user.click(await screen.findByRole("button", { name: /^Bỏ qua$/ }));
      expect(tauriClient.rejectDeal).not.toHaveBeenCalled();

      // Confirm in dialog
      await user.click(screen.getByRole("button", { name: "Bỏ qua mục này" }));
      await waitFor(() => {
        expect(tauriClient.rejectDeal).toHaveBeenCalledWith({
          id: deal.id,
        });
      });
      logger.log("DEAL_SKIPPED", { deal_id: deal.id });

      // Click Undo Skip
      await user.click(await screen.findByRole("button", { name: "Hoàn tác bỏ qua" }));
      await waitFor(() => {
        expect(tauriClient.undoSkipDeal).toHaveBeenCalledWith({
          id: deal.id,
          expected_updated_at: skippedDeal.updated_at,
        });
      });
      logger.log("DEAL_SKIP_UNDONE", { deal_id: deal.id });
    });

    it("unhappy: future scheduled job disables mock-send until due time", async () => {
      const user = userEvent.setup();
      const futureTime = "2099-01-01T05:00:00.000Z" as IsoUtcTimestamp;
      const deal = createSampleDeal({ id: "deal-future-01", status: JobStatus.QUEUED });
      const job = createSampleJob(deal, {
        id: "job-future-01",
        status: JobStatus.QUEUED,
        scheduled_at: futureTime,
        schedule_timezone: "Asia/Ho_Chi_Minh",
      });

      tauriClient.listDeals.mockImplementation(async () => paginated([deal]));
      tauriClient.listJobs.mockImplementation(async () => paginated([job]));

      render(<QueuePage />);

      // Switch to scheduled tab
      await user.click(await screen.findByRole("button", { name: /Đã lên lịch/ }));
      expect(await screen.findByText(/Đã lên lịch .* theo giờ Việt Nam/)).toBeTruthy();

      // Mock-send button is disabled/hidden
      expect(screen.queryByRole("button", { name: "Mô phỏng gửi MOCK" })).toBeNull();
      expect(tauriClient.simulateMockSend).not.toHaveBeenCalled();
      logger.log("FUTURE_SCHEDULE_LOCKED", { scheduled_at: futureTime });
    });

    it("unhappy: rejects republish plan when source group is unauthorized via contract and adapter gates", async () => {
      // 1. Contract route validation gate: empty / unmapped source group is rejected
      const contractCheck = validateRouteSafety({
        sourceChannel: ChannelType.MOCK,
        sourceGroupId: "",
        destChannel: ChannelType.MOCK,
        destGroupId: "mock-group-support",
        mode: RouteMode.CROSS_GROUP_REPUBLISH,
      });
      expect(contractCheck.valid).toBe(false);
      expect(contractCheck.error).toContain("ROUTE_GROUP_REQUIRED");

      // 2. Adapter gate: send to unauthorized destination group is rejected
      const adapter = createE2EMockAdapter();
      await adapter.connect({ account_id: "mock-account-1", command_id: "c-conn-flow-b" });
      const sendRes = await adapter.send({
        account_id: "mock-account-1",
        command_id: "c-unauth-b",
        group_id: "unauthorized-external-group-999",
        thread_id: "thread:MOCK:mock-account-1:unauthorized-external-group-999",
        text: "Tin đăng lại",
        idempotency_key: "idemp-unauth-b",
      });
      expect(sendRes.ok).toBe(false);
      if (!sendRes.ok) {
        expect(sendRes.error.code).toBe("GROUP_NOT_FOUND");
        expect(sendRes.error.message).toContain("mock group is not available");
      }
      expect(adapter.sentMessages.length).toBe(0);

      logger.log("UNAUTHORIZED_SOURCE_BLOCKED", {
        contract_valid: contractCheck.valid,
        adapter_ok: sendRes.ok,
      });
    });

    it("unhappy: rejects republish plan when destination is identical to source via contract cycle prevention", async () => {
      // Contract safety gate: prevents illegal cycle when source and destination match in CROSS_GROUP_REPUBLISH mode
      const cycleCheck = validateRouteSafety({
        sourceChannel: ChannelType.MOCK,
        sourceGroupId: "mock-group-deals",
        destChannel: ChannelType.MOCK,
        destGroupId: "mock-group-deals",
        mode: RouteMode.CROSS_GROUP_REPUBLISH,
      });

      expect(cycleCheck.valid).toBe(false);
      expect(cycleCheck.error).toContain("ROUTE_CYCLE");

      // Distinct endpoints pass validation
      const validCheck = validateRouteSafety({
        sourceChannel: ChannelType.MOCK,
        sourceGroupId: "mock-group-deals",
        destChannel: ChannelType.MOCK,
        destGroupId: "mock-group-support",
        mode: RouteMode.CROSS_GROUP_REPUBLISH,
      });
      expect(validCheck.valid).toBe(true);

      logger.log("SAME_GROUP_REPUBLISH_REJECTED", {
        cycle_error: cycleCheck.error,
        valid_passed: validCheck.valid,
      });
    });
  });
});
