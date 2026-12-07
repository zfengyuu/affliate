/**
 * Bòn Bon Automation — Shared Contracts: Tauri IPC Interface
 * Schema Version: 1
 *
 * Defines the strict, typed IPC contract between React UI (frontend)
 * and Rust Core (backend).
 */

import type {
  IsoUtcTimestamp,
  PaginatedResponse,
  PaginationQuery,
} from "./common.ts";
import type {
  ChannelType,
  GroupRole,
  JobStatus,
  LogSeverity,
} from "./enums.ts";
import type {
  Deal,
  Job,
  BroadcastJob,
  BroadcastTarget,
  GroupPermission,
  ChannelAccount,
  RouteRule,
  ActivityEvent,
  HistoryDetail,
  HistoryFilters,
  HistoryRecord,
  AffiliateProfile,
  AppStatusDto,
  DryRunResultDto,
  ConversionPreviewDto,
} from "./models.ts";

export type ShopeeReportSource = "CONVERSION" | "VALIDATED";

export type ShopeeApiReportRow = {
  source: ShopeeReportSource;
  affiliate_id: string;
  conversion_id: string;
  purchase_at: IsoUtcTimestamp;
  net_commission: string;
  imported_at: IsoUtcTimestamp;
  range_from: IsoUtcTimestamp;
  range_to: IsoUtcTimestamp;
  validation_id: string | null;
};

export type ShopeeApiReportStatus = {
  grant: "OFF" | "ACTIVE" | "REVOCATION_REQUIRED";
  rows: ShopeeApiReportRow[];
  has_more: boolean;
};

type ShopeeReportRange = {
  profile_id: string;
  from: IsoUtcTimestamp;
  to: IsoUtcTimestamp;
};

/**
 * Canonical Tauri IPC Command Names.
 */
export const TAURI_COMMANDS = {
  GET_APP_STATUS: "get_app_status",
  SET_KILL_SWITCH: "set_kill_switch",
  LIST_ACCOUNTS: "list_accounts",
  CREATE_ZALO_PERSONAL_TEST_ACCOUNT: "create_zalo_personal_test_account",
  START_LOGIN: "start_login",
  GET_EPHEMERAL_QR: "get_ephemeral_qr",
  LOGOUT_ACCOUNT: "logout_account",
  SYNC_GROUPS: "sync_groups",
  LIST_GROUPS: "list_groups",
  SET_GROUP_PERMISSION: "set_group_permission",
  LIST_ROUTES: "list_routes",
  SAVE_ROUTE: "save_route",
  DELETE_ROUTE: "delete_route",
  DRY_RUN_ROUTE: "dry_run_route",
  PREVIEW_CONVERT: "preview_convert",
  LIST_AFFILIATE_PROFILES: "list_affiliate_profiles",
  CREATE_AFFILIATE_PROFILE: "create_affiliate_profile",
  UPDATE_AFFILIATE_PROFILE: "update_affiliate_profile",
  DELETE_AFFILIATE_PROFILE: "delete_affiliate_profile",
  CONVERT_DEAL: "convert_deal",
  LIST_DEALS: "list_deals",
  GET_DEAL: "get_deal",
  UPDATE_DEAL: "update_deal",
  APPROVE_DEAL: "approve_deal",
  REJECT_DEAL: "reject_deal",
  UNDO_SKIP_DEAL: "undo_skip_deal",
  SCHEDULE_DEAL: "schedule_deal",
  CREATE_BROADCAST: "create_broadcast",
  LIST_BROADCAST_JOBS: "list_broadcast_jobs",
  APPROVE_BROADCAST_JOB: "approve_broadcast_job",
  CANCEL_BROADCAST_JOB: "cancel_broadcast_job",
  SIMULATE_MOCK_SEND: "simulate_mock_send",
  LIST_JOBS: "list_jobs",
  GET_JOB: "get_job",
  RECONCILE_JOB: "reconcile_job",
  CANCEL_JOB: "cancel_job",
  LIST_ACTIVITY: "list_activity",
  GET_LOCAL_ACTIVITY_SUMMARY: "get_local_activity_summary",
  SHOPEE_REPORT_STATUS: "shopee_report_status",
  GRANT_SHOPEE_REPORT: "grant_shopee_report",
  REVOKE_SHOPEE_REPORT: "revoke_shopee_report",
  SYNC_SHOPEE_REPORT: "sync_shopee_report",
  EXPORT_ACTIVITY: "export_activity",
  PURGE_DATA: "purge_data",
  BACKUP_DATABASE: "backup_database",
  LIST_BACKUPS: "list_backups",
  RESTORE_DATABASE: "restore_database",
  GET_RETENTION_POLICY: "get_retention_policy",
  SET_RETENTION_POLICY: "set_retention_policy",
  RUN_RETENTION_CLEANUP: "run_retention_cleanup",
  CLEANUP_ACTIVITY_EXPORTS: "cleanup_activity_exports",
} as const;
export type TauriCommandName =
  (typeof TAURI_COMMANDS)[keyof typeof TAURI_COMMANDS];

/**
 * Canonical Tauri IPC Event Names.
 * Zero-Secret Policy: No event payload may contain cookies, tokens, or QR login text.
 */
export const TAURI_EVENTS = {
  APP_STATUS_CHANGED: "bonbon://app-status-changed",
  CONNECTOR_STATUS_CHANGED: "bonbon://connector-status-changed",
  DEAL_CREATED: "bonbon://deal-created",
  DEAL_UPDATED: "bonbon://deal-updated",
  JOB_STATUS_CHANGED: "bonbon://job-status-changed",
  ACTIVITY_LOGGED: "bonbon://activity-logged",
} as const;
export type TauriEventName = (typeof TAURI_EVENTS)[keyof typeof TAURI_EVENTS];

/**
 * Command Request and Response mappings.
 */
export interface IpcCommandSchema {
  [TAURI_COMMANDS.GET_APP_STATUS]: {
    request: void;
    response: AppStatusDto;
  };
  [TAURI_COMMANDS.SET_KILL_SWITCH]: {
    request: { paused: boolean };
    response: AppStatusDto;
  };
  [TAURI_COMMANDS.LIST_ACCOUNTS]: {
    request: void;
    response: ChannelAccount[];
  };
  [TAURI_COMMANDS.CREATE_ZALO_PERSONAL_TEST_ACCOUNT]: {
    request: { display_name: string; expected_user_id: string };
    response: ChannelAccount;
  };
  [TAURI_COMMANDS.START_LOGIN]: {
    request: { channel: ChannelType; account_id: string };
    response: { session_started: boolean; qr_required: boolean };
  };
  [TAURI_COMMANDS.GET_EPHEMERAL_QR]: {
    request: { account_id: string };
    response: {
      account_id: string;
      /** One-time image data, held in UI memory and cleared when the dialog closes. */
      qr_image: string;
      expires_in_seconds: number;
    };
  };
  [TAURI_COMMANDS.LOGOUT_ACCOUNT]: {
    request: { account_id: string };
    response: { success: boolean };
  };
  [TAURI_COMMANDS.SYNC_GROUPS]: {
    request: { account_id: string };
    response: GroupPermission[];
  };
  [TAURI_COMMANDS.LIST_GROUPS]: {
    request: { account_id?: string; role?: GroupRole };
    response: GroupPermission[];
  };
  [TAURI_COMMANDS.SET_GROUP_PERMISSION]: {
    request: {
      account_id: string;
      group_id: string;
      role: GroupRole;
      enabled: boolean;
      notes?: string;
      expires_at?: IsoUtcTimestamp;
    };
    response: GroupPermission;
  };
  [TAURI_COMMANDS.LIST_ROUTES]: {
    request: void;
    response: RouteRule[];
  };
  [TAURI_COMMANDS.SAVE_ROUTE]: {
    request: Omit<RouteRule, "created_at" | "updated_at"> & { id?: string };
    response: RouteRule;
  };
  [TAURI_COMMANDS.DELETE_ROUTE]: {
    request: { id: string };
    response: { success: boolean };
  };
  [TAURI_COMMANDS.DRY_RUN_ROUTE]: {
    request: { route_id: string; sample_text: string };
    response: DryRunResultDto;
  };
  [TAURI_COMMANDS.PREVIEW_CONVERT]: {
    request: { input_text: string; profile_id?: string };
    response: ConversionPreviewDto;
  };
  [TAURI_COMMANDS.LIST_AFFILIATE_PROFILES]: {
    request: PaginationQuery & { marketplace?: "SHOPEE"; enabled?: boolean };
    response: PaginatedResponse<AffiliateProfile>;
  };
  [TAURI_COMMANDS.CREATE_AFFILIATE_PROFILE]: {
    request: Omit<AffiliateProfile, "created_at" | "id"> & { id?: string };
    response: AffiliateProfile;
  };
  [TAURI_COMMANDS.UPDATE_AFFILIATE_PROFILE]: {
    request: Omit<AffiliateProfile, "created_at">;
    response: AffiliateProfile;
  };
  [TAURI_COMMANDS.DELETE_AFFILIATE_PROFILE]: {
    request: { id: string };
    response: { success: boolean };
  };
  [TAURI_COMMANDS.CONVERT_DEAL]: {
    request: { id: string; profile_id: string };
    response: Deal;
  };
  [TAURI_COMMANDS.LIST_DEALS]: {
    request: PaginationQuery & { status?: JobStatus };
    response: PaginatedResponse<Deal>;
  };
  [TAURI_COMMANDS.GET_DEAL]: {
    request: { id: string };
    response: Deal;
  };
  [TAURI_COMMANDS.UPDATE_DEAL]: {
    request: { id: string; edited_caption?: string };
    response: Deal;
  };
  [TAURI_COMMANDS.APPROVE_DEAL]: {
    request: { id: string; allow_publish: boolean };
    response: { deal: Deal; jobs_queued: number };
  };
  [TAURI_COMMANDS.REJECT_DEAL]: {
    request: { id: string; reason?: string };
    response: Deal;
  };
  [TAURI_COMMANDS.UNDO_SKIP_DEAL]: {
    request: { id: string; expected_updated_at: IsoUtcTimestamp };
    response: Deal;
  };
  [TAURI_COMMANDS.SCHEDULE_DEAL]: {
    request: {
      id: string;
      scheduled_at: IsoUtcTimestamp;
      schedule_timezone: "Asia/Ho_Chi_Minh";
      allow_publish: boolean;
    };
    response: { deal: Deal; jobs_queued: number };
  };
  [TAURI_COMMANDS.CREATE_BROADCAST]: {
    request: {
      id: string;
      message: string;
      scheduled_at: IsoUtcTimestamp;
      schedule_timezone: "Asia/Ho_Chi_Minh";
      confirmed_targets: BroadcastTarget[];
    };
    response: BroadcastJob[];
  };
  [TAURI_COMMANDS.LIST_BROADCAST_JOBS]: {
    request: PaginationQuery;
    response: PaginatedResponse<BroadcastJob>;
  };
  [TAURI_COMMANDS.APPROVE_BROADCAST_JOB]: {
    request: { id: string; allow_publish: true };
    response: BroadcastJob;
  };
  [TAURI_COMMANDS.CANCEL_BROADCAST_JOB]: {
    request: { id: string };
    response: BroadcastJob;
  };
  [TAURI_COMMANDS.SIMULATE_MOCK_SEND]: {
    request: { id: string };
    response: Job;
  };
  [TAURI_COMMANDS.LIST_JOBS]: {
    request: PaginationQuery & HistoryFilters;
    response: PaginatedResponse<HistoryRecord>;
  };
  [TAURI_COMMANDS.GET_JOB]: {
    request: { id: string };
    response: HistoryDetail;
  };
  [TAURI_COMMANDS.RECONCILE_JOB]: {
    request: {
      id: string;
      action: "CONFIRM_SENT" | "RETRY_DISPATCH" | "MARK_FAILED";
      external_message_id?: string;
    };
    response: Job;
  };
  [TAURI_COMMANDS.CANCEL_JOB]: {
    request: { id: string };
    response: Job;
  };
  [TAURI_COMMANDS.LIST_ACTIVITY]: {
    request: PaginationQuery & { severity?: LogSeverity };
    response: PaginatedResponse<ActivityEvent>;
  };
  [TAURI_COMMANDS.GET_LOCAL_ACTIVITY_SUMMARY]: {
    request: { from: IsoUtcTimestamp; to: IsoUtcTimestamp };
    response: {
      approved: number;
      sent: number;
      simulated: number;
      failed: number;
      unknown: number;
    };
  };
  [TAURI_COMMANDS.SHOPEE_REPORT_STATUS]: {
    request: ShopeeReportRange & { page: number };
    response: ShopeeApiReportStatus;
  };
  [TAURI_COMMANDS.GRANT_SHOPEE_REPORT]: {
    request: {
      profile_id: string;
      app_id: string;
      app_secret: string;
      consent: true;
    };
    response: { success: true };
  };
  [TAURI_COMMANDS.REVOKE_SHOPEE_REPORT]: {
    request: { profile_id: string };
    response: { success: true };
  };
  [TAURI_COMMANDS.SYNC_SHOPEE_REPORT]: {
    request: ShopeeReportRange &
      (
        | { source: "CONVERSION"; validation_id?: never }
        | { source: "VALIDATED"; validation_id: string }
      );
    response: { received: number; changed: number } | null;
  };
  [TAURI_COMMANDS.EXPORT_ACTIVITY]: {
    request: HistoryFilters & {
      kind?: "ACTIVITY" | "HISTORY";
    };
    response: { csv_path: string; row_count: number; truncated?: boolean };
  };
  [TAURI_COMMANDS.PURGE_DATA]: {
    request: {
      target: "EXPIRED" | "ALL_MESSAGES" | "ALL_HISTORY";
      older_than_days?: number;
    };
    response: { rows_deleted: number; vacuum_completed: boolean };
  };
  [TAURI_COMMANDS.BACKUP_DATABASE]: {
    request: void;
    response: { id: string; created_at: IsoUtcTimestamp; size_bytes: number };
  };
  [TAURI_COMMANDS.LIST_BACKUPS]: {
    request: void;
    response: Array<{
      id: string;
      created_at: IsoUtcTimestamp;
      size_bytes: number;
    }>;
  };
  [TAURI_COMMANDS.RESTORE_DATABASE]: {
    request: { backup_id: string };
    response: { restored: boolean; accounts_disconnected: number };
  };
  [TAURI_COMMANDS.GET_RETENTION_POLICY]: {
    request: void;
    response: {
      source_messages_days: number;
      deals_days: number;
      completed_jobs_days: number;
      activity_events_days: number;
      schedule: CleanupSchedule;
      is_default: boolean;
      last_cleanup_at?: IsoUtcTimestamp | null;
    };
  };
  [TAURI_COMMANDS.SET_RETENTION_POLICY]: {
    request: {
      source_messages_days: number;
      deals_days: number;
      completed_jobs_days: number;
      activity_events_days: number;
      schedule: CleanupSchedule;
    };
    response: {
      source_messages_days: number;
      deals_days: number;
      completed_jobs_days: number;
      activity_events_days: number;
      schedule: CleanupSchedule;
      is_default: boolean;
      last_cleanup_at?: IsoUtcTimestamp | null;
    };
  };
  [TAURI_COMMANDS.RUN_RETENTION_CLEANUP]: {
    request: void;
    response: {
      policy: {
        source_messages_days: number;
        deals_days: number;
        completed_jobs_days: number;
        activity_events_days: number;
        schedule: CleanupSchedule;
        is_default: boolean;
        last_cleanup_at?: IsoUtcTimestamp | null;
      };
      completed_at: IsoUtcTimestamp;
      jobs_deleted: number;
      deals_deleted: number;
      source_messages_deleted: number;
      activity_events_deleted: number;
    };
  };
  [TAURI_COMMANDS.CLEANUP_ACTIVITY_EXPORTS]: {
    request: void;
    response: {
      deleted_files: string[];
      deleted_count: number;
      bytes_freed: number;
    };
  };
}

export type CleanupActivityExportsResult = {
  deleted_files: string[];
  deleted_count: number;
  bytes_freed: number;
};

export type CleanupSchedule = "MANUAL" | "DAILY" | "WEEKLY";

/**
 * Event Payload mappings for events emitted by Rust Core to WebView.
 * Must never include cookies, tokens, or QR secrets.
 */
export interface IpcEventPayloadSchema {
  [TAURI_EVENTS.APP_STATUS_CHANGED]: AppStatusDto;
  [TAURI_EVENTS.CONNECTOR_STATUS_CHANGED]: {
    account_id: string;
    channel: ChannelType;
    status: ChannelAccount["status"];
    timestamp: IsoUtcTimestamp;
    qr_pairing_required?: boolean;
    expires_in_seconds?: number;
  };
  [TAURI_EVENTS.DEAL_CREATED]: {
    deal_id: string;
    status: JobStatus;
    canonical_url: string;
  };
  [TAURI_EVENTS.DEAL_UPDATED]: {
    deal_id: string;
    status: JobStatus;
  };
  [TAURI_EVENTS.JOB_STATUS_CHANGED]: {
    job_id: string;
    deal_id: string;
    status: JobStatus;
    destination_group_id: string;
    attempts: number;
  };
  [TAURI_EVENTS.ACTIVITY_LOGGED]: ActivityEvent;
}
