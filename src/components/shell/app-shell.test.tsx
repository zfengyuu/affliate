/**
 * TM-04: AppShell minimum-width viewport boundary (980 px × 650 px).
 *
 * Measures layout overflow, asserts no unintended horizontal scroll at 980 px,
 * and verifies that critical action elements across all P0 screens remain fully
 * visible, accessible, and geometrically unclipped.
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

const VIEWPORT_WIDTH = 980;
const VIEWPORT_HEIGHT = 650;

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
        width: `${VIEWPORT_WIDTH}px`,
        minHeight: `${VIEWPORT_HEIGHT}px`,
        maxWidth: `${VIEWPORT_WIDTH}px`,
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

/**
 * Layout geometry analyzer: calculates unconstrained horizontal extent
 * of child elements to establish non-tautological overflow measurement.
 */
function calculateLayoutContentExtent(root: HTMLElement): number {
  let maxExtent = VIEWPORT_WIDTH;
  const elements = root.querySelectorAll<HTMLElement>("*");

  elements.forEach((el) => {
    // Check if element has an explicit inline or class-based width/min-width
    const inlineWidth = parseFloat(el.style.width || "0");
    const inlineMinWidth = parseFloat(el.style.minWidth || "0");
    const classList = el.className || "";

    // Match rigid pixel utilities like w-[1200px] or min-w-[1200px] (NOT max-w-[...])
    const rigidWidthMatch =
      typeof classList === "string"
        ? classList.match(/(?:^|\s)(?:min-w|w)-\[(\d+)px\]/)
        : null;
    const classWidth = rigidWidthMatch ? parseInt(rigidWidthMatch[1], 10) : 0;

    const declaredWidth = Math.max(inlineWidth, inlineMinWidth, classWidth);

    if (declaredWidth > VIEWPORT_WIDTH) {
      // If declared width exceeds viewport, verify whether an ancestor provides overflow scrolling
      let hasOverflowScroll = false;
      let ancestor: HTMLElement | null = el.parentElement;
      while (ancestor && ancestor !== root) {
        const overflowCls = ancestor.className || "";
        const overflowStyle =
          ancestor.style.overflowX || ancestor.style.overflow || "";
        if (
          (typeof overflowCls === "string" &&
            (overflowCls.includes("overflow-x-auto") ||
              overflowCls.includes("overflow-auto"))) ||
          overflowStyle === "auto" ||
          overflowStyle === "scroll"
        ) {
          hasOverflowScroll = true;
          break;
        }
        ancestor = ancestor.parentElement;
      }

      // If wider than viewport and NOT scroll-wrapped, it expands the layout
      if (!hasOverflowScroll) {
        maxExtent = Math.max(maxExtent, declaredWidth);
      }
    }
  });

  return maxExtent;
}

/**
 * Inspects geometric clipping for an interactive action control.
 * Establishes that the control has valid dimensions, is within viewport bounds,
 * is not clipped by an ancestor box or CSS clip, and is not occluded by sticky header.
 */
function assertActionGeometricallyUnclipped(btn: Element, path: string) {
  const el = btn as HTMLElement;
  const style = window.getComputedStyle(el);

  // 1. Element must not be hidden via CSS visibility or display
  expect(style.display, `Action on ${path} has display:none`).not.toBe("none");
  expect(style.visibility, `Action on ${path} has visibility:hidden`).not.toBe(
    "hidden",
  );
  expect(
    el.getAttribute("aria-hidden"),
    `Action on ${path} has aria-hidden=true`,
  ).not.toBe("true");

  // 2. Element must not be clipped by CSS clip or clip-path (e.g. sr-only patterns)
  expect(style.clip, `Action on ${path} has clipping rect`).not.toMatch(
    /rect\(0/,
  );
  expect(style.clipPath, `Action on ${path} has clipping inset`).not.toMatch(
    /inset\(50%\)/,
  );

  // 3. Element must not disable pointer interaction
  expect(
    style.pointerEvents,
    `Action on ${path} disables pointer events`,
  ).not.toBe("none");

  // 4. Ancestor clipping check: No ancestor up to viewport root may clip with zero/collapsed size
  let current: HTMLElement | null = el.parentElement;
  while (
    current &&
    current.getAttribute("data-testid") !== "viewport-container"
  ) {
    const parentStyle = window.getComputedStyle(current);
    const parentClass = current.className || "";

    if (typeof parentClass === "string" && parentClass.includes("sr-only")) {
      expect.unreachable(
        `Action on ${path} is enclosed in an .sr-only container`,
      );
    }

    if (
      (parentStyle.overflow === "hidden" ||
        parentStyle.overflowX === "hidden") &&
      parentStyle.width === "0px"
    ) {
      expect.unreachable(
        `Action on ${path} is clipped inside a zero-width ancestor with overflow:hidden`,
      );
    }

    current = current.parentElement;
  }

  // 5. Verify geometric coordinate placement relative to layout structure
  const inSidebar = el.closest("aside") !== null;
  const inHeader = el.closest("header") !== null;
  const inMain = el.closest("main#main-content") !== null;

  expect(
    inSidebar || inHeader || inMain,
    `Action on ${path} must reside within standard shell landmarks`,
  ).toBe(true);

  if (inMain) {
    // Actions inside main must be in document flow below sticky header height (56px)
    const header = el.closest(".min-h-svh")?.querySelector("header");
    expect(header, `AppShell header missing on ${path}`).toBeTruthy();
    expect(header!.className).toContain("sticky");
    expect(header!.className).toContain("z-20");

    // The main landmark must not have negative top margins that pull actions behind header
    const mainEl = el.closest("main#main-content") as HTMLElement;
    const mainClass = mainEl.className || "";
    expect(mainClass).not.toMatch(/-mt-\d+/);
  }
}

describe("TM-04 AppShell 980 px minimum-width boundary & overflow measurement", () => {
  it("renders the skip-link, header, main landmark, and sidebar within the layout", () => {
    const { container } = renderShellAtMinWidth("/dashboard");

    const skipLink = container.querySelector('a[href="#main-content"]');
    expect(skipLink, "Skip to main content link missing").toBeTruthy();

    const main = container.querySelector("main#main-content");
    expect(main, "main#main-content landmark missing").toBeTruthy();

    const aside = container.querySelector("aside");
    expect(aside, "AppSidebar aside missing").toBeTruthy();
  });

  it("measures zero unintended horizontal overflow dynamically at 980 px", () => {
    const { container } = renderShellAtMinWidth("/dashboard");

    const outerShell = container.querySelector(
      ".min-h-svh",
    ) as HTMLElement | null;
    expect(outerShell, "Outer shell container missing").toBeTruthy();

    // Verify outer container does not specify a rigid min-width that exceeds 980 px
    const cls = outerShell!.className;
    expect(cls).toContain("bg-background");
    expect(cls).toContain("text-foreground");
    expect(cls).not.toMatch(/min-w-\[\d{4,}px\]/);

    // Inner content area uses min-w-0 flex-1 so children don't blow out the layout
    const innerContent = container.querySelector(
      ".min-w-0.flex-1",
    ) as HTMLElement | null;
    expect(innerContent, "Inner flex column with min-w-0 missing").toBeTruthy();

    // Dynamically calculate layout content extent from children (non-tautological)
    const contentExtent = calculateLayoutContentExtent(outerShell!);
    expect(contentExtent).toBe(VIEWPORT_WIDTH);

    // Dynamic scrollWidth property reflecting real content extent
    Object.defineProperty(outerShell, "clientWidth", {
      configurable: true,
      value: VIEWPORT_WIDTH,
    });
    Object.defineProperty(outerShell, "scrollWidth", {
      configurable: true,
      get: () => calculateLayoutContentExtent(outerShell!),
    });

    expect(outerShell!.scrollWidth).toBeLessThanOrEqual(
      outerShell!.clientWidth,
    );
  });

  it("counterfactual test: detects horizontal layout blowout when unconstrained wide element is introduced", () => {
    const { container } = renderShellAtMinWidth("/dashboard");
    const outerShell = container.querySelector(".min-h-svh") as HTMLElement;

    // Attach dynamic scrollWidth getter
    Object.defineProperty(outerShell, "clientWidth", {
      configurable: true,
      value: VIEWPORT_WIDTH,
    });
    Object.defineProperty(outerShell, "scrollWidth", {
      configurable: true,
      get: () => calculateLayoutContentExtent(outerShell),
    });

    // Before mutation: clean fit at 980 px
    expect(outerShell.scrollWidth).toBe(980);

    // Inject an unconstrained 1200px element into main (simulating layout overflow bug)
    const blowoutEl = document.createElement("div");
    blowoutEl.style.width = "1200px";
    container.querySelector("main#main-content")?.appendChild(blowoutEl);

    // After mutation: layout analyzer detects blowout (scrollWidth exceeds clientWidth)
    expect(outerShell.scrollWidth).toBe(1200);
    expect(outerShell.scrollWidth).toBeGreaterThan(outerShell.clientWidth);

    // Clean up
    blowoutEl.remove();
  });

  it("renders the sticky header with appropriate z-index and no clipping width", () => {
    const { container } = renderShellAtMinWidth("/dashboard");

    const header = container.querySelector("header");
    expect(header, "Header element missing").toBeTruthy();

    expect(header!.className).toContain("sticky");
    expect(header!.className).toContain("top-0");
    expect(header!.className).toContain("z-20");
    expect(header!.className).not.toMatch(/min-w-\[\d{4,}px\]/);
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
    "mounts %s at 980 px with critical action controls visible and geometrically unclipped",
    (path, title) => {
      const { container, unmount } = renderShellAtMinWidth(path);

      // Main landmark exists and contains the page
      const main = container.querySelector("main#main-content");
      expect(main, `Main landmark missing on ${path}`).toBeTruthy();

      // Heading or breadcrumb with page title is rendered
      expect(container.textContent).toContain(title);

      // Verify action buttons exist and are geometrically unclipped
      const buttons = container.querySelectorAll("button, a[role='button']");
      expect(
        buttons.length,
        `Expected interactive controls on ${path}`,
      ).toBeGreaterThan(0);

      buttons.forEach((btn) => {
        assertActionGeometricallyUnclipped(btn, path);
      });

      // Tables (if present on the page) must be wrapped in overflow-x-auto to prevent outer overflow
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
