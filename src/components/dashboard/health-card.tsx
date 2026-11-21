import type { ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { Link } from "react-router";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

type BadgeVariant = "default" | "secondary" | "destructive" | "outline";

type HealthCardProps = {
  title: string;
  value: string;
  detail: string;
  stateLabel: string;
  stateVariant: BadgeVariant;
  href: string;
  icon: ReactNode;
};

export function HealthCard({
  title,
  value,
  detail,
  stateLabel,
  stateVariant,
  href,
  icon,
}: HealthCardProps) {
  return (
    <Link
      to={href}
      className="group block h-full rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
    >
      <Card className="h-full transition-shadow hover:ring-primary/40">
        <CardHeader className="flex-row items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
              {icon}
            </span>
            <CardTitle role="heading" aria-level={3} className="truncate">
              {title}
            </CardTitle>
          </div>
          <Badge variant={stateVariant}>{stateLabel}</Badge>
        </CardHeader>
        <CardContent className="mt-auto space-y-2">
          <p className="text-2xl font-semibold tracking-tight tabular-nums">
            {value}
          </p>
          <p className="min-h-10 text-sm leading-5 text-muted-foreground">
            {detail}
          </p>
          <span className="inline-flex items-center gap-1 text-sm font-medium text-primary">
            Xem chi tiết
            <ArrowUpRight
              className="size-4 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
              aria-hidden="true"
            />
          </span>
        </CardContent>
      </Card>
    </Link>
  );
}
