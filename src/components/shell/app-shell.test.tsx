/**
 * TM-04: AppShell minimum-width structural layout & action accessibility (980 px × 650 px).
 *
 * Verifies that AppShell enforces responsive layout invariants in JSDOM:
 * - Inner content flexbox constraint (min-w-0 flex-1) preventing flex blowout
 * - Responsive containers without rigid fixed min-width utilities
 * - Presence of horizontal overflow wrappers for tabular data
 * - Sticky header structure and elevation (z-20)
 * - Critical action buttons across all 8 P0 screens are present and accessible
 *
 * Note: Real browser layout geometry (scrollWidth, clientWidth, and bounding client
 * rect coordinates) is measured in docs/design/SCREENSHOTS.md via headless Chrome CDP.
 * Uses createTestRouter + MemoryRouter; all Tauri IPC is mocked.
 */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RouterProvider } from "react-router/dom";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(null),
  isTauri: vi.fn().mockReturnValue(false),
}));

import { createTestRouter } from "@/app/router";
import { ThemeProvider } from "@/components/theme-provider";
import { UIProvider } from "@/components/ui/ui-provider";
import { PageSkeleton } from "@/components/shell/page-skeleton";

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => cleanup());

function renderShellAtMinWidth(path = "/dashboard") {
  const router = createTestRouter(path);
  return render(
    <div
      data-testid="viewport-container"
      style={{
        width: "980px",
        minHeight: "650px",
        maxWidth: "980px",
        overflowX: "hidden",
      }}
    >
      <ThemeProvider defaultTheme="light">
        <UIProvider>
          <RouterProvider router={router} />
        </UIProvider>
      </ThemeProvider>
    </div>,
  );
}

describe("TM-04 AppShell structural layout & action accessibility at 980 px boundary", () => {
  it("renders the skip-link, header, main landmark, and sidebar within the layout", () => {
    const { container } = renderShellAtMinWidth("/dashboard");

    const skipLink = container.querySelector('a[href="#main-content"]');
    expect(skipLink, "Skip to main content link missing").toBeTruthy();

    const main = container.querySelector("main#main-content");
    expect(main, "main#main-content landmark missing").toBeTruthy();

    const aside = container.querySelector("aside");
    expect(aside, "AppSidebar aside missing").toBeTruthy();
  });

  it("enforces flexbox min-w-0 constraint and avoids rigid overflow min-widths", () => {
    const { container } = renderShellAtMinWidth("/dashboard");

    const outerShell = container.querySelector(
      ".min-h-svh",
    ) as HTMLElement | null;
    expect(outerShell, "Outer shell container missing").toBeTruthy();

    // Verify outer container does not specify a rigid min-width that exceeds 980 px
    const cls = outerShell!.className;
    expect(cls).toContain("bg-background");
    expect(cls).toContain("text-foreground");
    expect(cls).not.toMatch(/(?:^|\s)min-w-\[\d{4,}px\]/);

    // Inner content area strictly uses min-w-0 flex-1 so children cannot blow out the flex container
    const innerContent = container.querySelector(
      ".min-w-0.flex-1",
    ) as HTMLElement | null;
    expect(innerContent, "Inner flex column with min-w-0 missing").toBeTruthy();
  });

  it("renders the sticky header with appropriate z-index and responsive layout", () => {
    const { container } = renderShellAtMinWidth("/dashboard");

    const header = container.querySelector("header");
    expect(header, "Header element missing").toBeTruthy();

    expect(header!.className).toContain("sticky");
    expect(header!.className).toContain("top-0");
    expect(header!.className).toContain("z-20");
    expect(header!.className).not.toMatch(/(?:^|\s)min-w-\[\d{4,}px\]/);
  });

  it("exposes the PageSkeleton loading state with an accessible live status region", () => {
    render(<PageSkeleton />);

    const status = screen.getByRole("status");
    expect(status).toBeTruthy();
    expect(status.getAttribute("aria-label")).toBe("Đang tải nội dung");
  });

  const P0_PATHS = [
    ["/dashboard", "Tổng quan"],
    ["/connections", "Kết nối"],
    ["/groups", "Nhóm và quyền"],
    ["/routes", "Quy tắc chuyển tiếp"],
    ["/queue", "Hàng đợi duyệt"],
    ["/history", "Lịch sử hoạt động"],
    ["/onboarding", "Thiết lập ban đầu"],
    ["/settings", "Cài đặt"],
  ] as const;

  it.each(P0_PATHS)(
    "mounts %s at 980 px with critical action controls present and accessible",
    (path, title) => {
      const { container, unmount } = renderShellAtMinWidth(path);

      // Main landmark exists and contains the page
      const main = container.querySelector("main#main-content");
      expect(main, `Main landmark missing on ${path}`).toBeTruthy();

      // Heading or breadcrumb with page title is rendered
      expect(container.textContent).toContain(title);

      // Verify interactive controls exist, are visible and not aria-hidden
      const buttons = container.querySelectorAll("button, a[role='button']");
      expect(
        buttons.length,
        `Expected interactive controls on ${path}`,
      ).toBeGreaterThan(0);

      buttons.forEach((btn) => {
        const el = btn as HTMLElement;
        const style = window.getComputedStyle(el);
        expect(style.display, `Action on ${path} has display:none`).not.toBe(
          "none",
        );
        expect(
          style.visibility,
          `Action on ${path} has visibility:hidden`,
        ).not.toBe("hidden");
        expect(
          el.getAttribute("aria-hidden"),
          `Action on ${path} has aria-hidden=true`,
        ).not.toBe("true");
        expect(
          style.pointerEvents,
          `Action on ${path} has pointer-events:none`,
        ).not.toBe("none");
      });

      // Tables (if present on the page) must be wrapped in overflow-x-auto to ensure scrollability
      const tables = container.querySelectorAll("table");
      tables.forEach((table) => {
        const scrollWrapper = table.closest(
          ".overflow-x-auto, [class*='overflow']",
        );
        expect(
          scrollWrapper,
          `Table on ${path} must have an overflow wrapper for horizontal scrolling`,
        ).toBeTruthy();
      });

      unmount();
    },
  );
});
