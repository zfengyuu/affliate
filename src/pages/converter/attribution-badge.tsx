import type { ComponentProps } from "react";
import {
  type AttributionRecord,
  type AttributionStatus,
  ATTRIBUTION_STATUS_METADATA,
} from "@bonbon/contracts";
import { Badge } from "@/components/ui/badge";
import { cn } from "cn";

export interface AttributionBadgeProps extends ComponentProps<typeof Badge> {
  status: AttributionStatus;
  record?: AttributionRecord;
  showDescription?: boolean;
}

export function AttributionBadge({
  status,
  record,
  showDescription = false,
  className,
  ...props
}: AttributionBadgeProps) {
  const effectiveStatus = record ? record.status : status;
  const meta = ATTRIBUTION_STATUS_METADATA[effectiveStatus];

  return (
    <div className="inline-flex flex-col gap-0.5" data-testid="attribution-badge-container">
      <Badge
        className={cn(
          "font-medium tracking-tight",
          effectiveStatus === "UNVERIFIED" && "border-dashed text-muted-foreground",
          className,
        )}
        data-status={effectiveStatus}
        data-testid="attribution-badge"
        variant={meta.badgeVariant}
        {...props}
      >
        {meta.labelVi}
      </Badge>
      {showDescription && (
        <span
          className="text-xs text-muted-foreground"
          data-testid="attribution-badge-description"
        >
          {meta.descriptionVi}
        </span>
      )}
    </div>
  );
}
