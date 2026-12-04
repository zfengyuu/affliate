import {
  createHashRouter,
  createMemoryRouter,
  Navigate,
  type RouteObject,
} from "react-router";

import { appPages } from "@/app/navigation";
import { AppErrorBoundary } from "@/components/shell/app-error-boundary";
import { AppShell } from "@/components/shell/app-shell";
import { PagePlaceholder } from "@/pages/page-placeholder";
import { SettingsPage } from "@/pages/settings";
import { ConverterPage } from "@/pages/converter";
import { MessageConverterPage } from "@/pages/message-converter";
import { GroupsPage } from "@/pages/groups";
import { ConnectionsPage } from "@/pages/connections";
import { RoutesPage } from "@/pages/routes";
import { QueuePage } from "@/pages/queue";
import { DashboardPage } from "@/pages/dashboard";
import { HistoryPage } from "@/pages/history";
import { OnboardingPage } from "@/pages/onboarding";
import { BroadcastPage } from "@/pages/broadcast";
import { AnalyticsPage } from "@/pages/analytics";

export const appRoutes: RouteObject[] = [
  {
    path: "/",
    element: <AppShell />,
    errorElement: <AppErrorBoundary />,
    children: [
      { index: true, element: <Navigate replace to="/dashboard" /> },
      ...appPages.map((page) => ({
        path: page.path.slice(1),
        element:
          page.path === "/onboarding" ? (
            <OnboardingPage />
          ) : page.path === "/dashboard" ? (
            <DashboardPage />
          ) : page.path === "/history" ? (
            <HistoryPage />
          ) : page.path === "/analytics" ? (
            <AnalyticsPage />
          ) : page.path === "/settings" ? (
            <SettingsPage />
          ) : page.path === "/converter" ? (
            <ConverterPage />
          ) : page.path === "/message-converter" ? (
            <MessageConverterPage />
          ) : page.path === "/groups" ? (
            <GroupsPage />
          ) : page.path === "/connections" ? (
            <ConnectionsPage />
          ) : page.path === "/routes" ? (
            <RoutesPage />
          ) : page.path === "/queue" ? (
            <QueuePage />
          ) : page.path === "/broadcast" ? (
            <BroadcastPage />
          ) : (
            <PagePlaceholder page={page} />
          ),
      })),
    ],
  },
];

export const appRouter = createHashRouter(appRoutes);

export function createTestRouter(initialEntry = "/dashboard") {
  return createMemoryRouter(appRoutes, { initialEntries: [initialEntry] });
}
