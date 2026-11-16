import { AlertTriangle } from "lucide-react";
import { isRouteErrorResponse, Link, useRouteError } from "react-router";

export function AppErrorBoundary() {
  const error = useRouteError();
  const message = isRouteErrorResponse(error)
    ? `Lỗi ${error.status}: ${error.statusText || "Không thể mở màn hình này."}`
    : "Một màn hình gặp lỗi khi được mở. Hãy quay lại tổng quan và thử lại.";

  return (
    <main className="grid min-h-svh place-items-center bg-background px-5 py-10">
      <section
        aria-labelledby="route-error-title"
        className="max-w-lg rounded-2xl border border-border bg-card p-6 text-center shadow-sm sm:p-8"
      >
        <span className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-destructive/10 text-destructive">
          <AlertTriangle aria-hidden="true" className="size-5" />
        </span>
        <h1
          className="text-2xl font-semibold tracking-tight"
          id="route-error-title"
        >
          Không mở được màn hình
        </h1>
        <p
          className="mt-2 text-sm leading-6 text-muted-foreground"
          role="alert"
        >
          {message}
        </p>
        <Link
          className="mt-6 inline-flex min-h-11 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          to="/dashboard"
        >
          Về tổng quan
        </Link>
      </section>
    </main>
  );
}
