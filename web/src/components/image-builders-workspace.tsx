/**
 * [INPUT]: 依赖租户镜像执行查询、ImageBuild 观测状态和构建路径。
 * [OUTPUT]: 提供支持后台刷新的镜像构建器列表和构建详情入口。
 * [POS]: 在租户工作台内呈现 Kubernetes 镜像构建与发布实例。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { Empty, ErrorBox, Loading, PageTitle, Status } from "@/components/common";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { useRemote } from "@/lib/api";
import { buildPath } from "@/lib/routes";
import { Link } from "@/lib/tenant";
import type { ImageBuilder, ImageBuilderPage } from "@/lib/types";

function BuilderRow({ item }: { item: ImageBuilder }) {
  const { t, date } = useUI();
  const { instance } = item;
  const phase = instance.state === "present" && instance.phase;
  const instanceStatus = phase ? t(`imageBuilders.phase.${phase}`) : t(`imageBuilders.state.${instance.state}`);
  return (
    <li className="grid min-w-0 gap-4 px-4 py-5 sm:px-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Link
            className="inline-flex min-w-0 items-center gap-1.5 font-medium text-foreground hover:text-primary"
            href={buildPath(item.project_slug, item.build_number, item.release_id)}
          >
            <span className="wrap-anywhere">{item.project_name} · #{item.build_number}</span>
            <ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
          </Link>
          <Status value={item.status} small />
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          <span className="wrap-anywhere font-mono text-foreground">{item.image_name}</span>
          {" · "}{t(`imageBuilders.operation.${item.operation}`)} · <time dateTime={item.created_at}>{date(item.created_at)}</time>
        </p>
      </div>
      <dl className="grid min-w-0 grid-cols-2 gap-3 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,2fr)]">
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">{t("imageBuilders.pool")}</dt>
          <dd className="mt-1 wrap-anywhere font-mono text-xs text-foreground">{item.pool}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">{t("imageBuilders.platforms")}</dt>
          <dd className="mt-1 wrap-anywhere font-mono text-xs text-foreground">{item.platforms.join(" · ")}</dd>
        </div>
        <div className="col-span-2 min-w-0 sm:col-span-1">
          <dt className="text-xs text-muted-foreground">{t("imageBuilders.instance")}</dt>
          <dd className="mt-1 text-xs text-foreground">
            {instanceStatus}
            {instance.state === "present" && (
              <code className="mt-1 block wrap-anywhere text-muted-foreground">{instance.namespace}/{instance.name}</code>
            )}
          </dd>
        </div>
      </dl>
    </li>
  );
}

export function ImageBuildersWorkspace() {
  const { t } = useUI();
  const [cursors, setCursors] = useState<string[]>([]);
  const before = cursors.at(-1);
  const remote = useRemote<ImageBuilderPage>(`/image-builders${before ? `?before=${encodeURIComponent(before)}` : ""}`);
  const page = remote.data;
  const unavailable = page?.items.some(item => item.instance.state === "unavailable");

  return (
    <section>
      <PageTitle
        eyebrow={t("workspace.tenant")}
        title={t("imageBuilders.title")}
        description={t("imageBuilders.description")}
      />
      <ErrorBox message={remote.error} />
      {(remote.error || unavailable) && (
        <div className="mb-4 flex flex-wrap items-center gap-3">
          {unavailable && <p className="text-sm text-muted-foreground" role="status">{t("imageBuilders.unavailable")}</p>}
          <Button variant="secondary" onClick={() => void remote.reload()}>{t("common.retry")}</Button>
        </div>
      )}
      {!page ? !remote.error && <Loading /> : (
        <div className="panel">
          {page.items.length ? (
            <ul className="divide-y divide-border" aria-label={t("imageBuilders.title")}>
              {page.items.map(item => <BuilderRow key={item.id} item={item} />)}
            </ul>
          ) : (
            <Empty
              title={t(page.enabled ? "imageBuilders.empty" : "imageBuilders.disabled")}
              detail={t(page.enabled ? "imageBuilders.emptyDetail" : "imageBuilders.disabledDetail")}
            />
          )}
        </div>
      )}
      {(cursors.length > 0 || page?.next_before) && (
        <nav className="mt-5 flex items-center justify-end gap-3" aria-label={t("imageBuilders.pages")}>
          <Button variant="secondary" disabled={!cursors.length} onClick={() => setCursors(cursors.slice(0, -1))}>
            {t("common.previous")}
          </Button>
          <span className="text-sm text-muted-foreground">{t("imageBuilders.page", { page: cursors.length + 1 })}</span>
          <Button variant="secondary" disabled={!page?.next_before} onClick={() => {
            if (page?.next_before) setCursors([...cursors, page.next_before]);
          }}>
            {t("common.next")}
          </Button>
        </nav>
      )}
    </section>
  );
}
