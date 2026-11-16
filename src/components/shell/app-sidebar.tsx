import { useState } from "react";
import { ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";
import { NavLink } from "react-router";

import { navigationGroups, appPages } from "@/app/navigation";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

function BrandMark() {
  return (
    <span
      aria-hidden="true"
      className="grid size-9 shrink-0 grid-cols-2 grid-rows-2 gap-1 rounded-xl bg-primary p-2"
    >
      <span className="rounded-[2px] bg-primary-foreground" />
      <span className="rounded-full bg-primary-foreground/60" />
      <span className="rounded-full bg-primary-foreground/60" />
      <span className="rounded-[2px] bg-primary-foreground" />
    </span>
  );
}

function SidebarLink({
  path,
  label,
  icon: Icon,
  collapsed,
}: {
  path: string;
  label: string;
  icon: LucideIcon;
  collapsed: boolean;
}) {
  return (
    <NavLink
      aria-label={collapsed ? label : undefined}
      className={({ isActive }) =>
        cn(
          "group flex min-h-11 shrink-0 items-center gap-3 rounded-xl px-3 text-sm font-medium text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar",
          collapsed && "md:justify-center md:px-0",
          isActive && "bg-sidebar-accent text-sidebar-accent-foreground",
        )
      }
      end
      title={collapsed ? label : undefined}
      to={path}
    >
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      <span className={cn("truncate", collapsed && "md:sr-only")}>{label}</span>
    </NavLink>
  );
}

export function AppSidebar() {
  const [collapsed, setCollapsed] = useState(false);

  return (
    <aside
      className={cn(
        "flex w-full shrink-0 flex-col border-b border-sidebar-border bg-sidebar md:sticky md:top-0 md:h-svh md:border-b-0 md:border-r md:transition-[width] md:duration-200 motion-reduce:md:transition-none",
        collapsed ? "md:w-[72px]" : "md:w-[240px]",
      )}
      data-collapsed={collapsed}
    >
      <div
        className={cn(
          "flex h-14 shrink-0 items-center gap-3 px-4",
          collapsed && "md:justify-center md:px-0",
        )}
      >
        <NavLink
          aria-label="Bòn Bon — Tổng quan"
          className="flex min-w-0 items-center gap-3 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          to="/dashboard"
        >
          <BrandMark />
          <span
            className={cn("min-w-0 leading-tight", collapsed && "md:sr-only")}
          >
            <span className="block truncate text-sm font-semibold tracking-tight">
              Bòn Bon
            </span>
            <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
              Automation
            </span>
          </span>
        </NavLink>
        <Button
          aria-controls="primary-navigation"
          aria-expanded={!collapsed}
          aria-label={collapsed ? "Expand navigation" : "Collapse navigation"}
          className="ml-auto hidden size-11 shrink-0 md:inline-flex md:ml-0"
          onClick={() => setCollapsed((current) => !current)}
          size="icon"
          type="button"
          variant="ghost"
        >
          {collapsed ? (
            <ChevronRight aria-hidden="true" />
          ) : (
            <ChevronLeft aria-hidden="true" />
          )}
        </Button>
      </div>
      <nav
        aria-label="Primary navigation"
        className="flex min-w-0 flex-row gap-2 overflow-x-auto p-2 md:flex-1 md:flex-col md:overflow-x-hidden md:overflow-y-auto"
        data-collapsed={collapsed}
        id="primary-navigation"
      >
        {navigationGroups.map((group) => {
          const pages = group.paths.map((path) =>
            appPages.find((page) => page.path === path),
          );

          return (
            <div
              className="flex shrink-0 flex-row gap-1 md:flex-col"
              key={group.label}
            >
              <p
                className={cn(
                  "hidden px-3 pb-1 pt-3 text-[11px] font-medium text-muted-foreground md:block",
                  collapsed && "md:sr-only",
                )}
              >
                {group.label}
              </p>
              {pages.map(
                (page) =>
                  page && (
                    <SidebarLink
                      collapsed={collapsed}
                      icon={page.icon}
                      key={page.path}
                      label={page.label}
                      path={page.path}
                    />
                  ),
              )}
            </div>
          );
        })}
      </nav>
      <div className="hidden border-t border-sidebar-border p-3 md:block">
        <p
          className={cn(
            "truncate text-xs text-muted-foreground",
            collapsed && "md:sr-only",
          )}
        >
          Không gian làm việc cục bộ
        </p>
      </div>
    </aside>
  );
}
