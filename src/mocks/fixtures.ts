import {
  AttributionStatus,
  ChannelStatus,
  ChannelType,
  GroupRole,
  JobStatus,
  LogSeverity,
  OperatingMode,
  RouteMode,
  type ActivityEvent,
  type AppStatusDto,
  type ChannelAccount,
  type ConversionPreviewDto,
  type Deal,
  type GroupPermission,
  type IsoUtcTimestamp,
  type Job,
  type RouteRule,
} from "@bonbon/contracts";

import type { PageDataByPath } from "@/lib/repositories/types";

const sampleTime = "2026-01-01T00:00:00.000Z" as IsoUtcTimestamp;

const appStatus: AppStatusDto = {
  schema_version: 1,
  is_paused: true,
  operating_mode: OperatingMode.MANUAL_REVIEW,
  active_accounts_count: 0,
  queued_jobs_count: 0,
  unreviewed_deals_count: 0,
  last_activity_at: sampleTime,
};

const sampleAccount: ChannelAccount = {
  id: "sample-account-01",
  channel: ChannelType.MOCK,
  display_name: "Kết nối mô phỏng",
  status: ChannelStatus.DISCONNECTED,
  is_test_account: true,
  created_at: sampleTime,
};

const samplePermission: GroupPermission = {
  id: "sample-permission-01",
  channel: ChannelType.MOCK,
  account_id: sampleAccount.id,
  group_id: "sample-group-01",
  group_name: "Nhóm mẫu · chưa cấp quyền",
  role: GroupRole.UNAUTHORIZED,
  enabled: false,
};

const sampleDeal: Deal = {
  id: "sample-deal-01",
  raw_url: "https://example.invalid/product/sample",
  canonical_url: "https://example.invalid/product/sample",
  shop_id: "sample-shop",
  item_id: "sample-item",
  title: "Sản phẩm mẫu · chưa xác minh liên kết",
  attribution: AttributionStatus.UNVERIFIED,
  status: JobStatus.DETECTED,
  created_at: sampleTime,
  updated_at: sampleTime,
};

const sampleRoute: RouteRule = {
  id: "sample-route-01",
  name: "Quy tắc mẫu · đã tắt",
  source_channel: ChannelType.MOCK,
  source_group_id: samplePermission.group_id,
  destination_channel: ChannelType.MOCK,
  destination_group_id: "sample-destination-01",
  mode: RouteMode.CROSS_GROUP_REPUBLISH,
  enabled: false,
  requires_approval: true,
  send_pacing_seconds: 5,
  max_posts_per_hour: 0,
  created_at: sampleTime,
  updated_at: sampleTime,
};

const sampleJob: Job = {
  id: "sample-job-01",
  deal_id: sampleDeal.id,
  route_id: sampleRoute.id,
  destination_channel: ChannelType.MOCK,
  destination_account_id: sampleAccount.id,
  destination_group_id: sampleRoute.destination_group_id,
  status: JobStatus.NEEDS_REVIEW,
  payload_text: "MẪU — Chưa được duyệt; không có tin nào được gửi.",
  attempts: 0,
  created_at: sampleTime,
  updated_at: sampleTime,
};

const sampleEvent: ActivityEvent = {
  id: "sample-event-01",
  severity: LogSeverity.INFO,
  component: "mock-preview",
  event_type: "MOCK_SAMPLE_PREVIEW",
  message: "Bản ghi minh họa; không phản ánh hoạt động thực tế.",
  created_at: sampleTime,
};

const messagePreview: ConversionPreviewDto = {
  original_text: "Nội dung minh họa, không phải tin nhắn thật.",
  converted_text: "Bản nháp mẫu · chưa xử lý nội dung thực.",
  urls_detected: [],
};

export const mockPageData = {
  "/onboarding": {
    kind: "onboarding",
    completedSteps: 0,
    totalSteps: 5,
    persisted: false,
  },
  "/dashboard": {
    kind: "dashboard",
    appStatus,
    clickMetricsAvailable: false,
    orderMetricsAvailable: false,
    commissionMetricsAvailable: false,
  },
  "/connections": { kind: "connections", accounts: [sampleAccount] },
  "/groups": { kind: "groups", permissions: [samplePermission] },
  "/converter": { kind: "converter", deals: [sampleDeal] },
  "/routes": { kind: "routes", routes: [sampleRoute] },
  "/queue": { kind: "queue", jobs: [sampleJob] },
  "/history": { kind: "history", events: [sampleEvent] },
  "/analytics": { kind: "analytics" },
  "/settings": {
    kind: "settings",
    theme: "system",
    operatingMode: OperatingMode.MANUAL_REVIEW,
    paused: true,
    persisted: false,
  },
  "/message-converter": {
    kind: "message-converter",
    preview: messagePreview,
  },
  "/broadcast": {
    kind: "broadcast",
    enabled: false,
    selectedRecipientCount: 0,
    sentMessageCount: 0,
  },
} satisfies PageDataByPath;
