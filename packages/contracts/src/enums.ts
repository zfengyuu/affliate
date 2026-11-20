/**
 * Bòn Bon Automation — Shared Contracts: Domain Enums
 * Schema Version: 1
 */

/**
 * Job lifecycle state machine.
 *
 * Happy path:
 * PENDING_REVIEW -> APPROVED -> QUEUED -> SENDING -> SENT
 *
 * Branches:
 * - PENDING_REVIEW -> SKIPPED / CANCELLED (rejected or cancelled before approval)
 * - SENDING -> FAILED (confirmed failure with known outcome)
 * - SENDING -> UNKNOWN (crash / connection dropped during flight, NO AUTO RETRY)
 *
 * Legacy status aliases remain accepted by shared mocks and older persisted records.
 */
export const JobStatus = {
  PENDING_REVIEW: 'PENDING_REVIEW',
  FAILED: 'FAILED',
  UNKNOWN: 'UNKNOWN',
  // Legacy statuses retained for compatibility with existing fixtures/data.
  DETECTED: 'DETECTED',
  PARSED: 'PARSED',
  NEEDS_REVIEW: 'NEEDS_REVIEW',
  APPROVED: 'APPROVED',
  QUEUED: 'QUEUED',
  SENDING: 'SENDING',
  SENT: 'SENT',
  RETRYABLE_FAILED: 'RETRYABLE_FAILED',
  FATAL_FAILED: 'FATAL_FAILED',
  UNKNOWN_RESULT: 'UNKNOWN_RESULT',
  SKIPPED: 'SKIPPED',
  CANCELLED: 'CANCELLED',
} as const;
export type JobStatus = (typeof JobStatus)[keyof typeof JobStatus];

/**
 * Chat channel types supported or planned.
 */
export const ChannelType = {
  MOCK: 'MOCK',
  ZALO_PERSONAL: 'ZALO_PERSONAL',
  ZALO_GMF: 'ZALO_GMF',
  TELEGRAM: 'TELEGRAM',
} as const;
export type ChannelType = (typeof ChannelType)[keyof typeof ChannelType];

/**
 * Real-time connection status of a channel adapter.
 */
export const ChannelStatus = {
  DISCONNECTED: 'DISCONNECTED',
  CONNECTING: 'CONNECTING',
  ONLINE: 'ONLINE',
  DEGRADED: 'DEGRADED',
  QR_REQUIRED: 'QR_REQUIRED',
  ERROR: 'ERROR',
} as const;
export type ChannelStatus = (typeof ChannelStatus)[keyof typeof ChannelStatus];

/**
 * Group permission roles for ingestion and publishing.
 */
export const GroupRole = {
  UNAUTHORIZED: 'UNAUTHORIZED',
  SOURCE: 'SOURCE',
  DESTINATION: 'DESTINATION',
  BIDIRECTIONAL: 'BIDIRECTIONAL',
} as const;
export type GroupRole = (typeof GroupRole)[keyof typeof GroupRole];

/**
 * Application operating mode.
 */
export const OperatingMode = {
  MANUAL_REVIEW: 'MANUAL_REVIEW',
  SEMI_AUTO: 'SEMI_AUTO',
  SCHEDULED_BATCH: 'SCHEDULED_BATCH',
  AUTO_ROUTING_PILOT: 'AUTO_ROUTING_PILOT',
} as const;
export type OperatingMode = (typeof OperatingMode)[keyof typeof OperatingMode];

/**
 * Route dispatch mode.
 */
export const RouteMode = {
  CROSS_GROUP_REPUBLISH: 'CROSS_GROUP_REPUBLISH',
  IN_GROUP_REPLY: 'IN_GROUP_REPLY',
} as const;
export type RouteMode = (typeof RouteMode)[keyof typeof RouteMode];

/**
 * Shopee affiliate attribution verification levels (no false claims).
 */
export const AttributionStatus = {
  UNVERIFIED: 'UNVERIFIED',
  REDIRECT_TESTED: 'REDIRECT_TESTED',
  DASHBOARD_CLICK_VERIFIED: 'DASHBOARD_CLICK_VERIFIED',
  ORDER_VERIFIED: 'ORDER_VERIFIED',
  COMMISSION_APPROVED: 'COMMISSION_APPROVED',
} as const;
export type AttributionStatus = (typeof AttributionStatus)[keyof typeof AttributionStatus];

/**
 * Log and activity audit severities.
 */
export const LogSeverity = {
  DEBUG: 'DEBUG',
  INFO: 'INFO',
  WARN: 'WARN',
  ERROR: 'ERROR',
} as const;
export type LogSeverity = (typeof LogSeverity)[keyof typeof LogSeverity];

/**
 * Canonical error codes across UI, Rust Core, and Node Sidecar (MASTER_PLAN:304).
 */
export const ErrorCode = {
  // Shopee URL & Resolver
  INVALID_SHOPEE_URL: 'INVALID_SHOPEE_URL',
  UNSUPPORTED_LINK: 'UNSUPPORTED_LINK',
  LINK_RESOLVE_BLOCKED: 'LINK_RESOLVE_BLOCKED',
  AFFILIATE_ID_MISSING: 'AFFILIATE_ID_MISSING',
  AFFILIATE_ATTRIBUTION_UNVERIFIED: 'AFFILIATE_ATTRIBUTION_UNVERIFIED',

  // Permissions & Routing
  SOURCE_NOT_AUTHORIZED: 'SOURCE_NOT_AUTHORIZED',
  DEST_NOT_AUTHORIZED: 'DEST_NOT_AUTHORIZED',
  ROUTE_CYCLE: 'ROUTE_CYCLE',
  DUPLICATE_EVENT: 'DUPLICATE_EVENT',

  // Channel & Session
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  CONNECTOR_UNAVAILABLE: 'CONNECTOR_UNAVAILABLE',
  SEND_TIMEOUT_UNKNOWN: 'SEND_TIMEOUT_UNKNOWN',
  SEND_REJECTED: 'SEND_REJECTED',
  RATE_LIMITED: 'RATE_LIMITED',

  // Core System & Storage
  DATABASE_MIGRATION_FAILED: 'DATABASE_MIGRATION_FAILED',
  SIDE_CAR_CRASHED: 'SIDE_CAR_CRASHED',
  SECRET_STORE_LOCKED: 'SECRET_STORE_LOCKED',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];
