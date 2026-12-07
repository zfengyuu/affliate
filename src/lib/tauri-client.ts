import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import {
  isValidIsoUtcTimestamp,
  MAX_BROADCAST_MESSAGE_LENGTH,
  MAX_BROADCAST_TARGETS,
} from "@bonbon/contracts";
import type { AppError } from "@bonbon/contracts";
import { z } from "zod";
import { TAURI_COMMANDS } from "@bonbon/contracts";
import type { IpcCommandSchema } from "@bonbon/contracts";

type CommandName = keyof IpcCommandSchema & string;
type ContractRequest<C extends CommandName> = IpcCommandSchema[C]["request"];
// IPC-v1 intends route IDs to be optional for create, but the shared intersection currently
// narrows that property back to required. Keep the published client aligned with the spec.
type Request<C extends CommandName> = C extends typeof TAURI_COMMANDS.SAVE_ROUTE
  ? Omit<ContractRequest<C>, "id"> & { id?: string }
  : ContractRequest<C>;
type Response<C extends CommandName> = IpcCommandSchema[C]["response"];
type InvokeFn = (
  command: string,
  args?: Record<string, unknown>,
) => Promise<unknown>;

const isoUtc = z
  .string()
  .refine(isValidIsoUtcTimestamp, "Expected a real ISO-8601 UTC timestamp");
const id = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_.:-]+$/);
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess(
    (value) => (value === null ? undefined : value),
    schema.optional(),
  );
const channel = z.enum(["MOCK", "ZALO_PERSONAL", "ZALO_GMF", "TELEGRAM"]);
const channelStatus = z.enum([
  "DISCONNECTED",
  "CONNECTING",
  "ONLINE",
  "DEGRADED",
  "QR_REQUIRED",
  "ERROR",
]);
const groupRole = z.enum([
  "UNAUTHORIZED",
  "SOURCE",
  "DESTINATION",
  "BIDIRECTIONAL",
]);
const routeMode = z.enum(["CROSS_GROUP_REPUBLISH", "IN_GROUP_REPLY"]);
const affiliateConverterMode = z.enum([
  "DRAFT_AN_REDIR",
  "OFFICIAL_API",
  "DISABLED",
]);
const jobStatus = z.enum([
  "PENDING_REVIEW",
  "FAILED",
  "UNKNOWN",
  "DETECTED",
  "PARSED",
  "NEEDS_REVIEW",
  "APPROVED",
  "QUEUED",
  "SENDING",
  "SENT",
  "RETRYABLE_FAILED",
  "FATAL_FAILED",
  "UNKNOWN_RESULT",
  "SKIPPED",
  "CANCELLED",
]);
const historyStatus = z.enum([
  "PENDING_REVIEW",
  "APPROVED",
  "QUEUED",
  "SENDING",
  "SENT",
  "FAILED",
  "UNKNOWN",
  "SKIPPED",
  "CANCELLED",
]);
const attribution = z.enum([
  "UNVERIFIED",
  "REDIRECT_TESTED",
  "DASHBOARD_CLICK_VERIFIED",
  "ORDER_VERIFIED",
  "COMMISSION_APPROVED",
]);
const severity = z.enum(["DEBUG", "INFO", "WARN", "ERROR"]);
const pagination = {
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).optional(),
};
const historyFilters = {
  source_account_id: optional(id),
  source_channel: optional(channel),
  source_group_id: optional(id),
  destination_account_id: optional(id),
  destination_channel: optional(channel),
  destination_group_id: optional(id),
  route_id: optional(id),
  status: historyStatus.optional(),
  sub_id: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/u)
    .optional(),
  from: optional(isoUtc),
  to: optional(isoUtc),
};
const validateHistoryRange = (
  request: {
    from?: string;
    to?: string;
    source_account_id?: string;
    source_group_id?: string;
    destination_account_id?: string;
    destination_group_id?: string;
  },
  context: z.RefinementCtx,
) => {
  if (
    request.from &&
    request.to &&
    Date.parse(request.from) > Date.parse(request.to)
  ) {
    context.addIssue({
      code: "custom",
      message: "History date range is reversed",
    });
  }
  if (request.source_group_id && !request.source_account_id) {
    context.addIssue({
      code: "custom",
      message: "Source group filters require a source account",
    });
  }
  if (request.destination_group_id && !request.destination_account_id) {
    context.addIssue({
      code: "custom",
      message: "Destination group filters require a destination account",
    });
  }
};
const appStatus = z.object({
  schema_version: z.literal(1),
  is_paused: z.boolean(),
  operating_mode: z.enum([
    "MANUAL_REVIEW",
    "SEMI_AUTO",
    "SCHEDULED_BATCH",
    "AUTO_ROUTING_PILOT",
  ]),
  active_accounts_count: z.number().int(),
  queued_jobs_count: z.number().int(),
  unreviewed_deals_count: z.number().int(),
  last_activity_at: isoUtc,
});
const account = z.object({
  id,
  channel,
  display_name: z.string(),
  status: channelStatus,
  is_test_account: z.boolean(),
  last_heartbeat: optional(isoUtc),
  last_error: optional(z.string()),
  created_at: isoUtc,
});
const sourcePermissionReason = z.enum([
  "ACCOUNT_MISSING",
  "CHANNEL_MISMATCH",
  "SOURCE_PERMISSION_MISSING",
  "SOURCE_PERMISSION_REVOKED",
  "SOURCE_ROLE_REQUIRED",
  "SOURCE_PERMISSION_DISABLED",
  "SOURCE_EXPIRY_REQUIRED",
  "SOURCE_EXPIRY_INVALID",
  "SOURCE_CONSENT_EXPIRED",
]);
const group = z.object({
  id,
  channel,
  account_id: id,
  group_id: id,
  group_name: z.string(),
  role: groupRole,
  enabled: z.boolean(),
  authorized_at: optional(isoUtc),
  expires_at: optional(isoUtc),
  source_access_reason: optional(sourcePermissionReason),
  notes: optional(z.string()),
});
const route = z.object({
  id,
  name: z.string(),
  source_channel: channel,
  source_group_id: id,
  destination_channel: channel,
  destination_group_id: id,
  mode: routeMode,
  enabled: z.boolean(),
  requires_approval: z.boolean(),
  send_pacing_seconds: z.number().int(),
  max_posts_per_hour: z.number().int(),
  quiet_hours_start: optional(z.string()),
  quiet_hours_end: optional(z.string()),
  keyword_filters: optional(z.array(z.string())),
  created_at: isoUtc,
  updated_at: isoUtc,
});
const affiliateProfile = z.object({
  id,
  name: z.string().min(1).max(200),
  marketplace: z.literal("SHOPEE"),
  affiliate_id: z.string().regex(/^[0-9]{1,20}$/u),
  default_sub_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u),
  converter_mode: affiliateConverterMode,
  enabled: z.boolean(),
  is_default: z.boolean(),
  created_at: isoUtc,
});
const deal = z.object({
  id,
  source_message_id: optional(id),
  raw_url: z.string(),
  canonical_url: z.string(),
  affiliate_url: optional(z.string()),
  sub_id: z.string().nullable().optional(),
  shop_id: z.string(),
  item_id: z.string(),
  display_model_id: optional(z.string()),
  title: optional(z.string()),
  price_amount: optional(z.number()),
  price_currency: optional(z.string()),
  original_caption: optional(z.string()),
  edited_caption: optional(z.string()),
  variant_warning: optional(z.string()),
  attribution,
  status: jobStatus,
  created_at: isoUtc,
  updated_at: isoUtc,
});
const appError = z.object({
  code: z.string(),
  message: z.string(),
  details: optional(z.record(z.string(), z.unknown())),
  retryable: z.boolean(),
  timestamp: isoUtc,
});
const job = z.object({
  id,
  deal_id: id,
  route_id: id,
  destination_channel: channel,
  destination_account_id: id,
  destination_group_id: id,
  status: jobStatus,
  payload_text: z.string(),
  scheduled_at: optional(isoUtc),
  schedule_timezone: optional(z.string()),
  lease_until: isoUtc.nullable().optional(),
  attempts: z.number().int(),
  last_error: z.union([appError, z.string()]).nullable().optional(),
  sent_at: isoUtc.nullable().optional(),
  external_sent_message_id: z.string().nullable().optional(),
  created_at: isoUtc,
  updated_at: isoUtc,
});
const broadcastJob = job.omit({ deal_id: true, route_id: true }).extend({
  broadcast_id: id,
  broadcast_permission_id: id,
  scheduled_at: isoUtc,
  schedule_timezone: z.literal("Asia/Ho_Chi_Minh"),
});
const activity = z.object({
  id,
  severity,
  component: z.string(),
  event_type: z.string(),
  message: z.string(),
  cause: optional(z.string()),
  phase: optional(z.string()),
  route_id: optional(id),
  job_id: optional(id),
  correlation_id: optional(id),
  trace_id: optional(id),
  details: optional(z.record(z.string(), z.unknown())),
  created_at: isoUtc,
});
const historyRecord = job.extend({
  source_channel: channel.nullable().optional(),
  source_account_id: id.nullable().optional(),
  source_group_id: id.nullable().optional(),
  sub_id: z.string().nullable(),
  last_error: z.string().nullable(),
});
const historyDetail = historyRecord.extend({
  timeline: z.array(activity),
  timeline_truncated: z.boolean(),
});
const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({
    items: z.array(item),
    total: z.number().int().nonnegative(),
    limit: z.number().int(),
    offset: z.number().int(),
    has_more: z.boolean(),
  });
const retentionDays = z.number().int().min(1).max(3650);
const cleanupSchedule = z.enum(["MANUAL", "DAILY", "WEEKLY"]);
const retentionPolicy = z.object({
  source_messages_days: retentionDays,
  deals_days: retentionDays,
  completed_jobs_days: retentionDays,
  activity_events_days: retentionDays,
  schedule: cleanupSchedule,
  is_default: z.boolean(),
  last_cleanup_at: optional(isoUtc),
});
const backupArtifact = z.object({
  id: z.string().uuid(),
  created_at: isoUtc,
  size_bytes: z.number().int().nonnegative().max(2_147_483_648),
});

const shopeeReportRange = { profile_id: id, from: isoUtc, to: isoUtc };
const validationId = z.string().regex(/^[0-9]{1,19}$/u);
const shopeeApiReportRow = z.strictObject({
  source: z.enum(["CONVERSION", "VALIDATED"]),
  affiliate_id: z.string().regex(/^[0-9]{1,20}$/u),
  conversion_id: validationId,
  purchase_at: isoUtc,
  net_commission: z.string().regex(/^-?[0-9]{1,24}(?:\.[0-9]{1,12})?$/u),
  imported_at: isoUtc,
  range_from: isoUtc,
  range_to: isoUtc,
  validation_id: validationId.nullable(),
});
const shopeeGrantResult = z.strictObject({ success: z.literal(true) });

const requestSchemas: { [K in CommandName]: z.ZodType<Request<K>> } = {
  [TAURI_COMMANDS.GET_APP_STATUS]: z.undefined(),
  [TAURI_COMMANDS.SET_KILL_SWITCH]: z.object({ paused: z.boolean() }),
  [TAURI_COMMANDS.LIST_ACCOUNTS]: z.undefined(),
  [TAURI_COMMANDS.CREATE_ZALO_PERSONAL_TEST_ACCOUNT]: z.object({
    display_name: z.string().trim().min(1).max(200),
    expected_user_id: z.string().regex(/^[0-9]{1,64}$/),
  }),
  [TAURI_COMMANDS.START_LOGIN]: z.object({ channel, account_id: id }),
  [TAURI_COMMANDS.GET_EPHEMERAL_QR]: z.object({ account_id: id }),
  [TAURI_COMMANDS.LOGOUT_ACCOUNT]: z.object({ account_id: id }),
  [TAURI_COMMANDS.SYNC_GROUPS]: z.object({ account_id: id }),
  [TAURI_COMMANDS.LIST_GROUPS]: z.object({
    account_id: id.optional(),
    role: groupRole.optional(),
  }),
  [TAURI_COMMANDS.SET_GROUP_PERMISSION]: z
    .object({
      account_id: id,
      group_id: id,
      role: groupRole,
      enabled: z.boolean(),
      notes: z.string().max(2000).optional(),
      expires_at: isoUtc.optional(),
    })
    .superRefine((request, context) => {
      const sourceRole =
        request.role === "SOURCE" || request.role === "BIDIRECTIONAL";
      if (sourceRole && !request.expires_at) {
        context.addIssue({
          code: "custom",
          path: ["expires_at"],
          message: "Source consent requires an explicit expiry.",
        });
      }
      if (
        sourceRole &&
        request.expires_at &&
        Date.parse(request.expires_at) <= Date.now()
      ) {
        context.addIssue({
          code: "custom",
          path: ["expires_at"],
          message: "Source consent expiry must be in the future.",
        });
      }
      if (!sourceRole && request.expires_at) {
        context.addIssue({
          code: "custom",
          path: ["expires_at"],
          message: "Expiry is only valid for source consent.",
        });
      }
    }),
  [TAURI_COMMANDS.LIST_ROUTES]: z.undefined(),
  [TAURI_COMMANDS.SAVE_ROUTE]: route
    .omit({ created_at: true, updated_at: true })
    .extend({ id: id.optional() }),
  [TAURI_COMMANDS.DELETE_ROUTE]: z.object({ id }),
  [TAURI_COMMANDS.DRY_RUN_ROUTE]: z.object({
    route_id: id,
    sample_text: z.string().max(4000),
  }),
  [TAURI_COMMANDS.PREVIEW_CONVERT]: z.object({
    input_text: z.string().max(4000),
    profile_id: id.optional(),
  }),
  [TAURI_COMMANDS.LIST_AFFILIATE_PROFILES]: z.object({
    ...pagination,
    marketplace: z.literal("SHOPEE").optional(),
    enabled: z.boolean().optional(),
  }),
  [TAURI_COMMANDS.CREATE_AFFILIATE_PROFILE]: z.object({
    id: id.optional(),
    name: z.string().min(1).max(200),
    marketplace: z.literal("SHOPEE"),
    affiliate_id: z.string().regex(/^[0-9]{1,20}$/u),
    default_sub_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u),
    converter_mode: affiliateConverterMode,
    enabled: z.boolean(),
    is_default: z.boolean(),
  }),
  [TAURI_COMMANDS.UPDATE_AFFILIATE_PROFILE]: z.object({
    id,
    name: z.string().min(1).max(200),
    marketplace: z.literal("SHOPEE"),
    affiliate_id: z.string().regex(/^[0-9]{1,20}$/u),
    default_sub_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u),
    converter_mode: affiliateConverterMode,
    enabled: z.boolean(),
    is_default: z.boolean(),
  }),
  [TAURI_COMMANDS.DELETE_AFFILIATE_PROFILE]: z.object({ id }),
  [TAURI_COMMANDS.CONVERT_DEAL]: z.object({ id, profile_id: id }),
  [TAURI_COMMANDS.LIST_DEALS]: z.object({
    ...pagination,
    status: jobStatus.optional(),
  }),
  [TAURI_COMMANDS.GET_DEAL]: z.object({ id }),
  [TAURI_COMMANDS.UPDATE_DEAL]: z.object({
    id,
    edited_caption: z.string().max(4000).optional(),
  }),
  [TAURI_COMMANDS.APPROVE_DEAL]: z.object({
    id,
    allow_publish: z.literal(true),
  }),
  [TAURI_COMMANDS.REJECT_DEAL]: z.object({
    id,
    reason: z.string().max(1000).optional(),
  }),
  [TAURI_COMMANDS.UNDO_SKIP_DEAL]: z.object({
    id,
    expected_updated_at: isoUtc,
  }),
  [TAURI_COMMANDS.SCHEDULE_DEAL]: z.object({
    id,
    scheduled_at: isoUtc,
    schedule_timezone: z.literal("Asia/Ho_Chi_Minh"),
    allow_publish: z.literal(true),
  }),
  [TAURI_COMMANDS.SIMULATE_MOCK_SEND]: z.object({ id }),
  [TAURI_COMMANDS.CREATE_BROADCAST]: z.object({
    id,
    message: z.string().min(1).max(MAX_BROADCAST_MESSAGE_LENGTH),
    scheduled_at: isoUtc,
    schedule_timezone: z.literal("Asia/Ho_Chi_Minh"),
    confirmed_targets: z
      .array(
        z.object({
          permission_id: id,
          channel,
          account_id: id,
          group_id: id,
        }),
      )
      .min(1)
      .max(MAX_BROADCAST_TARGETS),
  }),
  [TAURI_COMMANDS.LIST_BROADCAST_JOBS]: z.object(pagination),
  [TAURI_COMMANDS.APPROVE_BROADCAST_JOB]: z.object({
    id,
    allow_publish: z.literal(true),
  }),
  [TAURI_COMMANDS.CANCEL_BROADCAST_JOB]: z.object({ id }),
  [TAURI_COMMANDS.LIST_JOBS]: z
    .object({
      ...pagination,
      ...historyFilters,
    })
    .superRefine(validateHistoryRange),
  [TAURI_COMMANDS.GET_JOB]: z.object({ id }),
  [TAURI_COMMANDS.RECONCILE_JOB]: z.object({
    id,
    action: z.enum(["CONFIRM_SENT", "RETRY_DISPATCH", "MARK_FAILED"]),
    external_message_id: z.string().max(512).optional(),
  }),
  [TAURI_COMMANDS.CANCEL_JOB]: z.object({ id }),
  [TAURI_COMMANDS.LIST_ACTIVITY]: z.object({
    ...pagination,
    severity: severity.optional(),
  }),
  [TAURI_COMMANDS.GET_LOCAL_ACTIVITY_SUMMARY]: z
    .object({ from: isoUtc, to: isoUtc })
    .strict(),
  [TAURI_COMMANDS.SHOPEE_REPORT_STATUS]: z.strictObject({
    ...shopeeReportRange,
    page: z.number().int().min(0).max(100_000),
  }),
  [TAURI_COMMANDS.GRANT_SHOPEE_REPORT]: z.strictObject({
    profile_id: id,
    app_id: z.string().regex(/^[0-9]{1,32}$/u),
    app_secret: z
      .string()
      .min(1)
      .max(512)
      .regex(/^[^\s\p{Cc}]+$/u),
    consent: z.literal(true),
  }),
  [TAURI_COMMANDS.REVOKE_SHOPEE_REPORT]: z.strictObject({ profile_id: id }),
  [TAURI_COMMANDS.SYNC_SHOPEE_REPORT]: z.discriminatedUnion("source", [
    z.strictObject({ ...shopeeReportRange, source: z.literal("CONVERSION") }),
    z.strictObject({
      ...shopeeReportRange,
      source: z.literal("VALIDATED"),
      validation_id: validationId,
    }),
  ]),
  [TAURI_COMMANDS.EXPORT_ACTIVITY]: z
    .object({
      kind: z.enum(["ACTIVITY", "HISTORY"]).optional(),
      ...historyFilters,
    })
    .superRefine((request, context) => {
      validateHistoryRange(request, context);
      const historyOnly = [
        "source_account_id",
        "source_channel",
        "source_group_id",
        "destination_account_id",
        "destination_channel",
        "destination_group_id",
        "route_id",
        "status",
        "sub_id",
      ] as const;
      if (request.kind !== "HISTORY" && (!request.from || !request.to)) {
        context.addIssue({
          code: "custom",
          message: "Activity export requires both dates",
        });
      }
      if (
        request.kind !== "HISTORY" &&
        historyOnly.some((key) => request[key] !== undefined)
      ) {
        context.addIssue({
          code: "custom",
          message: "History filters require HISTORY export",
        });
      }
    }),
  [TAURI_COMMANDS.PURGE_DATA]: z.object({
    target: z.enum(["EXPIRED", "ALL_MESSAGES", "ALL_HISTORY"]),
    older_than_days: z.number().int().min(1).max(3650).optional(),
  }),
  [TAURI_COMMANDS.BACKUP_DATABASE]: z.undefined(),
  [TAURI_COMMANDS.LIST_BACKUPS]: z.undefined(),
  [TAURI_COMMANDS.RESTORE_DATABASE]: z.object({ backup_id: z.string().uuid() }),
  [TAURI_COMMANDS.GET_RETENTION_POLICY]: z.undefined(),
  [TAURI_COMMANDS.SET_RETENTION_POLICY]: z.object({
    source_messages_days: retentionDays,
    deals_days: retentionDays,
    completed_jobs_days: retentionDays,
    activity_events_days: retentionDays,
    schedule: cleanupSchedule,
  }),
  [TAURI_COMMANDS.RUN_RETENTION_CLEANUP]: z.undefined(),
  [TAURI_COMMANDS.CLEANUP_ACTIVITY_EXPORTS]: z.undefined(),
};

const responseSchemas: { [K in CommandName]: z.ZodType<Response<K>> } = {
  [TAURI_COMMANDS.GET_APP_STATUS]: appStatus,
  [TAURI_COMMANDS.SET_KILL_SWITCH]: appStatus,
  [TAURI_COMMANDS.LIST_ACCOUNTS]: z.array(account),
  [TAURI_COMMANDS.CREATE_ZALO_PERSONAL_TEST_ACCOUNT]: account,
  [TAURI_COMMANDS.START_LOGIN]: z.object({
    session_started: z.boolean(),
    qr_required: z.boolean(),
  }),
  [TAURI_COMMANDS.GET_EPHEMERAL_QR]: z.object({
    account_id: id,
    qr_image: z.string().startsWith("data:image/png;base64,").max(100_000),
    expires_in_seconds: z.number().int().positive().max(100),
  }),
  [TAURI_COMMANDS.LOGOUT_ACCOUNT]: z.object({ success: z.boolean() }),
  [TAURI_COMMANDS.SYNC_GROUPS]: z.array(group),
  [TAURI_COMMANDS.LIST_GROUPS]: z.array(group),
  [TAURI_COMMANDS.SET_GROUP_PERMISSION]: group,
  [TAURI_COMMANDS.LIST_ROUTES]: z.array(route),
  [TAURI_COMMANDS.SAVE_ROUTE]: route,
  [TAURI_COMMANDS.DELETE_ROUTE]: z.object({ success: z.boolean() }),
  [TAURI_COMMANDS.DRY_RUN_ROUTE]: z.object({
    matched: z.boolean(),
    reason: z.string().optional(),
    parsed_urls: z.array(z.string()),
    variant_warning: z.string().optional(),
    output_caption_preview: z.string().optional(),
    would_queue: z.boolean(),
  }),
  [TAURI_COMMANDS.PREVIEW_CONVERT]: z.object({
    original_text: z.string(),
    converted_text: z.string(),
    urls_detected: z.array(
      z.object({
        raw_url: z.string(),
        canonical_url: z.string(),
        affiliate_url: z.string(),
        attribution,
        variant_warning: z.string().optional(),
      }),
    ),
  }),
  [TAURI_COMMANDS.LIST_AFFILIATE_PROFILES]: pageOf(affiliateProfile),
  [TAURI_COMMANDS.CREATE_AFFILIATE_PROFILE]: affiliateProfile,
  [TAURI_COMMANDS.UPDATE_AFFILIATE_PROFILE]: affiliateProfile,
  [TAURI_COMMANDS.DELETE_AFFILIATE_PROFILE]: z.object({ success: z.boolean() }),
  [TAURI_COMMANDS.CONVERT_DEAL]: deal,
  [TAURI_COMMANDS.LIST_DEALS]: pageOf(deal),
  [TAURI_COMMANDS.GET_DEAL]: deal,
  [TAURI_COMMANDS.UPDATE_DEAL]: deal,
  [TAURI_COMMANDS.APPROVE_DEAL]: z.object({
    deal,
    jobs_queued: z.number().int().nonnegative(),
  }),
  [TAURI_COMMANDS.REJECT_DEAL]: deal,
  [TAURI_COMMANDS.UNDO_SKIP_DEAL]: deal,
  [TAURI_COMMANDS.SCHEDULE_DEAL]: z.object({
    deal,
    jobs_queued: z.number().int().positive(),
  }),
  [TAURI_COMMANDS.SIMULATE_MOCK_SEND]: job,
  [TAURI_COMMANDS.CREATE_BROADCAST]: z
    .array(broadcastJob)
    .min(1)
    .max(MAX_BROADCAST_TARGETS),
  [TAURI_COMMANDS.LIST_BROADCAST_JOBS]: pageOf(broadcastJob),
  [TAURI_COMMANDS.APPROVE_BROADCAST_JOB]: broadcastJob,
  [TAURI_COMMANDS.CANCEL_BROADCAST_JOB]: broadcastJob,
  [TAURI_COMMANDS.LIST_JOBS]: pageOf(historyRecord),
  [TAURI_COMMANDS.GET_JOB]: historyDetail,
  [TAURI_COMMANDS.RECONCILE_JOB]: job,
  [TAURI_COMMANDS.CANCEL_JOB]: job,
  [TAURI_COMMANDS.LIST_ACTIVITY]: pageOf(activity),
  [TAURI_COMMANDS.GET_LOCAL_ACTIVITY_SUMMARY]: z
    .object({
      approved: z.number().int().nonnegative(),
      sent: z.number().int().nonnegative(),
      simulated: z.number().int().nonnegative(),
      failed: z.number().int().nonnegative(),
      unknown: z.number().int().nonnegative(),
    })
    .strict(),
  [TAURI_COMMANDS.SHOPEE_REPORT_STATUS]: z.strictObject({
    grant: z.enum(["OFF", "ACTIVE", "REVOCATION_REQUIRED"]),
    rows: z.array(shopeeApiReportRow).max(25),
    has_more: z.boolean(),
  }),
  [TAURI_COMMANDS.GRANT_SHOPEE_REPORT]: shopeeGrantResult,
  [TAURI_COMMANDS.REVOKE_SHOPEE_REPORT]: shopeeGrantResult,
  [TAURI_COMMANDS.SYNC_SHOPEE_REPORT]: z
    .strictObject({
      received: z.number().int().nonnegative(),
      changed: z.number().int().nonnegative(),
    })
    .nullable(),
  [TAURI_COMMANDS.EXPORT_ACTIVITY]: z.object({
    csv_path: z.string(),
    row_count: z.number().int().nonnegative(),
    truncated: z.boolean().optional(),
  }),
  [TAURI_COMMANDS.PURGE_DATA]: z.object({
    rows_deleted: z.number().int().nonnegative(),
    vacuum_completed: z.boolean(),
  }),
  [TAURI_COMMANDS.BACKUP_DATABASE]: backupArtifact,
  [TAURI_COMMANDS.LIST_BACKUPS]: z.array(backupArtifact),
  [TAURI_COMMANDS.RESTORE_DATABASE]: z.object({
    restored: z.boolean(),
    accounts_disconnected: z.number().int().nonnegative(),
  }),
  [TAURI_COMMANDS.GET_RETENTION_POLICY]: retentionPolicy,
  [TAURI_COMMANDS.SET_RETENTION_POLICY]: retentionPolicy,
  [TAURI_COMMANDS.RUN_RETENTION_CLEANUP]: z.object({
    policy: retentionPolicy,
    completed_at: isoUtc,
    jobs_deleted: z.number().int().nonnegative(),
    deals_deleted: z.number().int().nonnegative(),
    source_messages_deleted: z.number().int().nonnegative(),
    activity_events_deleted: z.number().int().nonnegative(),
  }),
  [TAURI_COMMANDS.CLEANUP_ACTIVITY_EXPORTS]: z.object({
    deleted_files: z.array(z.string()),
    deleted_count: z.number().int().nonnegative(),
    bytes_freed: z.number().int().nonnegative(),
  }),
};

export class TauriClientError extends Error {
  readonly appError: AppError;

  constructor(appError: AppError) {
    super(appError.message);
    this.name = "TauriClientError";
    this.appError = appError;
  }
}

function localError(code: string, message: string): AppError {
  return {
    code,
    message,
    retryable: false,
    timestamp: new Date().toISOString() as AppError["timestamp"],
  };
}

function normalizeInvokeError(error: unknown): AppError {
  const parsed = appError.safeParse(error);
  if (parsed.success) {
    return {
      code: parsed.data.code,
      message: redactSensitiveText(parsed.data.message).slice(0, 500),
      retryable: parsed.data.retryable,
      timestamp: parsed.data.timestamp,
    };
  }
  return localError("INTERNAL_ERROR", "Không thể hoàn tất thao tác IPC.");
}

function redactSensitiveText(value: string): string {
  return value
    .replace(
      /((?:authorization|proxy-authorization)\s*[:=]\s*(?:bearer|basic)\s+)[A-Za-z0-9._~+/-]+=*/gi,
      "$1[REDACTED]",
    )
    .replace(
      /((?:password|passphrase|token|access[_-]?token|refresh[_-]?token|api[_-]?key|secret(?:[_-]?key)?|session(?:[_-]?(?:id|key))?|authorization|bot[_-]?token|client[_-]?secret)\s*[:=]\s*)(?:"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|[^\s,;&]+)/gi,
      "$1[REDACTED]",
    )
    .replace(/([?&][^=&#\s]+=)[^&#\s]*/g, "$1[REDACTED]");
}

export function createTauriClient(
  invoke: InvokeFn = tauriInvoke,
  isAvailable: () => boolean = () =>
    typeof window !== "undefined" && "__TAURI_INTERNALS__" in window,
) {
  async function call<C extends CommandName>(
    command: C,
    request: Request<C>,
  ): Promise<Response<C>> {
    const safeRequest = requestSchemas[command].parse(request);
    if (!isAvailable()) {
      throw new TauriClientError(
        localError(
          "CONNECTOR_UNAVAILABLE",
          "Ứng dụng này chưa được mở trong Tauri WebView.",
        ),
      );
    }
    try {
      const args = request === undefined ? undefined : { request: safeRequest };
      const raw = await invoke(command, args);
      return responseSchemas[command].parse(raw);
    } catch (error) {
      if (error instanceof z.ZodError) throw error;
      throw new TauriClientError(normalizeInvokeError(error));
    }
  }

  return {
    call,
    getAppStatus: () => call(TAURI_COMMANDS.GET_APP_STATUS, undefined),
    setKillSwitch: (request: Request<typeof TAURI_COMMANDS.SET_KILL_SWITCH>) =>
      call(TAURI_COMMANDS.SET_KILL_SWITCH, request),
    listAccounts: () => call(TAURI_COMMANDS.LIST_ACCOUNTS, undefined),
    createZaloPersonalTestAccount: (
      request: Request<typeof TAURI_COMMANDS.CREATE_ZALO_PERSONAL_TEST_ACCOUNT>,
    ) => call(TAURI_COMMANDS.CREATE_ZALO_PERSONAL_TEST_ACCOUNT, request),
    startLogin: (request: Request<typeof TAURI_COMMANDS.START_LOGIN>) =>
      call(TAURI_COMMANDS.START_LOGIN, request),
    getEphemeralQr: (
      request: Request<typeof TAURI_COMMANDS.GET_EPHEMERAL_QR>,
    ) => call(TAURI_COMMANDS.GET_EPHEMERAL_QR, request),
    logoutAccount: (request: Request<typeof TAURI_COMMANDS.LOGOUT_ACCOUNT>) =>
      call(TAURI_COMMANDS.LOGOUT_ACCOUNT, request),
    syncGroups: (request: Request<typeof TAURI_COMMANDS.SYNC_GROUPS>) =>
      call(TAURI_COMMANDS.SYNC_GROUPS, request),
    listGroups: (request: Request<typeof TAURI_COMMANDS.LIST_GROUPS>) =>
      call(TAURI_COMMANDS.LIST_GROUPS, request),
    setGroupPermission: (
      request: Request<typeof TAURI_COMMANDS.SET_GROUP_PERMISSION>,
    ) => call(TAURI_COMMANDS.SET_GROUP_PERMISSION, request),
    listRoutes: () => call(TAURI_COMMANDS.LIST_ROUTES, undefined),
    saveRoute: (request: Request<typeof TAURI_COMMANDS.SAVE_ROUTE>) =>
      call(TAURI_COMMANDS.SAVE_ROUTE, request),
    deleteRoute: (request: Request<typeof TAURI_COMMANDS.DELETE_ROUTE>) =>
      call(TAURI_COMMANDS.DELETE_ROUTE, request),
    dryRunRoute: (request: Request<typeof TAURI_COMMANDS.DRY_RUN_ROUTE>) =>
      call(TAURI_COMMANDS.DRY_RUN_ROUTE, request),
    previewConvert: (request: Request<typeof TAURI_COMMANDS.PREVIEW_CONVERT>) =>
      call(TAURI_COMMANDS.PREVIEW_CONVERT, request),
    listAffiliateProfiles: (
      request: Request<typeof TAURI_COMMANDS.LIST_AFFILIATE_PROFILES> = {},
    ) => call(TAURI_COMMANDS.LIST_AFFILIATE_PROFILES, request),
    createAffiliateProfile: (
      request: Request<typeof TAURI_COMMANDS.CREATE_AFFILIATE_PROFILE>,
    ) => call(TAURI_COMMANDS.CREATE_AFFILIATE_PROFILE, request),
    updateAffiliateProfile: (
      request: Request<typeof TAURI_COMMANDS.UPDATE_AFFILIATE_PROFILE>,
    ) => call(TAURI_COMMANDS.UPDATE_AFFILIATE_PROFILE, request),
    deleteAffiliateProfile: (
      request: Request<typeof TAURI_COMMANDS.DELETE_AFFILIATE_PROFILE>,
    ) => call(TAURI_COMMANDS.DELETE_AFFILIATE_PROFILE, request),
    convertDeal: (request: Request<typeof TAURI_COMMANDS.CONVERT_DEAL>) =>
      call(TAURI_COMMANDS.CONVERT_DEAL, request),
    listDeals: (request: Request<typeof TAURI_COMMANDS.LIST_DEALS>) =>
      call(TAURI_COMMANDS.LIST_DEALS, request),
    getDeal: (request: Request<typeof TAURI_COMMANDS.GET_DEAL>) =>
      call(TAURI_COMMANDS.GET_DEAL, request),
    updateDeal: (request: Request<typeof TAURI_COMMANDS.UPDATE_DEAL>) =>
      call(TAURI_COMMANDS.UPDATE_DEAL, request),
    approveDeal: (request: Request<typeof TAURI_COMMANDS.APPROVE_DEAL>) =>
      call(TAURI_COMMANDS.APPROVE_DEAL, request),
    rejectDeal: (request: Request<typeof TAURI_COMMANDS.REJECT_DEAL>) =>
      call(TAURI_COMMANDS.REJECT_DEAL, request),
    undoSkipDeal: (request: Request<typeof TAURI_COMMANDS.UNDO_SKIP_DEAL>) =>
      call(TAURI_COMMANDS.UNDO_SKIP_DEAL, request),
    scheduleDeal: (request: Request<typeof TAURI_COMMANDS.SCHEDULE_DEAL>) =>
      call(TAURI_COMMANDS.SCHEDULE_DEAL, request),
    createBroadcast: (
      request: Request<typeof TAURI_COMMANDS.CREATE_BROADCAST>,
    ) => call(TAURI_COMMANDS.CREATE_BROADCAST, request),
    listBroadcastJobs: (
      request: Request<typeof TAURI_COMMANDS.LIST_BROADCAST_JOBS>,
    ) => call(TAURI_COMMANDS.LIST_BROADCAST_JOBS, request),
    approveBroadcastJob: (
      request: Request<typeof TAURI_COMMANDS.APPROVE_BROADCAST_JOB>,
    ) => call(TAURI_COMMANDS.APPROVE_BROADCAST_JOB, request),
    cancelBroadcastJob: (
      request: Request<typeof TAURI_COMMANDS.CANCEL_BROADCAST_JOB>,
    ) => call(TAURI_COMMANDS.CANCEL_BROADCAST_JOB, request),
    simulateMockSend: (
      request: Request<typeof TAURI_COMMANDS.SIMULATE_MOCK_SEND>,
    ) => call(TAURI_COMMANDS.SIMULATE_MOCK_SEND, request),
    listJobs: (request: Request<typeof TAURI_COMMANDS.LIST_JOBS>) =>
      call(TAURI_COMMANDS.LIST_JOBS, request),
    getJob: (request: Request<typeof TAURI_COMMANDS.GET_JOB>) =>
      call(TAURI_COMMANDS.GET_JOB, request),
    reconcileJob: (request: Request<typeof TAURI_COMMANDS.RECONCILE_JOB>) =>
      call(TAURI_COMMANDS.RECONCILE_JOB, request),
    cancelJob: (request: Request<typeof TAURI_COMMANDS.CANCEL_JOB>) =>
      call(TAURI_COMMANDS.CANCEL_JOB, request),
    listActivity: (request: Request<typeof TAURI_COMMANDS.LIST_ACTIVITY>) =>
      call(TAURI_COMMANDS.LIST_ACTIVITY, request),
    getLocalActivitySummary: (
      request: Request<typeof TAURI_COMMANDS.GET_LOCAL_ACTIVITY_SUMMARY>,
    ) => call(TAURI_COMMANDS.GET_LOCAL_ACTIVITY_SUMMARY, request),
    shopeeReportStatus: (
      request: Request<typeof TAURI_COMMANDS.SHOPEE_REPORT_STATUS>,
    ) => call(TAURI_COMMANDS.SHOPEE_REPORT_STATUS, request),
    grantShopeeReport: (
      request: Request<typeof TAURI_COMMANDS.GRANT_SHOPEE_REPORT>,
    ) => call(TAURI_COMMANDS.GRANT_SHOPEE_REPORT, request),
    revokeShopeeReport: (
      request: Request<typeof TAURI_COMMANDS.REVOKE_SHOPEE_REPORT>,
    ) => call(TAURI_COMMANDS.REVOKE_SHOPEE_REPORT, request),
    syncShopeeReport: (
      request: Request<typeof TAURI_COMMANDS.SYNC_SHOPEE_REPORT>,
    ) => call(TAURI_COMMANDS.SYNC_SHOPEE_REPORT, request),
    exportActivity: (request: Request<typeof TAURI_COMMANDS.EXPORT_ACTIVITY>) =>
      call(TAURI_COMMANDS.EXPORT_ACTIVITY, request),
    purgeData: (request: Request<typeof TAURI_COMMANDS.PURGE_DATA>) =>
      call(TAURI_COMMANDS.PURGE_DATA, request),
    backupDatabase: () => call(TAURI_COMMANDS.BACKUP_DATABASE, undefined),
    listBackups: () => call(TAURI_COMMANDS.LIST_BACKUPS, undefined),
    restoreDatabase: (
      request: Request<typeof TAURI_COMMANDS.RESTORE_DATABASE>,
    ) => call(TAURI_COMMANDS.RESTORE_DATABASE, request),
    getRetentionPolicy: () =>
      call(TAURI_COMMANDS.GET_RETENTION_POLICY, undefined),
    setRetentionPolicy: (
      request: Request<typeof TAURI_COMMANDS.SET_RETENTION_POLICY>,
    ) => call(TAURI_COMMANDS.SET_RETENTION_POLICY, request),
    runRetentionCleanup: () =>
      call(TAURI_COMMANDS.RUN_RETENTION_CLEANUP, undefined),
    cleanupActivityExports: () =>
      call(TAURI_COMMANDS.CLEANUP_ACTIVITY_EXPORTS, undefined),
  };
}

export const tauriClient = createTauriClient();
