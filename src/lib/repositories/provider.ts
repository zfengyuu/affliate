import { ErrorCode, type IsoUtcTimestamp } from "@bonbon/contracts";

import type {
  AppPagePath,
  AppRepositories,
  PageDataByPath,
  RepositoryState,
} from "@/lib/repositories/types";
import type { RepositoryScenario } from "@/lib/repositories/scenario";

const fallbackTimestamp = "2026-01-01T00:00:00.000Z" as IsoUtcTimestamp;

function createUnavailableRepositories(): AppRepositories {
  return {
    source: "unavailable",
    pages: {
      async read<K extends AppPagePath>(
        page: K,
      ): Promise<RepositoryState<PageDataByPath[K]>> {
        return {
          status: "error",
          error: {
            code: ErrorCode.CONNECTOR_UNAVAILABLE,
            message: "Kho dữ liệu cục bộ chưa được kết nối trong bản dựng này.",
            details: { page },
            retryable: false,
            timestamp: fallbackTimestamp,
          },
        };
      },
    },
  };
}

export async function loadRepositories(
  scenario: RepositoryScenario = "success",
): Promise<AppRepositories> {
  if (import.meta.env.DEV) {
    const { createMockRepositories } =
      await import("@/mocks/mock-repositories");
    return createMockRepositories(scenario);
  }

  return createUnavailableRepositories();
}
