/**
 * Bòn Bon Automation — Shared Contracts: Data Models & DTOs
 * Schema Version: 1
 */

import type { IsoUtcTimestamp, AppError } from "./common.ts";
import type {
  JobStatus,
  ChannelType,
  ChannelStatus,
  GroupRole,
  OperatingMode,
  RouteMode,
  AttributionStatus,
  LogSeverity,
} from "./enums.ts";
import type { AffiliateConverterMode } from "./affiliate.ts";

/**
 * Normalized source chat message stored in local SQLite database.
 * Table: `source_messages`
 */
export interface SourceMessage {
  id: string;
  account_id: string;
  group_id: string;
  external_message_id: string;
  sender_id: string;
  sender_name?: string;
  sender_is_self: boolean;
  raw_text_excerpt: string;
  content_hash: string;
  received_at: IsoUtcTimestamp;
}

/**
 * Parsed affiliate deal entity.
 * Table: `deals`
 */
export interface Deal {
  id: string;
  source_message_id?: string;
  raw_url: string;
  canonical_url: string;
  affiliate_url?: string;
  sub_id?: string | null;
  shop_id: string;
  item_id: string;
  display_model_id?: string;
  title?: string;
  price_amount?: number;
  price_currency?: string;
  original_caption?: string;
  edited_caption?: string;
  variant_warning?: string;
  attribution: AttributionStatus;
  status: JobStatus;
  created_at: IsoUtcTimestamp;
  updated_at: IsoUtcTimestamp;
}

/**
 * Outbox publishing job with durable lease state machine.
 * Table: `jobs`
 */
export interface Job {
  id: string;
  deal_id: string;
  route_id: string;
  destination_channel: ChannelType;
  destination_account_id: string;
  destination_group_id: string;
  status: JobStatus;
  payload_text: string;
  scheduled_at?: IsoUtcTimestamp | null;
  schedule_timezone?: string | null;
  lease_until?: IsoUtcTimestamp | null;
  attempts: number;
  last_error?: AppError | string | null;
  sent_at?: IsoUtcTimestamp | null;
  external_sent_message_id?: string | null;
  created_at: IsoUtcTimestamp;
  updated_at: IsoUtcTimestamp;
}

export const MAX_BROADCAST_TARGETS = 20;
export const MAX_BROADCAST_MESSAGE_LENGTH = 4000;

export interface BroadcastTarget {
  permission_id: string;
  channel: ChannelType;
  account_id: string;
  group_id: string;
}

/** A manually confirmed queue job with no deal or route. */
export interface BroadcastJob extends Omit<Job, "deal_id" | "route_id"> {
  broadcast_id: string;
  broadcast_permission_id: string;
  scheduled_at: IsoUtcTimestamp;
  schedule_timezone: "Asia/Ho_Chi_Minh";
}

/**
 * Group authorization record.
 * Table: `group_permissions`
 */
export interface GroupPermission {
  id: string;
  channel: ChannelType;
  account_id: string;
  group_id: string;
  group_name: string;
  role: GroupRole;
  enabled: boolean;
  authorized_at?: IsoUtcTimestamp;
  expires_at?: IsoUtcTimestamp | null;
  source_access_reason?: SourcePermissionReason | null;
  notes?: string;
}

/** Stable fail-closed reason codes returned for the source-ingestion permission gate. */
export type SourcePermissionReason =
  | "ACCOUNT_MISSING"
  | "CHANNEL_MISMATCH"
  | "SOURCE_PERMISSION_MISSING"
  | "SOURCE_PERMISSION_REVOKED"
  | "SOURCE_ROLE_REQUIRED"
  | "SOURCE_PERMISSION_DISABLED"
  | "SOURCE_EXPIRY_REQUIRED"
  | "SOURCE_EXPIRY_INVALID"
  | "SOURCE_CONSENT_EXPIRED";

/**
 * Channel connection account configuration and live status.
 * Table: `accounts`
 */
export interface ChannelAccount {
  id: string;
  channel: ChannelType;
  display_name: string;
  status: ChannelStatus;
  is_test_account: boolean;
  last_heartbeat?: IsoUtcTimestamp;
  last_error?: string;
  created_at: IsoUtcTimestamp;
}

/**
 * Route definition from source group to destination group.
 * Table: `routes`
 */
export interface RouteRule {
  id: string;
  name: string;
  source_channel: ChannelType;
  source_group_id: string;
  destination_channel: ChannelType;
  destination_group_id: string;
  mode: RouteMode;
  enabled: boolean;
  requires_approval: boolean;
  send_pacing_seconds: number;
  max_posts_per_hour: number;
  quiet_hours_start?: string; // HH:mm format (e.g. "23:00")
  quiet_hours_end?: string; // HH:mm format (e.g. "07:00")
  keyword_filters?: string[];
  created_at: IsoUtcTimestamp;
  updated_at: IsoUtcTimestamp;
}

/**
 * Audit log event record.
 * Table: `activity_events`
 */
export interface ActivityEvent {
  id: string;
  severity: LogSeverity;
  component: string;
  event_type: string;
  message: string;
  cause?: string | null;
  phase?: string | null;
  route_id?: string | null;
  job_id?: string | null;
  correlation_id?: string | null;
  trace_id?: string | null;
  details?: Record<string, unknown>;
  created_at: IsoUtcTimestamp;
}

/** A queue job enriched with its account-scoped source mapping for the history view. */
export interface HistoryRecord extends Omit<Job, "last_error"> {
  source_channel?: ChannelType | null;
  source_account_id?: string | null;
  source_group_id?: string | null;
  sub_id: string | null;
  last_error: string | null;
}

/** Job detail includes a bounded chronological timeline sanitized by AuditStore. */
export interface HistoryDetail extends HistoryRecord {
  timeline: ActivityEvent[];
  timeline_truncated: boolean;
}

export interface HistoryFilters {
  source_account_id?: string;
  source_channel?: ChannelType;
  source_group_id?: string;
  destination_account_id?: string;
  destination_channel?: ChannelType;
  destination_group_id?: string;
  route_id?: string;
  status?: JobStatus;
  sub_id?: string;
  from?: IsoUtcTimestamp;
  to?: IsoUtcTimestamp;
}

/** Current durable queue states; legacy JobStatus aliases are not valid history filters. */
export type HistoryStatus =
  | "PENDING_REVIEW"
  | "APPROVED"
  | "QUEUED"
  | "SENDING"
  | "SENT"
  | "FAILED"
  | "UNKNOWN"
  | "SKIPPED"
  | "CANCELLED";

/**
 * Shopee affiliate user profile.
 * Table: `affiliate_profiles`
 */
export interface AffiliateProfile {
  id: string;
  name: string;
  marketplace: "SHOPEE";
  affiliate_id: string;
  default_sub_id: string;
  converter_mode: AffiliateConverterMode;
  enabled: boolean;
  is_default: boolean;
  created_at: IsoUtcTimestamp;
}

/**
 * High-level system state summary.
 */
export interface AppStatusDto {
  schema_version: number;
  is_paused: boolean;
  operating_mode: OperatingMode;
  active_accounts_count: number;
  queued_jobs_count: number;
  unreviewed_deals_count: number;
  last_activity_at: IsoUtcTimestamp;
}

/**
 * Route dry-run evaluation result DTO.
 */
export interface DryRunResultDto {
  matched: boolean;
  reason?: string;
  parsed_urls: string[];
  variant_warning?: string;
  output_caption_preview?: string;
  would_queue: boolean;
}

/**
 * Message converter preview DTO.
 */
export interface ConversionPreviewDto {
  original_text: string;
  converted_text: string;
  urls_detected: Array<{
    raw_url: string;
    canonical_url: string;
    affiliate_url: string;
    attribution: AttributionStatus;
    variant_warning?: string;
  }>;
}
