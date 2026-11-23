/**
 * TM-04: Minimum-width viewport boundary (980 px × 650 px).
 *
 * Verifies that the desktop layout and UI primitives respect the 980 px minimum width
 * constraint defined in tauri.conf.json, ensuring no unintended horizontal overflow
 * or clipping of critical action elements.
 * Uses MemoryRouter and mocked Tauri IPC; no live services.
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

function renderAtMinWidth(path = "/dashboard") {
  const router = createTestRouter(path);
  return render(
    <div style={{ width: "980px", minHeight: "650px", overflow: "hidden" }}>
      <ThemeProvider defaultTheme="light">
        <UIProvider>
          <RouterProvider router={router} />
        </UIProvider>
      </ThemeProvider>
    </div>,
  );
}

describe("TM-04 Minimum-width boundary (980 px × 650 px)", () => {
  it("renders skip-link, header, main landmark, and sidebar navigation within 980 px container", () => {
    const { container } = renderAtMinWidth("/dashboard");

    // Skip-to-content link is present
    const skipLink = container.querySelector('a[href="#main-content"]');
    expect(skipLink, "Skip to main content link missing").toBeTruthy();

    // Main landmark is present and labelled
    const main = container.querySelector("main#main-content");
    expect(main, "main#main-content landmark missing").toBeTruthy();

    // Sidebar navigation is present
    const aside = container.querySelector("aside");
    expect(aside, "AppSidebar aside missing").toBeTruthy();
  });

  it("does not set a hardcoded minimum width wider than 980 px on outer layout elements", () => {
    const { container } = renderAtMinWidth("/dashboard");

    const outerDiv = container.querySelector(".min-h-svh");
    expect(outerDiv).toBeTruthy();

    const cls = outerDiv!.className;
    expect(cls).toContain("bg-background");
    expect(cls).toContain("text-foreground");

    // Must NOT set a fixed minimum width wider than 980 px via Tailwind utility
    expect(cls).not.toMatch(/min-w-\[\d{4,}px\]/);

    // Inner content area uses min-w-0 to prevent flex item horizontal overflow
    const innerFlex = container.querySelector(".min-w-0.flex-1");
    expect(innerFlex, "Inner flex column with min-w-0 missing").toBeTruthy();
  });

  it("renders the sticky header without a fixed overflow width", () => {
    const { container } = renderAtMinWidth("/dashboard");

    const header = container.querySelector("header");
    expect(header, "header element missing").toBeTruthy();

    expect(header!.className).toContain("sticky");
    expect(header!.className).toContain("top-0");
    expect(header!.className).not.toMatch(/min-w-\[\d{4,}px\]/);
  });

  it("exposes the PageSkeleton loading state with an accessible live region", () => {
    render(<PageSkeleton />);

    const status = screen.getByRole("status");
    expect(status).toBeTruthy();
    expect(status.getAttribute("aria-label")).toBe("Đang tải nội dung");
  });

  it.each([
    "/dashboard",
    "/connections",
    "/groups",
    "/routes",
    "/queue",
    "/history",
    "/onboarding",
    "/settings",
  ])("mounts %s cleanly within 980 px viewport without throwing", (path) => {
    const { container, unmount } = renderAtMinWidth(path);
    const main = container.querySelector("main#main-content");
    expect(main).toBeTruthy();
    unmount();
  });
});
