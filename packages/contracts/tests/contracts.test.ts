/**
 * Bòn Bon Automation — Shared Contracts Test Suite
 * Validates schema invariants, enums, UTC timestamps, route safety, and zero-secret enforcement.
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  SCHEMA_VERSION,
  createIsoUtcTimestamp,
  isValidIsoUtcTimestamp,
  ok,
  err,
  JobStatus,
  ChannelType,
  ChannelStatus,
  GroupRole,
  OperatingMode,
  RouteMode,
  AttributionStatus,
  LogSeverity,
  ErrorCode,
  TAURI_COMMANDS,
  TAURI_EVENTS,
  SIDECAR_OPERATIONS,
  SIDECAR_EVENT_KINDS,
  findForbiddenSecretKeys,
  assertNoSecrets,
  validateRouteSafety,
  type ConnectorEvent,
  AdapterCommand,
  RetryDisposition,
  createStableEventId,
  createStableThreadId,
  type AdapterCommandAck,
  type ChannelAdapterEvent,
} from "../src/index.ts";
import {
  getMarketplaceCapability,
  MARKETPLACE_SUPPORT_LABELS,
} from "../src/marketplaces.ts";

test("Schema Version & UTC Timestamp Verification", () => {
  assert.equal(SCHEMA_VERSION, 1, "Schema version must be 1");

  const nowTs = createIsoUtcTimestamp();
  assert.equal(
    isValidIsoUtcTimestamp(nowTs),
    true,
    "Generated timestamp must be valid ISO UTC",
  );
  assert.match(
    nowTs,
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$/,
  );

  // Test valid leap year and end of month
  assert.equal(
    isValidIsoUtcTimestamp("2024-02-29T00:00:00Z"),
    true,
    "2024-02-29 is leap year, must be valid",
  );
  assert.equal(
    isValidIsoUtcTimestamp("2026-02-28T23:59:59Z"),
    true,
    "2026-02-28 must be valid",
  );

  // Test non-existent calendar dates (must NOT roll over)
  assert.equal(
    isValidIsoUtcTimestamp("2026-02-31T00:00:00Z"),
    false,
    "2026-02-31 does not exist, must be invalid",
  );
  assert.equal(
    isValidIsoUtcTimestamp("2026-02-29T00:00:00Z"),
    false,
    "2026-02-29 is not leap year, must be invalid",
  );
  assert.equal(
    isValidIsoUtcTimestamp("2026-04-31T00:00:00Z"),
    false,
    "April has 30 days, 2026-04-31 must be invalid",
  );
  assert.equal(
    isValidIsoUtcTimestamp("2026-13-01T00:00:00Z"),
    false,
    "Month 13 does not exist",
  );
  assert.equal(
    isValidIsoUtcTimestamp("2026-11-32T00:00:00Z"),
    false,
    "Day 32 does not exist",
  );

  // Test malformed strings
  assert.equal(isValidIsoUtcTimestamp("invalid-date"), false);
  assert.equal(isValidIsoUtcTimestamp("2026-11-16"), false);
  assert.equal(isValidIsoUtcTimestamp("2026-11-16 21:00:00"), false);
});

test("Result Pattern ok and err Factories", () => {
  const success = ok({ id: "deal_123", price: 99000 });
  assert.equal(success.ok, true);
  if (success.ok) {
    assert.deepEqual(success.data, { id: "deal_123", price: 99000 });
  }

  const failure = err({
    code: ErrorCode.INVALID_SHOPEE_URL,
    message: "Link Shopee không hợp lệ",
    retryable: false,
    timestamp: createIsoUtcTimestamp(),
  });
  assert.equal(failure.ok, false);
  if (!failure.ok) {
    assert.equal(failure.error.code, ErrorCode.INVALID_SHOPEE_URL);
    assert.equal(failure.error.retryable, false);
  }
});

test("Domain Enums Completeness and Validity", () => {
  // JobStatus
  assert.equal(JobStatus.PENDING_REVIEW, "PENDING_REVIEW");
  assert.equal(JobStatus.FAILED, "FAILED");
  assert.equal(JobStatus.UNKNOWN, "UNKNOWN");
  assert.ok(JobStatus.DETECTED);
  assert.ok(JobStatus.PARSED);
  assert.ok(JobStatus.NEEDS_REVIEW);
  assert.ok(JobStatus.APPROVED);
  assert.ok(JobStatus.QUEUED);
  assert.ok(JobStatus.SENDING);
  assert.ok(JobStatus.SENT);
  assert.ok(JobStatus.UNKNOWN_RESULT);
  assert.ok(JobStatus.RETRYABLE_FAILED);
  assert.ok(JobStatus.FATAL_FAILED);
  assert.ok(JobStatus.SKIPPED);
  assert.ok(JobStatus.CANCELLED);

  // ChannelType
  assert.equal(ChannelType.MOCK, "MOCK");
  assert.equal(ChannelType.ZALO_PERSONAL, "ZALO_PERSONAL");
  assert.equal(ChannelType.ZALO_GMF, "ZALO_GMF");
  assert.equal(ChannelType.TELEGRAM, "TELEGRAM");

  // ChannelStatus
  assert.ok(ChannelStatus.ONLINE);
  assert.ok(ChannelStatus.CONNECTING);
  assert.ok(ChannelStatus.DISCONNECTED);
  assert.ok(ChannelStatus.DEGRADED);
  assert.ok(ChannelStatus.QR_REQUIRED);

  // GroupRole
  assert.equal(GroupRole.UNAUTHORIZED, "UNAUTHORIZED");
  assert.equal(GroupRole.SOURCE, "SOURCE");
  assert.equal(GroupRole.DESTINATION, "DESTINATION");
  assert.equal(GroupRole.BIDIRECTIONAL, "BIDIRECTIONAL");

  // OperatingMode
  assert.ok(OperatingMode.MANUAL_REVIEW);
  assert.ok(OperatingMode.SEMI_AUTO);
  assert.ok(OperatingMode.SCHEDULED_BATCH);
  assert.ok(OperatingMode.AUTO_ROUTING_PILOT);

  // RouteMode
  assert.equal(RouteMode.CROSS_GROUP_REPUBLISH, "CROSS_GROUP_REPUBLISH");
  assert.equal(RouteMode.IN_GROUP_REPLY, "IN_GROUP_REPLY");

  // AttributionStatus
  assert.equal(AttributionStatus.UNVERIFIED, "UNVERIFIED");
  assert.equal(AttributionStatus.REDIRECT_TESTED, "REDIRECT_TESTED");
  assert.equal(
    AttributionStatus.DASHBOARD_CLICK_VERIFIED,
    "DASHBOARD_CLICK_VERIFIED",
  );
  assert.equal(AttributionStatus.ORDER_VERIFIED, "ORDER_VERIFIED");
  assert.equal(AttributionStatus.COMMISSION_APPROVED, "COMMISSION_APPROVED");

  // LogSeverity
  assert.ok(LogSeverity.DEBUG);
  assert.ok(LogSeverity.INFO);
  assert.ok(LogSeverity.WARN);
  assert.ok(LogSeverity.ERROR);

  // ErrorCode
  assert.ok(ErrorCode.INVALID_SHOPEE_URL);
  assert.ok(ErrorCode.LINK_RESOLVE_BLOCKED);
  assert.ok(ErrorCode.SOURCE_NOT_AUTHORIZED);
  assert.ok(ErrorCode.DEST_NOT_AUTHORIZED);
  assert.ok(ErrorCode.ROUTE_CYCLE);
  assert.ok(ErrorCode.DUPLICATE_EVENT);
  assert.ok(ErrorCode.SEND_TIMEOUT_UNKNOWN);
  assert.ok(ErrorCode.SIDE_CAR_CRASHED);
});

test("IPC Commands & Events Naming Consistency", () => {
  // Verify all Tauri commands follow snake_case convention
  for (const cmdName of Object.values(TAURI_COMMANDS)) {
    assert.match(
      cmdName,
      /^[a-z][a-z0-9_]+$/,
      `Tauri command ${cmdName} must be snake_case`,
    );
  }
  assert.ok(
    TAURI_COMMANDS.GET_EPHEMERAL_QR,
    "get_ephemeral_qr must exist in TAURI_COMMANDS",
  );
  assert.equal(
    TAURI_COMMANDS.LIST_AFFILIATE_PROFILES,
    "list_affiliate_profiles",
  );
  assert.equal(
    TAURI_COMMANDS.CREATE_AFFILIATE_PROFILE,
    "create_affiliate_profile",
  );
  assert.equal(
    TAURI_COMMANDS.UPDATE_AFFILIATE_PROFILE,
    "update_affiliate_profile",
  );
  assert.equal(
    TAURI_COMMANDS.DELETE_AFFILIATE_PROFILE,
    "delete_affiliate_profile",
  );
  assert.equal(TAURI_COMMANDS.CONVERT_DEAL, "convert_deal");

  // Verify all Tauri events follow bonbon:// URI convention
  for (const evtName of Object.values(TAURI_EVENTS)) {
    assert.match(
      evtName,
      /^bonbon:\/\/[a-z0-9-]+$/,
      `Tauri event ${evtName} must follow bonbon:// convention`,
    );
  }

  // Verify Sidecar operations and kinds follow UPPER_SNAKE_CASE
  for (const op of Object.values(SIDECAR_OPERATIONS)) {
    assert.match(op, /^[A-Z_]+$/, `Sidecar op ${op} must be UPPER_SNAKE_CASE`);
  }
  assert.ok(
    SIDECAR_OPERATIONS.GET_EPHEMERAL_QR,
    "GET_EPHEMERAL_QR must exist in SIDECAR_OPERATIONS",
  );
  assert.equal(SIDECAR_OPERATIONS.CONVERT_AFFILIATE, "CONVERT_AFFILIATE");

  for (const kind of Object.values(SIDECAR_EVENT_KINDS)) {
    assert.match(
      kind,
      /^[A-Z_]+$/,
      `Sidecar event kind ${kind} must be UPPER_SNAKE_CASE`,
    );
  }
  assert.ok(
    SIDECAR_EVENT_KINDS.QR_PAIRING_REQUIRED,
    "QR_PAIRING_REQUIRED must exist in SIDECAR_EVENT_KINDS",
  );
  assert.equal(
    "QR_CODE" in (SIDECAR_EVENT_KINDS as Record<string, string>),
    false,
    "Raw QR_CODE event kind must not exist",
  );
});

test("Route Safety & Cycle Detection Rules", () => {
  // Disallow source == dest in CROSS_GROUP_REPUBLISH
  const cycleResult = validateRouteSafety({
    sourceChannel: ChannelType.ZALO_PERSONAL,
    sourceGroupId: "grp_001",
    destChannel: ChannelType.ZALO_PERSONAL,
    destGroupId: "grp_001",
    mode: RouteMode.CROSS_GROUP_REPUBLISH,
  });
  assert.equal(cycleResult.valid, false);
  assert.match(cycleResult.error ?? "", /ROUTE_CYCLE/);

  // Allow distinct source and dest
  const validResult = validateRouteSafety({
    sourceChannel: ChannelType.ZALO_PERSONAL,
    sourceGroupId: "grp_001",
    destChannel: ChannelType.ZALO_PERSONAL,
    destGroupId: "grp_002",
    mode: RouteMode.CROSS_GROUP_REPUBLISH,
  });
  assert.equal(validResult.valid, true);

  // Allow same group in IN_GROUP_REPLY
  const replyResult = validateRouteSafety({
    sourceChannel: ChannelType.ZALO_PERSONAL,
    sourceGroupId: "grp_001",
    destChannel: ChannelType.ZALO_PERSONAL,
    destGroupId: "grp_001",
    mode: RouteMode.IN_GROUP_REPLY,
  });
  assert.equal(replyResult.valid, true);

  const emptyGroupResult = validateRouteSafety({
    sourceChannel: ChannelType.ZALO_PERSONAL,
    sourceGroupId: "",
    destChannel: ChannelType.ZALO_PERSONAL,
    destGroupId: "grp_002",
    mode: RouteMode.CROSS_GROUP_REPUBLISH,
  });
  assert.equal(emptyGroupResult.valid, false);
  assert.match(emptyGroupResult.error ?? "", /ROUTE_GROUP_REQUIRED/);

  const wildcardGroupResult = validateRouteSafety({
    sourceChannel: ChannelType.ZALO_PERSONAL,
    sourceGroupId: "grp_*",
    destChannel: ChannelType.ZALO_PERSONAL,
    destGroupId: "grp_002",
    mode: RouteMode.CROSS_GROUP_REPUBLISH,
  });
  assert.equal(wildcardGroupResult.valid, false);
  assert.match(wildcardGroupResult.error ?? "", /ROUTE_GROUP_REQUIRED/);

  const mismatchedReplyResult = validateRouteSafety({
    sourceChannel: ChannelType.ZALO_PERSONAL,
    sourceGroupId: "grp_001",
    destChannel: ChannelType.ZALO_PERSONAL,
    destGroupId: "grp_002",
    mode: RouteMode.IN_GROUP_REPLY,
  });
  assert.equal(mismatchedReplyResult.valid, false);
  assert.match(mismatchedReplyResult.error ?? "", /REPLY_GROUP_MISMATCH/);
});

test("Security Gate: Zero Secrets and Zero QR login text in Events", () => {
  // Clean message event must pass
  const cleanEvent: ConnectorEvent = {
    v: 1,
    eventId: "evt_clean_001",
    accountId: "acc_001",
    channel: ChannelType.ZALO_PERSONAL,
    kind: SIDECAR_EVENT_KINDS.MESSAGE,
    timestamp: createIsoUtcTimestamp(),
    groupId: "grp_public_01",
    messageId: "msg_ext_001",
    content: {
      text: "Săn deal Shopee giảm giá: https://shopee.vn/product-i.123.456",
      urls: ["https://shopee.vn/product-i.123.456"],
    },
  };
  assert.doesNotThrow(() => assertNoSecrets(cleanEvent, "cleanEvent"));
  assert.deepEqual(findForbiddenSecretKeys(cleanEvent), []);

  // Clean pairing required notification (metadata only, NO qr text) must pass
  const cleanPairingNotification: ConnectorEvent = {
    v: 1,
    eventId: "evt_pairing_001",
    accountId: "acc_zalo_01",
    channel: ChannelType.ZALO_PERSONAL,
    kind: SIDECAR_EVENT_KINDS.QR_PAIRING_REQUIRED,
    timestamp: createIsoUtcTimestamp(),
    qrPairing: {
      expiresInSeconds: 120,
      sessionStartedAt: createIsoUtcTimestamp(),
    },
  };
  assert.doesNotThrow(() =>
    assertNoSecrets(cleanPairingNotification, "cleanPairingNotification"),
  );

  // Event with QR login text or secrets must be detected and rejected
  const dirtyWithQrCodeText = {
    ...cleanPairingNotification,
    qrCodeText: "https://zalo.me/qr/p/secret_session_pairing_token",
  };
  assert.throws(
    () => assertNoSecrets(dirtyWithQrCodeText, "dirtyWithQrCodeText"),
    /SECURITY VIOLATION.*qrCodeText/i,
  );

  const dirtyWithQrSecret = {
    ...cleanPairingNotification,
    qr_secret: "raw_qr_token_bytes",
  };
  assert.throws(
    () => assertNoSecrets(dirtyWithQrSecret, "dirtyWithQrSecret"),
    /SECURITY VIOLATION.*qr_secret/,
  );

  // Payload with cookie must be detected and rejected
  const dirtyWithCookie = {
    ...cleanEvent,
    cookie: "z_cookie_secret_12345",
  };
  assert.throws(
    () => assertNoSecrets(dirtyWithCookie, "dirtyWithCookie"),
    /SECURITY VIOLATION.*cookie/,
  );

  // Payload with nested token in content
  const dirtyWithToken = {
    ...cleanEvent,
    content: {
      ...cleanEvent.content,
      auth_token: "bot_token_secret_abcdef",
    },
  };
  assert.throws(
    () => assertNoSecrets(dirtyWithToken, "dirtyWithToken"),
    /SECURITY VIOLATION.*token/,
  );

  // Payload with password in details
  const dirtyWithPassword = {
    event_id: "evt_bad",
    user: {
      password: "super_secret_password",
    },
  };
  assert.throws(
    () => assertNoSecrets(dirtyWithPassword, "dirtyWithPassword"),
    /SECURITY VIOLATION.*password/,
  );

  // Payload with session_key in array
  const dirtyInArray = {
    items: [
      { name: "public_item" },
      { name: "secret_item", session_key: "sk_live_1234" },
    ],
  };
  assert.throws(
    () => assertNoSecrets(dirtyInArray, "dirtyInArray"),
    /SECURITY VIOLATION.*session_key/,
  );
});

test("Channel adapter event fixtures have stable event and thread identities", () => {
  const identity = {
    channel: ChannelType.TELEGRAM,
    account_id: "account-01",
    external_event_id: "provider-event-42",
  };
  const eventId = createStableEventId(identity);
  assert.equal(
    eventId,
    createStableEventId(identity),
    "same source identity must produce same event_id",
  );

  const threadIdentity = {
    channel: ChannelType.TELEGRAM,
    account_id: "account-01",
    group_id: "group-01",
  };
  const threadId = createStableThreadId(threadIdentity);
  assert.equal(
    threadId,
    createStableThreadId(threadIdentity),
    "group fallback must produce stable thread_id",
  );

  const messageEvent: ChannelAdapterEvent = {
    schema_version: 1,
    event_id: eventId,
    thread_id: threadId,
    channel: ChannelType.TELEGRAM,
    account_id: "account-01",
    occurred_at: createIsoUtcTimestamp(new Date("2026-11-18T12:00:00.000Z")),
    event_type: "MESSAGE_RECEIVED",
    payload: {
      message_id: "message-42",
      thread_id: threadId,
      group_id: "group-01",
      sender_id: "sender-01",
      text: "Sample message",
      sent_at: createIsoUtcTimestamp(new Date("2026-11-18T12:00:00.000Z")),
      is_from_self: false,
    },
  };
  const groupEvent: ChannelAdapterEvent = {
    schema_version: 1,
    event_id: createStableEventId({
      ...identity,
      external_event_id: "group-01-updated",
    }),
    thread_id: threadId,
    channel: ChannelType.TELEGRAM,
    account_id: "account-01",
    occurred_at: createIsoUtcTimestamp(new Date("2026-11-18T12:00:00.000Z")),
    event_type: "GROUP_UPSERTED",
    payload: { group_id: "group-01", name: "Public group", is_direct: false },
  };

  assert.equal(messageEvent.thread_id, messageEvent.payload.thread_id);
  assert.equal(groupEvent.thread_id, threadId);
  assert.equal(messageEvent.event_id, eventId);
  assert.equal(messageEvent.event_type, "MESSAGE_RECEIVED");
  assert.equal(groupEvent.event_type, "GROUP_UPSERTED");
});

test("Channel adapter command ACK fixture carries command correlation and retry disposition", () => {
  const ack: AdapterCommandAck<"send", { message_id: string }> = {
    command_id: "cmd-send-01",
    command: AdapterCommand.SEND,
    acknowledged_at: createIsoUtcTimestamp(
      new Date("2026-11-18T12:00:00.000Z"),
    ),
    ok: false,
    error: {
      code: "RATE_LIMITED",
      message: "Retry after the provider limit window.",
      retry: { disposition: RetryDisposition.AFTER_DELAY, after_ms: 1500 },
    },
  };

  assert.equal(ack.command_id, "cmd-send-01");
  assert.equal(ack.command, AdapterCommand.SEND);
  assert.equal(ack.ok, false);
  if (!ack.ok) {
    assert.equal(ack.error.retry.disposition, RetryDisposition.AFTER_DELAY);
    assert.equal(ack.error.retry.after_ms, 1500);
  }
});

test("Marketplace capabilities separate planned providers from available features", () => {
  for (const [id, display_name] of [
    ["TIKTOK_SHOP", "TikTok Shop"],
    ["LAZADA", "Lazada"],
    ["BHX", "Bách Hóa Xanh"],
  ]) {
    assert.deepEqual(getMarketplaceCapability(id), {
      display_name,
      status: "PLANNED",
      enabled: false,
      draft_affiliate_links: false,
      read_commissions: false,
    });
  }
  assert.equal(getMarketplaceCapability("UNKNOWN"), undefined);
  assert.equal(getMarketplaceCapability("constructor"), undefined);
  assert.equal(getMarketplaceCapability("__proto__"), undefined);
});

test("Shopee exposes draft links with a supported label and no commission capability", () => {
  assert.deepEqual(getMarketplaceCapability("SHOPEE"), {
    display_name: "Shopee",
    status: "SUPPORTED",
    enabled: true,
    draft_affiliate_links: true,
    read_commissions: false,
  });
  assert.deepEqual(MARKETPLACE_SUPPORT_LABELS, {
    SUPPORTED: { label_vi: "Được hỗ trợ", label_en: "Supported" },
    PLANNED: { label_vi: "Dự kiến", label_en: "Planned" },
  });
});
