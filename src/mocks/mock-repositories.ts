import {
  ErrorCode,
  type ChannelAccount,
  type IsoUtcTimestamp,
} from "@bonbon/contracts";

import { mockPageData } from "@/mocks/fixtures";
import type {
  AppPagePath,
  AppRepositories,
  PageDataByPath,
  RepositoryState,
} from "@/lib/repositories/types";
import type { RepositoryScenario } from "@/lib/repositories/scenario";

const sampleTime = "2026-01-01T00:00:00.000Z" as IsoUtcTimestamp;

export const telegramConnectionExample: ChannelAccount = {
  id: "mock-telegram",
  channel: "TELEGRAM",
  display_name: "Bot Telegram mẫu",
  status: "DISCONNECTED",
  is_test_account: true,
  created_at: sampleTime,
};

export function createMockRepositories(
  scenario: RepositoryScenario,
): AppRepositories {
  return {
    source: "mock",
    pages: {
      async read<K extends AppPagePath>(
        page: K,
      ): Promise<RepositoryState<PageDataByPath[K]>> {
        switch (scenario) {
          case "loading":
            return { status: "loading" };
          case "empty":
            return {
              status: "empty",
              message: "Chưa có bản ghi cục bộ cho màn hình này.",
            };
          case "error":
            return {
              status: "error",
              error: {
                code: ErrorCode.INTERNAL_ERROR,
                message:
                  "Lỗi mô phỏng khi đọc dữ liệu; không có thao tác thật.",
                retryable: false,
                timestamp: sampleTime,
              },
            };
          case "success":
            return {
              status: "success",
              data: structuredClone(mockPageData[page]),
              provenance: "synthetic",
            };
        }
      },
    },
  };
}
