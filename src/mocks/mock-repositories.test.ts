import { afterEach, describe, expect, it, vi } from "vitest";

import { appPages } from "@/app/navigation";
import { loadRepositories } from "@/lib/repositories/provider";
import {
  parseRepositoryScenario,
  repositoryScenarios,
} from "@/lib/repositories/scenario";
import { mockPageData } from "@/mocks/fixtures";
import { createMockRepositories } from "@/mocks/mock-repositories";

afterEach(() => vi.unstubAllEnvs());

describe("mock repositories", () => {
  it("provides typed success, empty, loading, and error states for every declared screen", async () => {
    expect(Object.keys(mockPageData).sort()).toEqual(
      appPages.map(({ path }) => path).sort(),
    );

    for (const scenario of repositoryScenarios) {
      const repositories = createMockRepositories(scenario);
      expect(repositories.source).toBe("mock");

      for (const page of appPages) {
        const state = await repositories.pages.read(page.path);
        expect(state.status).toBe(scenario);

        if (scenario === "success" && state.status === "success") {
          expect(state.provenance).toBe("synthetic");
          expect(state.data.kind).toBe(mockPageData[page.path].kind);
        }
        if (scenario === "empty" && state.status === "empty") {
          expect(state.message).toContain("Chưa có bản ghi");
        }
        if (scenario === "error" && state.status === "error") {
          expect(state.error.code).toBe("INTERNAL_ERROR");
          expect(state.error.retryable).toBe(false);
          expect(state.error.message).toContain("mô phỏng");
        }
      }
    }
  });

  it("selects mocks only in development and returns an unavailable provider in production", async () => {
    vi.stubEnv("DEV", true);
    const development = await loadRepositories("success");
    expect(development.source).toBe("mock");

    vi.stubEnv("DEV", false);
    const production = await loadRepositories("success");
    expect(production.source).toBe("unavailable");
    expect(await production.pages.read("/dashboard")).toMatchObject({
      status: "error",
      error: {
        code: "CONNECTOR_UNAVAILABLE",
        retryable: false,
      },
    });
  });

  it("defaults unknown scenario query values to deterministic success", () => {
    expect(parseRepositoryScenario(null)).toBe("success");
    expect(parseRepositoryScenario("unexpected-value")).toBe("success");
    expect(parseRepositoryScenario("loading")).toBe("loading");
  });

  it("keeps operational samples non-successful and without private or secret fields", () => {
    const dashboard = mockPageData["/dashboard"];
    const converter = mockPageData["/converter"];
    const queue = mockPageData["/queue"];
    const broadcast = mockPageData["/broadcast"];
    expect(dashboard.appStatus.active_accounts_count).toBe(0);
    expect(dashboard.clickMetricsAvailable).toBe(false);
    expect(dashboard.orderMetricsAvailable).toBe(false);
    expect(dashboard.commissionMetricsAvailable).toBe(false);
    expect(converter.deals[0]?.attribution).toBe("UNVERIFIED");
    expect(converter.deals[0]?.affiliate_url).toBeUndefined();
    expect(queue.jobs[0]?.sent_at).toBeUndefined();
    expect(broadcast.enabled).toBe(false);
    expect(broadcast.sentMessageCount).toBe(0);

    const serialized = JSON.stringify(mockPageData).toLowerCase();
    for (const secretKey of ["cookie", "password", "token", "authorization"]) {
      expect(serialized).not.toContain(`"${secretKey}"`);
    }
  });
});
