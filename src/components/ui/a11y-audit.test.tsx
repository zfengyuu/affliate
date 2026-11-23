/**
 * TM-01: Full-surface axe-core accessibility audit across all P0 routes.
 *
 * Renders each declared P0 route in both light and dark modes and asserts zero
 * axe-core violations (WCAG 2.0 A/AA and WCAG 2.1 AA).
 * Uses createTestRouter + jsdom so no Tauri runtime is needed.
 * All page data is mocked; no live accounts, connectors, or network.
 */

import { cleanup, render, waitFor } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RouterProvider } from "react-router/dom";

// ---------------------------------------------------------------------------
// Tauri IPC stubs — prevent invoke() and isTauri() errors in jsdom
// ---------------------------------------------------------------------------
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(null),
  isTauri: vi.fn().mockReturnValue(false),
}));

import { createTestRouter } from "@/app/router";
import { ThemeProvider } from "@/components/theme-provider";
import { UIProvider } from "@/components/ui/ui-provider";

// ---------------------------------------------------------------------------
// P0 routes to audit
// ---------------------------------------------------------------------------
const P0_PATHS = [
  "/dashboard",
  "/connections",
  "/groups",
  "/routes",
  "/queue",
  "/history",
  "/onboarding",
  "/settings",
] as const;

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

afterEach(() => {
  document.documentElement.classList.remove("dark");
  cleanup();
});

describe("TM-01 axe-core full-surface P0 audit — light mode", () => {
  it.each(P0_PATHS)("has zero violations on %s (light)", async (path) => {
    document.documentElement.classList.remove("dark");
    document.documentElement.classList.add("light");

    const router = createTestRouter(path);
    const { container, unmount } = render(
      <ThemeProvider defaultTheme="light">
        <UIProvider>
          <RouterProvider router={router} />
        </UIProvider>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(container.querySelector("main")).toBeTruthy();
    });

    const results = await axe.run(container, {
      rules: { "color-contrast": { enabled: true } },
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21aa"],
      },
    });

    expect(
      results.violations.map(
        ({ id, help, nodes }) =>
          `${path} (light): ${id} — ${help} (${nodes.length} nodes)`,
      ),
    ).toEqual([]);

    unmount();
  });
});

describe("TM-01 axe-core full-surface P0 audit — dark mode", () => {
  it.each(P0_PATHS)("has zero violations on %s (dark)", async (path) => {
    document.documentElement.classList.remove("light");
    document.documentElement.classList.add("dark");

    const router = createTestRouter(path);
    const { container, unmount } = render(
      <ThemeProvider defaultTheme="dark">
        <UIProvider>
          <RouterProvider router={router} />
        </UIProvider>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(container.querySelector("main")).toBeTruthy();
    });

    const results = await axe.run(container, {
      rules: { "color-contrast": { enabled: true } },
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21aa"],
      },
    });

    expect(
      results.violations.map(
        ({ id, help, nodes }) =>
          `${path} (dark): ${id} — ${help} (${nodes.length} nodes)`,
      ),
    ).toEqual([]);

    unmount();
  });
});
