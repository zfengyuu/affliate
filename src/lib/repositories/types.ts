import type {
  ActivityEvent,
  AppError,
  AppStatusDto,
  ChannelAccount,
  ConversionPreviewDto,
  Deal,
  GroupPermission,
  Job,
  RouteRule,
} from "@bonbon/contracts";

import type { DeclaredAppPage } from "@/app/navigation";

export type AppPagePath = DeclaredAppPage["path"];

export interface PageDataByPath {
  "/onboarding": {
    kind: "onboarding";
    completedSteps: number;
    totalSteps: number;
    persisted: boolean;
  };
  "/dashboard": {
    kind: "dashboard";
    appStatus: AppStatusDto;
    clickMetricsAvailable: false;
    orderMetricsAvailable: false;
    commissionMetricsAvailable: false;
  };
  "/connections": { kind: "connections"; accounts: ChannelAccount[] };
  "/groups": { kind: "groups"; permissions: GroupPermission[] };
  "/converter": { kind: "converter"; deals: Deal[] };
  "/routes": { kind: "routes"; routes: RouteRule[] };
  "/queue": { kind: "queue"; jobs: Job[] };
  "/history": { kind: "history"; events: ActivityEvent[] };
  "/analytics": { kind: "analytics" };
  "/settings": {
    kind: "settings";
    theme: "system";
    operatingMode: "MANUAL_REVIEW";
    paused: true;
    persisted: false;
  };
  "/message-converter": {
    kind: "message-converter";
    preview: ConversionPreviewDto;
  };
  "/broadcast": {
    kind: "broadcast";
    enabled: false;
    selectedRecipientCount: 0;
    sentMessageCount: 0;
  };
}

export type PageData = PageDataByPath[AppPagePath];

export type RepositoryState<T> =
  | { status: "loading" }
  | { status: "empty"; message: string }
  | { status: "error"; error: AppError }
  | { status: "success"; data: T; provenance: "synthetic" };

export interface PageRepository {
  read<K extends AppPagePath>(
    page: K,
  ): Promise<RepositoryState<PageDataByPath[K]>>;
}

export interface AppRepositories {
  source: "mock" | "unavailable";
  pages: PageRepository;
}
