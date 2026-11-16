import { Monitor, Moon, Sun } from "lucide-react";
import { Link, Outlet, useLocation, useNavigation } from "react-router";

import { getPage } from "@/app/navigation";
import { AppSidebar } from "@/components/shell/app-sidebar";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { Button } from "@/components/ui/button";
import { useTheme } from "@/components/theme-provider";

function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const isDark =
    theme === "dark" ||
    (theme === "system" && document.documentElement.classList.contains("dark"));

  return (
    <Button
      aria-label={isDark ? "Use light theme" : "Use dark theme"}
      aria-pressed={isDark}
      className="size-11"
      onClick={() => setTheme(isDark ? "light" : "dark")}
      size="icon"
      title={isDark ? "Use light theme" : "Use dark theme"}
      type="button"
      variant="ghost"
    >
      {isDark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
    </Button>
  );
}

function Breadcrumbs({ title }: { title: string }) {
  return (
    <nav aria-label="Breadcrumb" className="hidden sm:block">
      <ol className="flex items-center gap-2 text-sm text-muted-foreground">
        <li>
          <Link
            className="rounded-sm transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            to="/dashboard"
          >
            Không gian làm việc
          </Link>
        </li>
        <li aria-hidden="true" className="text-muted-foreground/60">
          /
        </li>
        <li aria-current="page" className="truncate">
          {title}
        </li>
      </ol>
    </nav>
  );
}

export function AppShell() {
  const location = useLocation();
  const navigation = useNavigation();
  const page = getPage(location.pathname);

  return (
    <div className="min-h-svh bg-background text-foreground md:flex">
      <a
        className="sr-only z-50 rounded-md bg-background px-4 py-2 text-foreground shadow focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:ring-2 focus:ring-ring"
        href="#main-content"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("main-content")?.focus();
        }}
      >
        Skip to main content
      </a>
      <AppSidebar />
      <div className="flex min-h-svh min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center border-b border-border bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/80 sm:px-6 lg:px-8">
          <div className="mx-auto flex w-full max-w-[1440px] items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
              <Monitor aria-hidden="true" className="size-4 shrink-0" />
              <span className="truncate">Ứng dụng cục bộ</span>
            </div>
            <ThemeToggle />
          </div>
        </header>
        <main
          className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-6 sm:px-6 sm:py-8 lg:px-8"
          id="main-content"
          tabIndex={-1}
        >
          {page ? (
            <div className="space-y-6">
              <Breadcrumbs title={page.title} />
              {navigation.state === "idle" ? <Outlet /> : <PageSkeleton />}
            </div>
          ) : location.pathname === "/" ? (
            <Outlet />
          ) : (
            <section
              aria-labelledby="route-missing-title"
              className="max-w-xl rounded-2xl border border-border bg-card p-6"
            >
              <h1 className="text-xl font-semibold" id="route-missing-title">
                Không tìm thấy màn hình
              </h1>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">
                Đường dẫn này không nằm trong danh sách màn hình của ứng dụng.
              </p>
              <Link
                className="mt-5 inline-flex min-h-11 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                to="/dashboard"
              >
                Về tổng quan
              </Link>
            </section>
          )}
        </main>
        <footer className="border-t border-border px-4 py-4 text-center text-xs text-muted-foreground sm:px-6 lg:px-8">
          Bòn Bon Automation · Thiết kế cho không gian làm việc cục bộ
        </footer>
      </div>
    </div>
  );
}
