import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";

import { appPages } from "@/app/navigation";
import { createTestRouter } from "@/app/router";
import { ThemeProvider } from "@/components/theme-provider";
import { PagePlaceholder } from "@/pages/page-placeholder";

function renderPage(path: string) {
  const router = createTestRouter(path);
  return render(
    <ThemeProvider defaultTheme="light">
      <RouterProvider router={router} />
    </ThemeProvider>,
  );
}

function renderPlaceholder(scenario: string) {
  const page = appPages.find((item) => item.path === "/broadcast");
  if (!page) throw new Error("Missing broadcast page descriptor.");
  return render(
    <ThemeProvider defaultTheme="light">
      <MemoryRouter initialEntries={["/broadcast?mock=" + scenario]}>
        <PagePlaceholder page={page} />
      </MemoryRouter>
    </ThemeProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("mock-backed placeholder screens", () => {
  it("shows placeholders on data pages and the storage controls on settings", async () => {
    vi.stubEnv("DEV", true);

    for (const page of appPages.filter(
      (item) =>
        item.path !== "/groups" &&
        item.path !== "/connections" &&
        item.path !== "/routes" &&
        item.path !== "/queue" &&
        item.path !== "/dashboard" &&
        item.path !== "/history" &&
        item.path !== "/analytics" &&
        item.path !== "/onboarding" &&
        item.path !== "/broadcast",
    )) {
      const { unmount } = renderPage(page.path);
      expect(
        await screen.findByRole("heading", { level: 1, name: page.title }),
      ).toBeTruthy();
      if (page.path === "/settings") {
        expect(await screen.findByText("Sao lưu và khôi phục")).toBeTruthy();
        unmount();
        continue;
      }
      if (page.path === "/message-converter") {
        expect(screen.getByTestId("message-converter-page")).toBeTruthy();
        unmount();
        continue;
      }
      expect(
        await screen.findByText("MẪU · KHÔNG PHẢI DỮ LIỆU THỰC"),
      ).toBeTruthy();
      unmount();
    }
  });

  it.each([
    ["loading", "Đang tải dữ liệu mẫu"],
    ["empty", "Chưa có dữ liệu"],
    ["error", "Không thể đọc dữ liệu"],
    ["success", "MẪU · KHÔNG PHẢI DỮ LIỆU THỰC"],
  ])("renders the %s scenario from the route query", async (scenario, text) => {
    vi.stubEnv("DEV", true);
    renderPlaceholder(scenario);
    expect(await screen.findByText(text)).toBeTruthy();
  });

  it("shows a safe unavailable message when development mocks are disabled", async () => {
    vi.stubEnv("DEV", false);
    renderPlaceholder("success");

    expect(await screen.findByText("Không thể đọc dữ liệu")).toBeTruthy();
    await waitFor(() => {
      expect(
        screen.getByText(
          "Kho dữ liệu cục bộ chưa được kết nối trong bản dựng này.",
        ),
      ).toBeTruthy();
    });
    expect(screen.queryByText("MẪU · KHÔNG PHẢI DỮ LIỆU THỰC")).toBeNull();
  });
});
