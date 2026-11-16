/**
 * Bòn Bon Automation — Shared Contracts Test Suite
 * Validates schema invariants, enums, UTC timestamps, route safety, and zero-secret enforcement.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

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
  type RpcRequest,
  type ConnectorEvent,
} from '../src/index.ts';

test('Schema Version & UTC Timestamp Verification', () => {
  assert.equal(SCHEMA_VERSION, 1, 'Schema version must be 1');

  const nowTs = createIsoUtcTimestamp();
  assert.equal(isValidIsoUtcTimestamp(nowTs), true, 'Generated timestamp must be valid ISO UTC');
  assert.match(nowTs, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$/);

  // Test invalid timestamps
  assert.equal(isValidIsoUtcTimestamp('invalid-date'), false);
  assert.equal(isValidIsoUtcTimestamp('2026-11-16'), false);
  assert.equal(isValidIsoUtcTimestamp('2026-11-16 21:00:00'), false);
});

test('Result Pattern ok and err Factories', () => {
  const success = ok({ id: 'deal_123', price: 99000 });
  assert.equal(success.ok, true);
  if (success.ok) {
    assert.deepEqual(success.data, { id: 'deal_123', price: 99000 });
  }

  const failure = err({
    code: ErrorCode.INVALID_SHOPEE_URL,
    message: 'Link Shopee không hợp lệ',
    retryable: false,
    timestamp: createIsoUtcTimestamp(),
  });
  assert.equal(failure.ok, false);
  if (!failure.ok) {
    assert.equal(failure.error.code, ErrorCode.INVALID_SHOPEE_URL);
    assert.equal(failure.error.retryable, false);
  }
});

test('Domain Enums Completeness and Validity', () => {
  // JobStatus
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
  assert.equal(ChannelType.MOCK, 'MOCK');
  assert.equal(ChannelType.ZALO_PERSONAL, 'ZALO_PERSONAL');
  assert.equal(ChannelType.ZALO_GMF, 'ZALO_GMF');
  assert.equal(ChannelType.TELEGRAM, 'TELEGRAM');

  // ChannelStatus
  assert.ok(ChannelStatus.ONLINE);
  assert.ok(ChannelStatus.CONNECTING);
  assert.ok(ChannelStatus.DISCONNECTED);
  assert.ok(ChannelStatus.DEGRADED);
  assert.ok(ChannelStatus.QR_REQUIRED);

  // GroupRole
  assert.equal(GroupRole.UNAUTHORIZED, 'UNAUTHORIZED');
  assert.equal(GroupRole.SOURCE, 'SOURCE');
  assert.equal(GroupRole.DESTINATION, 'DESTINATION');
  assert.equal(GroupRole.BIDIRECTIONAL, 'BIDIRECTIONAL');

  // OperatingMode
  assert.ok(OperatingMode.MANUAL_REVIEW);
  assert.ok(OperatingMode.SEMI_AUTO);
  assert.ok(OperatingMode.SCHEDULED_BATCH);
  assert.ok(OperatingMode.AUTO_ROUTING_PILOT);

  // RouteMode
  assert.equal(RouteMode.CROSS_GROUP_REPUBLISH, 'CROSS_GROUP_REPUBLISH');
  assert.equal(RouteMode.IN_GROUP_REPLY, 'IN_GROUP_REPLY');

  // AttributionStatus
  assert.equal(AttributionStatus.UNVERIFIED, 'UNVERIFIED');
  assert.equal(AttributionStatus.REDIRECT_TESTED, 'REDIRECT_TESTED');
  assert.equal(AttributionStatus.DASHBOARD_CLICK_VERIFIED, 'DASHBOARD_CLICK_VERIFIED');
  assert.equal(AttributionStatus.ORDER_VERIFIED, 'ORDER_VERIFIED');
  assert.equal(AttributionStatus.COMMISSION_APPROVED, 'COMMISSION_APPROVED');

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

test('IPC Commands & Events Naming Consistency', () => {
  // Verify all Tauri commands follow snake_case convention
  for (const cmdName of Object.values(TAURI_COMMANDS)) {
    assert.match(cmdName, /^[a-z][a-z0-9_]+$/, `Tauri command ${cmdName} must be snake_case`);
  }

  // Verify all Tauri events follow bonbon:// URI convention
  for (const evtName of Object.values(TAURI_EVENTS)) {
    assert.match(evtName, /^bonbon:\/\/[a-z0-9-]+$/, `Tauri event ${evtName} must follow bonbon:// convention`);
  }

  // Verify Sidecar operations and kinds follow UPPER_SNAKE_CASE
  for (const op of Object.values(SIDECAR_OPERATIONS)) {
    assert.match(op, /^[A-Z_]+$/, `Sidecar op ${op} must be UPPER_SNAKE_CASE`);
  }
  for (const kind of Object.values(SIDECAR_EVENT_KINDS)) {
    assert.match(kind, /^[A-Z_]+$/, `Sidecar event kind ${kind} must be UPPER_SNAKE_CASE`);
  }
});

test('Route Safety & Cycle Detection Rules', () => {
  // Disallow source == dest in CROSS_GROUP_REPUBLISH
  const cycleResult = validateRouteSafety({
    sourceChannel: ChannelType.ZALO_PERSONAL,
    sourceGroupId: 'grp_001',
    destChannel: ChannelType.ZALO_PERSONAL,
    destGroupId: 'grp_001',
    mode: RouteMode.CROSS_GROUP_REPUBLISH,
  });
  assert.equal(cycleResult.valid, false);
  assert.match(cycleResult.error ?? '', /ROUTE_CYCLE/);

  // Allow distinct source and dest
  const validResult = validateRouteSafety({
    sourceChannel: ChannelType.ZALO_PERSONAL,
    sourceGroupId: 'grp_001',
    destChannel: ChannelType.ZALO_PERSONAL,
    destGroupId: 'grp_002',
    mode: RouteMode.CROSS_GROUP_REPUBLISH,
  });
  assert.equal(validResult.valid, true);

  // Allow same group in IN_GROUP_REPLY
  const replyResult = validateRouteSafety({
    sourceChannel: ChannelType.ZALO_PERSONAL,
    sourceGroupId: 'grp_001',
    destChannel: ChannelType.ZALO_PERSONAL,
    destGroupId: 'grp_001',
    mode: RouteMode.IN_GROUP_REPLY,
  });
  assert.equal(replyResult.valid, true);
});

test('Security Gate: Zero Secrets in Events and Envelopes', () => {
  // Clean payload must pass
  const cleanEvent: ConnectorEvent = {
    v: 1,
    eventId: 'evt_clean_001',
    accountId: 'acc_001',
    channel: ChannelType.ZALO_PERSONAL,
    kind: SIDECAR_EVENT_KINDS.MESSAGE,
    timestamp: createIsoUtcTimestamp(),
    groupId: 'grp_public_01',
    messageId: 'msg_ext_001',
    content: {
      text: 'Săn deal Shopee giảm giá: https://shopee.vn/product-i.123.456',
      urls: ['https://shopee.vn/product-i.123.456'],
    },
  };
  assert.doesNotThrow(() => assertNoSecrets(cleanEvent, 'cleanEvent'));
  assert.deepEqual(findForbiddenSecretKeys(cleanEvent), []);

  // Payload with cookie must be detected and rejected
  const dirtyWithCookie = {
    ...cleanEvent,
    cookie: 'z_cookie_secret_12345',
  };
  assert.throws(
    () => assertNoSecrets(dirtyWithCookie, 'dirtyWithCookie'),
    /SECURITY VIOLATION.*cookie/
  );

  // Payload with nested token in content
  const dirtyWithToken = {
    ...cleanEvent,
    content: {
      ...cleanEvent.content,
      auth_token: 'bot_token_secret_abcdef',
    },
  };
  assert.throws(
    () => assertNoSecrets(dirtyWithToken, 'dirtyWithToken'),
    /SECURITY VIOLATION.*token/
  );

  // Payload with password in details
  const dirtyWithPassword = {
    event_id: 'evt_bad',
    user: {
      password: 'super_secret_password',
    },
  };
  assert.throws(
    () => assertNoSecrets(dirtyWithPassword, 'dirtyWithPassword'),
    /SECURITY VIOLATION.*password/
  );

  // Payload with session_key in array
  const dirtyInArray = {
    items: [
      { name: 'public_item' },
      { name: 'secret_item', session_key: 'sk_live_1234' },
    ],
  };
  assert.throws(
    () => assertNoSecrets(dirtyInArray, 'dirtyInArray'),
    /SECURITY VIOLATION.*session_key/
  );
});
