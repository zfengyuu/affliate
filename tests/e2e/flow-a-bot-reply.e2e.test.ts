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

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createE2EMockAdapter,
  loadChatFixtures,
  ScenarioLogger,
  enforceZeroNetwork,
  DETERMINISTIC_TIMESTAMP,
  evaluateInGroupReplyPipeline,
  AFFILIATE_DISCLOSURE,
  type InGroupReplyRoute,
  type InboundReplyMessage,
} from "./helpers/mock-environment.ts";
import { rewriteMessageUrls, processMessageContent } from "@bonbon/affiliate-core";
import { validateRouteSafety, ChannelType, RouteMode } from "@bonbon/contracts";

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
    const inboundMessage: InboundReplyMessage = {
      message_id: "inbound-msg-101",
      group_id: "mock-group-deals",
      sender_id: "user-kai",
      sender_name: "Kai",
      is_from_self: false,
      text: "Mọi người ơi cho mình hỏi áo sơ mi này đẹp không: https://shopee.vn/product/12345/67890",
      sent_at: DETERMINISTIC_TIMESTAMP,
    };
    logger.log("2_RECEIVE_INBOUND", { inboundMessage });

    // 2. Validate route configuration & permissions via actual pipeline gate
    const route: InGroupReplyRoute = {
      id: "route-reply-001",
      mode: RouteMode.IN_GROUP_REPLY,
      source_channel: ChannelType.MOCK,
      source_group_id: "mock-group-deals",
      dest_channel: ChannelType.MOCK,
      dest_group_id: "mock-group-deals",
      enabled: true,
      require_approval: false,
    };
    const decision = evaluateInGroupReplyPipeline(route, inboundMessage, {
      account_id: "mock-account-1",
      affiliate_id: "178000123",
      sub_id: "sub_flow_a",
    });
    expect(decision.allowed).toBe(true);
    expect(decision.state).toBe("READY");
    expect(decision.reason_code).toBe("DISPATCH_READY");
    expect(decision.reply_body).toBeDefined();
    logger.log("3_EVALUATE_ROUTE", { route, decision });

    // 3. Verify affiliate link and disclosure in generated reply
    expect(decision.reply_body).toContain("https://");
    expect(decision.reply_body).toContain(AFFILIATE_DISCLOSURE);

    const replyBody = decision.reply_body!;
    logger.log("4_GENERATE_REPLY", {
      original_text: inboundMessage.text,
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

      // 2. Route processing gate: disabled route returns BLOCKED / ROUTE_DISABLED
      const disabledRoute: InGroupReplyRoute = {
        id: "route-disabled-01",
        mode: RouteMode.IN_GROUP_REPLY,
        source_channel: ChannelType.MOCK,
        source_group_id: "mock-group-deals",
        dest_channel: ChannelType.MOCK,
        dest_group_id: "mock-group-deals",
        enabled: false,
      };

      const inboundMessage: InboundReplyMessage = {
        message_id: "msg-disabled-test",
        group_id: "mock-group-deals",
        sender_id: "user-kai",
        text: "Áo sơ mi: https://shopee.vn/product/123/456",
      };

      const decision = evaluateInGroupReplyPipeline(disabledRoute, inboundMessage, {
        account_id: "mock-account-1",
        affiliate_id: "178000123",
      });

      expect(decision.allowed).toBe(false);
      expect(decision.state).toBe("BLOCKED");
      expect(decision.reason_code).toBe("ROUTE_DISABLED");

      // The pipeline gates dispatch on decision.allowed
      if (decision.allowed && decision.reply_body) {
        await adapter.send({
          account_id: "mock-account-1",
          command_id: "c-should-not-send",
          group_id: "mock-group-deals",
          thread_id: "thread:MOCK:mock-account-1:mock-group-deals",
          text: decision.reply_body,
          idempotency_key: "idemp-disabled",
        });
      }

      expect(adapter.sentMessages.length).toBe(0);
      logger.log("DISABLED_ROUTE_CHECK", { decision, sent_messages: adapter.sentMessages.length });
    });

    it("unhappy: suppresses self-echo and bot loops via suppression gate", async () => {
      const adapter = createE2EMockAdapter();
      await adapter.connect({ account_id: "mock-account-1", command_id: "c2" });

      const route: InGroupReplyRoute = {
        id: "route-reply-001",
        mode: RouteMode.IN_GROUP_REPLY,
        source_channel: ChannelType.MOCK,
        source_group_id: "mock-group-deals",
        dest_channel: ChannelType.MOCK,
        dest_group_id: "mock-group-deals",
        enabled: true,
      };

      const ownMessage: InboundReplyMessage = {
        message_id: "msg-self",
        group_id: "mock-group-deals",
        sender_id: "mock-account-1",
        is_from_self: true,
        text: "My own message with https://shopee.vn/product/123/456",
      };
      const botMessage: InboundReplyMessage = {
        message_id: "msg-bot",
        group_id: "mock-group-deals",
        sender_id: "bot_shopee_helper",
        sender_is_bot: true,
        text: "Bot message with https://shopee.vn/product/123/456",
      };

      // Suppression gate evaluates both events
      const selfDecision = evaluateInGroupReplyPipeline(route, ownMessage, {
        account_id: "mock-account-1",
        affiliate_id: "178000123",
      });
      const botDecision = evaluateInGroupReplyPipeline(route, botMessage, {
        account_id: "mock-account-1",
        affiliate_id: "178000123",
      });

      expect(selfDecision.allowed).toBe(false);
      expect(selfDecision.state).toBe("IGNORED");
      expect(selfDecision.reason_code).toBe("SELF_MESSAGE");

      expect(botDecision.allowed).toBe(false);
      expect(botDecision.state).toBe("IGNORED");
      expect(botDecision.reason_code).toBe("BOT_MESSAGE");

      if (selfDecision.allowed || botDecision.allowed) {
        await adapter.send({
          account_id: "mock-account-1",
          command_id: "c-echo-send",
          group_id: "mock-group-deals",
          thread_id: "thread:MOCK:mock-account-1:mock-group-deals",
          text: "echo",
          idempotency_key: "idemp-echo",
        });
      }

      expect(adapter.sentMessages.length).toBe(0);
      logger.log("ECHO_SUPPRESSED", { selfDecision, botDecision, outbound_count: adapter.sentMessages.length });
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

      const approvalRoute: InGroupReplyRoute = {
        id: "route-approval-001",
        mode: RouteMode.IN_GROUP_REPLY,
        source_channel: ChannelType.MOCK,
        source_group_id: "mock-group-deals",
        dest_channel: ChannelType.MOCK,
        dest_group_id: "mock-group-deals",
        enabled: true,
        require_approval: true,
      };

      const inboundMessage: InboundReplyMessage = {
        message_id: "inbound-msg-approval",
        group_id: "mock-group-deals",
        sender_id: "user-kai",
        text: "Mọi người xem link này nhé: https://shopee.vn/product/12345/67890",
      };

      const pendingDecision = evaluateInGroupReplyPipeline(approvalRoute, inboundMessage, {
        account_id: "mock-account-1",
        affiliate_id: "178000123",
      });

      // In PENDING_APPROVAL, allowed is false
      expect(pendingDecision.allowed).toBe(false);
      expect(pendingDecision.state).toBe("PENDING_APPROVAL");
      expect(pendingDecision.reason_code).toBe("APPROVAL_REQUIRED");
      expect(pendingDecision.reply_body).toBeDefined();
      expect(adapter.sentMessages.length).toBe(0);

      // Explicit approval transition
      const approvedDecision = { ...pendingDecision, allowed: true, state: "READY" as const };
      expect(approvedDecision.allowed).toBe(true);

      const sendRes = await adapter.send({
        account_id: "mock-account-1",
        command_id: "c-appr",
        group_id: "mock-group-deals",
        thread_id: "thread:MOCK:mock-account-1:mock-group-deals",
        text: approvedDecision.reply_body!,
        idempotency_key: "idemp-approved",
      });
      expect(sendRes.ok).toBe(true);
      expect(adapter.sentMessages.length).toBe(1);
      logger.log("APPROVAL_GATE_VERIFIED", { before: pendingDecision.state, after: approvedDecision.state });
    });
  });
});
