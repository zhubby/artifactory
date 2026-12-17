/**
 * [INPUT]: 依赖当前页面布局类名与共用骨架块。
 * [OUTPUT]: 提供工作区标题、版本详情与构建详情的首读占位。窄屏预留构建信息一行。
 * [POS]: 工作区权限未就绪及详情请求未返回时共用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Loading, SkeletonBlock } from "@/components/common";

export function PageTitleSkeleton({ action = false, compact = false }: { action?: boolean; compact?: boolean }) {
  return <div className={compact ? "page-title page-title-compact" : "page-title"} aria-hidden="true">
    <div className="min-w-0">
      {!compact && <SkeletonBlock className="my-1 w-20" />}
      <SkeletonBlock className="mt-2 h-8 w-44" />
      <SkeletonBlock className="mt-3 mb-2 w-64" />
    </div>
    {action && <div className="page-actions"><SkeletonBlock className="h-9 w-24" /></div>}
  </div>;
}

function TabSkeleton({ count }: { count: number }) {
  return <div className="ui-tabs">
    {Array.from({ length: count }, (_, index) => <SkeletonBlock className="my-1 h-8 w-14" key={index} />)}
  </div>;
}

export function BuildDetailSkeleton() {
  return <Loading>
    <div className="build-detail" data-skeleton="build-detail">
      <div className="build-detail-back"><SkeletonBlock className="w-28" /></div>
      <header className="build-detail-header">
        <div className="build-detail-heading">
          <SkeletonBlock className="h-7 w-28" />
          <SkeletonBlock className="h-5 w-14" />
          <SkeletonBlock className="size-4 rounded-full" />
        </div>
      </header>
      <div className="build-detail-info"><SkeletonBlock className="w-36" /></div>
      <dl className="build-detail-meta">
        {Array.from({ length: 6 }, (_, index) => <div key={index}>
          <dt><SkeletonBlock className="w-12" /></dt>
          <dd><SkeletonBlock className="w-20" /></dd>
        </div>)}
      </dl>
      <div className="build-detail-tabs-wrap"><TabSkeleton count={7} /></div>
      <section className="build-process">
        <div className="panel build-process-overview">
          <header className="build-process-summary">
            <SkeletonBlock className="build-process-summary-icon" />
            <div className="build-process-summary-copy">
              <SkeletonBlock className="h-4 w-36" />
              <SkeletonBlock className="mt-2 w-48" />
            </div>
          </header>
          <ol className="build-process-stages">
            {Array.from({ length: 5 }, (_, index) => <li className="build-process-stage" key={index}>
              <div className="build-process-stage-copy"><SkeletonBlock className="w-14" /><SkeletonBlock className="w-10" /></div>
            </li>)}
          </ol>
        </div>
      </section>
    </div>
  </Loading>;
}

export function ReleaseDetailSkeleton() {
  return <Loading>
    <div data-skeleton="release-detail">
      <SkeletonBlock className="mb-5 w-20" />
      <PageTitleSkeleton action />
      <div className="build-meta"><SkeletonBlock className="w-20" /><SkeletonBlock className="w-20" /></div>
      <TabSkeleton count={3} />
      <div className="space-y-5">
        {[0, 1].map(section => <section className="panel" key={section}>
          <div className="section-title"><SkeletonBlock className="h-4 w-28" /></div>
          <div className="p-5"><SkeletonBlock className="w-3/5" /></div>
        </section>)}
      </div>
    </div>
  </Loading>;
}

export function NodeTrendSkeleton() {
  return <Loading>
    <div className="node-trend-grid">
      {[0, 1].map(chart => <div className="node-trend-card" key={chart}>
        <SkeletonBlock className="mx-1 mb-3.5 h-4 w-24" />
        <div className="node-trend-plot grid content-around gap-4 px-4">
          {[0, 1, 2, 3].map(line => <div className="border-b border-dashed border-border" key={line} />)}
        </div>
      </div>)}
    </div>
  </Loading>;
}
