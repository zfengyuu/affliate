type PageSkeletonProps = {
  label?: string;
};

export function PageSkeleton({
  label = "Đang tải nội dung",
}: PageSkeletonProps) {
  return (
    <section aria-label={label} className="space-y-6" role="status">
      <div className="space-y-3">
        <div
          aria-hidden="true"
          className="h-3 w-28 animate-pulse rounded bg-muted motion-reduce:animate-none"
        />
        <div
          aria-hidden="true"
          className="h-8 w-64 max-w-full animate-pulse rounded bg-muted motion-reduce:animate-none"
        />
        <div
          aria-hidden="true"
          className="h-4 w-96 max-w-full animate-pulse rounded bg-muted motion-reduce:animate-none"
        />
      </div>
      <div className="rounded-2xl border border-border bg-card p-5 sm:p-6">
        <div
          aria-hidden="true"
          className="mb-6 h-5 w-40 animate-pulse rounded bg-muted motion-reduce:animate-none"
        />
        <div aria-hidden="true" className="grid gap-4 sm:grid-cols-2">
          <div className="h-28 animate-pulse rounded-xl bg-muted/70 motion-reduce:animate-none" />
          <div className="h-28 animate-pulse rounded-xl bg-muted/70 motion-reduce:animate-none" />
        </div>
      </div>
    </section>
  );
}
