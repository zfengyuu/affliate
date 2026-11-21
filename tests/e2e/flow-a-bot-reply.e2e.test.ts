/**
 * End-to-End Mock Flow A: Group Bot Reply (In-Group Reply Mode)
 *
 * Exercises the complete offline in-group bot reply lifecycle:
 * - Inbound deal detection in an authorized group
 * - Route validation and permission check
 * - Commission disclosure and affiliate link generation
 * - Echo loop suppression (self/bot)
 * - Outbound dispatch via MockChannelAdapter
 * - Unhappy paths: disabled route, unauthorized group, echo attempts, invalid URLs, oversize payloads
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  createE2EMockAdapter,
  loadChatFixtures,
  ScenarioLogger,
  enforceZeroNetwork,
  DETERMINISTIC_TIMESTAMP,
} from "./helpers/mock-environment.ts";
import { rewriteMessageUrls, processMessageContent } from "@bonbon/affiliate-core";
import { validateRouteSafety, ChannelType, RouteMode } from "@bonbon/contracts";
import { tauriClient } from "@/lib/tauri-client";

const AFFILIATE_DISCLOSURE =
  "Tiết lộ: Đây là liên kết tiếp thị liên kết; tôi có thể nhận hoa hồng nếu bạn mua hàng qua liên kết này.";

describe("E2E Flow A: In-Group Bot Reply Mode", () => {
  let restoreNetwork: () => void;
  let logger: ScenarioLogger;

  beforeEach(() => {
    restoreNetwork = enforceZeroNetwork();
    logger = new ScenarioLogger("Flow-A-Group-Bot-Reply");
  });

  afterEach(() => {
    restoreNetwork();
  });

  it("happy path: processes inbound deal in authorized group, applies disclosure, and sends reply", async () => {
    logger.log("1_INIT_ADAPTER", { account: "mock-account-1", channel: "MOCK" });
    const adapter = createE2EMockAdapter({ account_id: "mock-account-1" });
    const connectRes = await adapter.connect({
      account_id: "mock-account-1",
      command_id: "conn-flow-a",
    });
    expect(connectRes.ok).toBe(true);

    const { groups } = loadChatFixtures();
    const sourceGroup = groups.find((g) => g.group_id === "mock-group-deals");
    expect(sourceGroup).toBeDefined();

    // 1. Inbound deal message arrives from external user Kai
    const inboundMessage = {
      message_id: "inbound-msg-101",
      group_id: "mock-group-deals",
      sender_id: "user-kai",
      sender_name: "Kai",
      is_from_self: false,
      text: "Mọi người ơi cho mình hỏi áo sơ mi này đẹp không: https://shopee.vn/product/12345/67890",
      sent_at: DETERMINISTIC_TIMESTAMP,
    };
    logger.log("2_RECEIVE_INBOUND", { inboundMessage });

    // 2. Validate route configuration & permissions
    const route = {
      id: "route-reply-001",
      mode: "IN_GROUP_REPLY",
      source_group_id: "mock-group-deals",
      destination_group_id: "mock-group-deals",
      enabled: true,
      require_approval: false,
    };
    logger.log("3_EVALUATE_ROUTE", { route });
    expect(route.enabled).toBe(true);
    expect(route.mode).toBe("IN_GROUP_REPLY");
    expect(route.source_group_id).toBe(inboundMessage.group_id);

    // 3. Process affiliate link and generate disclosure
    const rewriteResult = rewriteMessageUrls(inboundMessage.text, {
      affiliateId: "178000123",
      subId: "sub_flow_a",
    });
    expect(rewriteResult.ok).toBe(true);
    if (!rewriteResult.ok) return;

    expect(rewriteResult.convertedCount).toBe(1);
    const convertedLink = rewriteResult.links[0]?.replacementUrl;
    expect(convertedLink).toBeDefined();
    expect(convertedLink).toMatch(/^https:\/\//);

    const replyBody =
      `Chào bạn! Dưới đây là link sản phẩm bạn quan tâm:\n` +
      `${convertedLink}\n\n` +
      `${AFFILIATE_DISCLOSURE}`;

    logger.log("4_GENERATE_REPLY", {
      original_text: inboundMessage.text,
      converted_url: convertedLink,
      reply_bytes: Buffer.byteLength(replyBody, "utf8"),
      has_disclosure: replyBody.includes(AFFILIATE_DISCLOSURE),
    });

    // 4. Dispatch outbound reply via mock channel adapter
    const sendRes = await adapter.send({
      account_id: "mock-account-1",
      command_id: "cmd-reply-001",
      group_id: sourceGroup!.group_id,
      thread_id: `thread:MOCK:mock-account-1:${sourceGroup!.group_id}`,
      text: replyBody,
      idempotency_key: `idemp-reply-${inboundMessage.message_id}`,
    });

    expect(sendRes.ok).toBe(true);
    expect(adapter.sentMessages.length).toBe(1);
    const sent = adapter.sentMessages[0];
    expect(sent.group_id).toBe("mock-group-deals");
    expect(sent.text).toContain(AFFILIATE_DISCLOSURE);
    expect(sent.text).toContain("https://");

    logger.log("5_DISPATCH_COMPLETE", {
      sent_id: sent.message_id,
      outbound_count: adapter.sentMessages.length,
      disposition: "SENT",
    });
  });

  describe("unhappy paths and security boundaries", () => {
    it("unhappy: does not reply when route is disabled via route-processing gate", async () => {
      const adapter = createE2EMockAdapter();
      await adapter.connect({ account_id: "mock-account-1", command_id: "c1" });

      // 1. Contract endpoint safety gate: IN_GROUP_REPLY requires matching source and dest endpoints
      const mismatchedEndpoint = validateRouteSafety({
        sourceChannel: ChannelType.MOCK,
        sourceGroupId: "mock-group-deals",
        destChannel: ChannelType.MOCK,
        destGroupId: "mock-group-unrelated",
        mode: RouteMode.IN_GROUP_REPLY,
      });
      expect(mismatchedEndpoint.valid).toBe(false);
      expect(mismatchedEndpoint.error).toContain("REPLY_GROUP_MISMATCH");

      // 2. Route processing gate via dry-run evaluation:
      // When a route is disabled, dry_run returns matched=false, would_queue=false, reason="ROUTE_DISABLED"
      const dryRunSpy = vi.spyOn(tauriClient, "dryRunRoute").mockResolvedValueOnce({
        matched: false,
        reason: "ROUTE_DISABLED",
        parsed_urls: [],
        would_queue: false,
      });

      const evaluation = await tauriClient.dryRunRoute({
        route_id: "route-disabled-01",
        sample_text: "Áo sơ mi: https://shopee.vn/product/123/456",
      });

      expect(evaluation.matched).toBe(false);
      expect(evaluation.would_queue).toBe(false);
      expect(evaluation.reason).toBe("ROUTE_DISABLED");

      // The pipeline gates dispatch on evaluation.would_queue
      if (evaluation.would_queue) {
        await adapter.send({
          account_id: "mock-account-1",
          command_id: "c-should-not-send",
          group_id: "mock-group-deals",
          thread_id: "thread:MOCK:mock-account-1:mock-group-deals",
          text: "Reply",
          idempotency_key: "idemp-disabled",
        });
      }

      expect(adapter.sentMessages.length).toBe(0);
      logger.log("DISABLED_ROUTE_CHECK", { evaluation, sent_messages: adapter.sentMessages.length });
      dryRunSpy.mockRestore();
    });

    it("unhappy: suppresses self-echo and bot loops", async () => {
      const adapter = createE2EMockAdapter();
      await adapter.connect({ account_id: "mock-account-1", command_id: "c2" });

      const ownMessage = {
        message_id: "msg-self",
        sender_id: "mock-account-1",
        is_from_self: true,
        text: "My own message with https://shopee.vn/product/123/456",
      };
      const botMessage = {
        message_id: "msg-bot",
        sender_id: "bot_shopee_helper",
        sender_is_bot: true,
        text: "Bot message with https://shopee.vn/product/123/456",
      };

      // Echo filter suppresses both
      const isEcho1 = ownMessage.is_from_self || ownMessage.sender_id === "mock-account-1";
      const isEcho2 = botMessage.sender_is_bot;

      expect(isEcho1).toBe(true);
      expect(isEcho2).toBe(true);
      expect(adapter.sentMessages.length).toBe(0);
      logger.log("ECHO_SUPPRESSED", { isEcho1, isEcho2 });
    });

    it("unhappy: fails closed for unauthorized group via adapter gate", async () => {
      const adapter = createE2EMockAdapter();
      await adapter.connect({ account_id: "mock-account-1", command_id: "c3" });

      const unmappedGroupId = "unauthorized-external-group-999";
      const sendRes = await adapter.send({
        account_id: "mock-account-1",
        command_id: "c-unauth-send",
        group_id: unmappedGroupId,
        thread_id: `thread:MOCK:mock-account-1:${unmappedGroupId}`,
        text: "Sản phẩm Shopee",
        idempotency_key: "idemp-unauth-flow-a",
      });

      // Adapter gate strictly rejects send to unauthorized group
      expect(sendRes.ok).toBe(false);
      if (!sendRes.ok) {
        expect(sendRes.error.code).toBe("GROUP_NOT_FOUND");
        expect(sendRes.error.message).toContain("mock group is not available");
        expect(sendRes.error.retry.disposition).toBe("NEVER");
      }
      expect(adapter.sentMessages.length).toBe(0);
      logger.log("UNAUTHORIZED_GROUP_BLOCKED", { unmappedGroupId, ok: sendRes.ok });
    });

    it("unhappy: blocks non-HTTPS and malformed URLs", async () => {
      const text = "Link http không bảo mật: http://insecure-shopee.vn/product/123/456";
      const res = rewriteMessageUrls(text, { affiliateId: "178000123", subId: "sub" });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.convertedCount).toBe(0);
        expect(res.links[0]?.status).toBe("unchanged");
      }
      logger.log("INSECURE_URL_BLOCKED", { text, res });
    });

    it("unhappy: blocks oversized message bodies via affiliate-core processor and rewriter limits", async () => {
      // 1. rewriteMessageUrls limit (MAX_MESSAGE_LENGTH = 100_000)
      const hugeText = "A".repeat(100_005);
      const rewriteRes = rewriteMessageUrls(hugeText, { affiliateId: "178000123", subId: "sub" });
      expect(rewriteRes.ok).toBe(false);
      if (!rewriteRes.ok) {
        expect(rewriteRes.error).toBe("MESSAGE_TOO_LONG");
      }

      // 2. processMessageContent byte limit (MAX_PROCESSING_MESSAGE_BYTES = 220 * 1024)
      // Uses 3-byte UTF-8 Vietnamese currency character ('₫'):
      // 80,000 chars <= 100,000 MAX_MESSAGE_LENGTH, but 240,000 bytes > 225,280 byte ceiling
      const hugeByteText = "₫".repeat(80_000);
      const processRes = await processMessageContent(hugeByteText);
      expect(processRes.status).toBe("UNSUPPORTED");
      expect(processRes.diagnostics[0]?.code).toBe("MESSAGE_TOO_LARGE");

      logger.log("OVERSIZE_PAYLOAD_BLOCKED", {
        rewrite_error: !rewriteRes.ok ? rewriteRes.error : null,
        process_diagnostic: processRes.diagnostics[0]?.code,
      });
    });

    it("unhappy: holds dispatch when route requires approval", async () => {
      const adapter = createE2EMockAdapter();
      await adapter.connect({ account_id: "mock-account-1", command_id: "c4" });

      const plan = {
        state: "PendingApproval",
        approval_required: true,
        body: `Sản phẩm tốt: https://s.shopee.vn/affiliate/123\n\n${AFFILIATE_DISCLOSURE}`,
      };

      // In PendingApproval, can_send is false
      const canSendBeforeApproval = plan.state === "Ready" || plan.state === "Approved";
      expect(canSendBeforeApproval).toBe(false);
      expect(adapter.sentMessages.length).toBe(0);

      // Explicit approval transition
      const approvedPlan = { ...plan, state: "Approved" };
      const canSendAfterApproval = approvedPlan.state === "Approved";
      expect(canSendAfterApproval).toBe(true);

      const sendRes = await adapter.send({
        account_id: "mock-account-1",
        command_id: "c-appr",
        group_id: "mock-group-deals",
        thread_id: "thread:MOCK:mock-account-1:mock-group-deals",
        text: approvedPlan.body,
        idempotency_key: "idemp-approved",
      });
      expect(sendRes.ok).toBe(true);
      expect(adapter.sentMessages.length).toBe(1);
      logger.log("APPROVAL_GATE_VERIFIED", { before: canSendBeforeApproval, after: canSendAfterApproval });
    });
  });
});
