import { Blocks, type LucideIcon } from "lucide-react";

import type { AppPage } from "@/app/navigation";

type PagePlaceholderProps = {
  page: AppPage;
};

function PreviewSkeleton({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <div className="rounded-2xl border border-border bg-card p-5 sm:p-6">
      <div className="mb-6 flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted text-foreground">
          <Icon aria-hidden="true" className="size-5" />
        </span>
        <div className="min-w-0 space-y-2">
          <div className="font-medium">Vùng nội dung tạm</div>
          <p className="text-sm leading-6 text-muted-foreground">
            Bố cục mẫu để giữ chỗ cho màn hình này. Tính năng sẽ được thêm theo
            task tương ứng.
          </p>
        </div>
      </div>
      <div aria-hidden="true" className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-3 rounded-xl border border-border/70 p-4">
          <div className="h-3 w-24 animate-pulse rounded bg-muted motion-reduce:animate-none" />
          <div className="h-5 w-40 max-w-full animate-pulse rounded bg-muted motion-reduce:animate-none" />
          <div className="h-3 w-full animate-pulse rounded bg-muted/70 motion-reduce:animate-none" />
        </div>
        <div className="space-y-3 rounded-xl border border-border/70 p-4">
          <div className="h-3 w-28 animate-pulse rounded bg-muted motion-reduce:animate-none" />
          <div className="h-5 w-32 max-w-full animate-pulse rounded bg-muted motion-reduce:animate-none" />
          <div className="h-3 w-4/5 animate-pulse rounded bg-muted/70 motion-reduce:animate-none" />
        </div>
      </div>
    </div>
  );
}

export function PagePlaceholder({ page }: PagePlaceholderProps) {
  const Icon = page.icon;

  return (
    <div className="mx-auto w-full max-w-[1440px]">
      <header className="mb-8 max-w-3xl space-y-2">
        <p className="text-xs font-semibold tracking-[0.14em] text-muted-foreground">
          KHÔNG GIAN LÀM VIỆC
        </p>
        <h1 className="text-balance text-3xl font-semibold tracking-tight sm:text-4xl">
          {page.title}
        </h1>
        <p className="text-pretty text-base leading-7 text-muted-foreground">
          {page.description}
        </p>
      </header>
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(250px,0.6fr)]">
        <PreviewSkeleton icon={Icon} />
        <div className="flex min-h-44 flex-col justify-between rounded-2xl border border-dashed border-border bg-muted/30 p-5 sm:p-6">
          <div className="flex items-center gap-2 text-sm font-medium">
            <Blocks
              aria-hidden="true"
              className="size-4 text-muted-foreground"
            />
            Khung giao diện sẵn sàng
          </div>
          <p className="mt-6 text-sm leading-6 text-muted-foreground">
            Trang này chưa có thao tác sản phẩm. Các liên kết bên trái giúp bạn
            chuyển giữa những màn hình đã khai báo.
          </p>
        </div>
      </div>
    </div>
  );
}
