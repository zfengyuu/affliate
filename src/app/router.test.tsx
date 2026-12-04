import axe from "axe-core";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RouterProvider } from "react-router/dom";

import { appPages } from "@/app/navigation";
import { createTestRouter } from "@/app/router";
import { ThemeProvider } from "@/components/theme-provider";

function renderApp(initialEntry = "/dashboard") {
  const router = createTestRouter(initialEntry);
  const result = render(
    <ThemeProvider defaultTheme="light">
      <RouterProvider router={router} />
    </ThemeProvider>,
  );

  return { ...result, router };
}

afterEach(() => cleanup());

describe("P01-T04 app shell", () => {
  it("redirects the root path to the declared dashboard route", async () => {
    const { router } = renderApp("/");

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/dashboard");
      expect(
        screen.getByRole("heading", { level: 1, name: "Tổng quan" }),
      ).toBeTruthy();
    });
  });

  it("renders the real dashboard at its declared route", async () => {
    const { router } = renderApp("/dashboard");

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/dashboard");
      expect(screen.getByTestId("dashboard-page")).toBeTruthy();
      expect(
        screen.getByRole("heading", { level: 1, name: "Tổng quan" }),
      ).toBeTruthy();
      expect(screen.getByText("Cần ứng dụng desktop")).toBeTruthy();
    });
  });

  it("P06-T06: renders the real History page at its declared route", async () => {
    const { router } = renderApp("/history");

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/history");
      expect(screen.getByTestId("history-page")).toBeTruthy();
      expect(
        screen.getByRole("heading", { level: 1, name: "Lịch sử hoạt động" }),
      ).toBeTruthy();
      expect(screen.getByText("Cần ứng dụng desktop")).toBeTruthy();
    });
  });

  it("P06-T01: renders the real onboarding wizard at its declared route", async () => {
    const { router } = renderApp("/onboarding");

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/onboarding");
      expect(screen.getByTestId("onboarding-page")).toBeTruthy();
      expect(
        screen.getByRole("heading", { level: 1, name: "Thiết lập ban đầu" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("navigation", { name: "Các bước thiết lập" }),
      ).toBeTruthy();
    });
  });

  it("renders the broadcast composer at its declared route", async () => {
    const { router } = renderApp("/broadcast");
    expect(await screen.findByTestId("broadcast-page")).toBeTruthy();
    expect(router.state.location.pathname).toBe("/broadcast");
    expect(
      screen.getByRole("heading", { level: 1, name: "Gửi theo nhóm" }),
    ).toBeTruthy();
  });

  it("opens the real analytics page from the sidebar in a browser", async () => {
    vi.stubEnv("DEV", false);
    try {
      const user = userEvent.setup();
      const { router } = renderApp();
      await user.click(screen.getByRole("link", { name: "Báo cáo" }));
      expect(await screen.findByTestId("analytics-page")).toBeTruthy();
      expect(router.state.location.pathname).toBe("/analytics");
      expect(screen.getByLabelText("Nhập báo cáo Shopee CSV")).toBeTruthy();
      expect(screen.getByText("Cần ứng dụng desktop")).toBeTruthy();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("renders and navigates all 12 declared pages from the sidebar", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/onboarding");

    expect(appPages).toHaveLength(12);

    for (const page of appPages) {
      await user.click(screen.getByRole("link", { name: page.label }));
      await waitFor(() => {
        expect(router.state.location.pathname).toBe(page.path);
        expect(
          screen.getByRole("heading", { level: 1, name: page.title }),
        ).toBeTruthy();
      });
    }
  });

  it("includes all visible brand text in the brand link accessible name", () => {
    renderApp();

    const brandLink = screen.getByRole("link", {
      name: "Bòn Bon Automation",
    });
    expect(brandLink.textContent).toContain("Bòn Bon");
    expect(brandLink.textContent).toContain("Automation");
  });

  it("supports skip-link and sidebar collapse by keyboard-accessible controls", async () => {
    const user = userEvent.setup();
    const { router } = renderApp();

    const skipLink = screen.getByRole("link", { name: "Skip to main content" });
    await user.tab();
    expect(document.activeElement).toBe(skipLink);

    const collapseButton = screen.getByRole("button", {
      name: "Collapse navigation",
    });
    expect(collapseButton.getAttribute("aria-expanded")).toBe("true");
    await user.tab();
    await user.tab();
    expect(document.activeElement).toBe(collapseButton);
    await user.keyboard("{Enter}");

    const expandButton = screen.getByRole("button", {
      name: "Expand navigation",
    });
    expect(expandButton.getAttribute("aria-expanded")).toBe("false");
    expect(
      screen
        .getByRole("navigation", { name: "Primary navigation" })
        .getAttribute("data-collapsed"),
    ).toBe("true");
    expect(screen.getByRole("link", { name: "Tổng quan" })).toBeTruthy();

    skipLink.focus();
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(screen.getByRole("main"));
    expect(router.state.location.pathname).toBe("/dashboard");
  });

  it("has no axe smoke violations on each declared page", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

    for (const page of appPages) {
      const { container, unmount } = renderApp(page.path);
      const results = await axe.run(container, {
        rules: { "color-contrast": { enabled: true } },
      });

      expect(
        results.violations.map(
          ({ id, help }) => `${page.path}: ${id} — ${help}`,
        ),
      ).toEqual([]);
      unmount();
    }
  });

  it("switches between light and dark themes with a labelled control", async () => {
    const user = userEvent.setup();
    renderApp();

    const themeSwitch = screen.getByRole("switch", { name: "Dark mode" });
    expect(themeSwitch.getAttribute("aria-checked")).toBe("false");
    await user.click(themeSwitch);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(themeSwitch.getAttribute("aria-checked")).toBe("true");

    await user.click(themeSwitch);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("P03-T07: renders the real ConverterPage on /converter instead of a placeholder", async () => {
    const { router } = renderApp("/converter");

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/converter");
      expect(screen.getByTestId("converter-page")).toBeTruthy();
      expect(screen.getByTestId("batch-input-panel")).toBeTruthy();
      expect(
        screen.getByRole("heading", { level: 1, name: "Chuyển đổi liên kết" }),
      ).toBeTruthy();
    });
  });

  it("P03-T08: renders the message rewriter at its declared route", async () => {
    const { router } = renderApp("/message-converter");

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/message-converter");
      expect(screen.getByTestId("message-converter-page")).toBeTruthy();
      expect(
        screen.getByRole("heading", { level: 1, name: "Chuyển đổi tin nhắn" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("textbox", { name: "Tin nhắn của bạn" }),
      ).toBeTruthy();
    });
  });

  it("P04-T07: renders the group permission manager at its declared route", async () => {
    const { router } = renderApp("/groups");

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/groups");
      expect(screen.getByTestId("groups-page")).toBeTruthy();
      expect(
        screen.getByRole("heading", { level: 1, name: "Nhóm và quyền" }),
      ).toBeTruthy();
      expect(screen.getByText("Cần ứng dụng desktop")).toBeTruthy();
    });
  });

  it("P06-T04: renders the route editor at its declared route", async () => {
    const { router } = renderApp("/routes");

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/routes");
      expect(screen.getByTestId("routes-page")).toBeTruthy();
      expect(
        screen.getByRole("heading", { level: 1, name: "Quy tắc chuyển tiếp" }),
      ).toBeTruthy();
      expect(screen.getByText("Cần ứng dụng desktop")).toBeTruthy();
    });
  });

  it("P04-T06: renders the Connections UI at its declared route", async () => {
    const { router } = renderApp("/connections");

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/connections");
      expect(screen.getByTestId("connections-page")).toBeTruthy();
      expect(
        screen.getByRole("heading", { level: 1, name: "Kết nối" }),
      ).toBeTruthy();
      expect(screen.getByText("Cần ứng dụng desktop")).toBeTruthy();
    });
  });
});
