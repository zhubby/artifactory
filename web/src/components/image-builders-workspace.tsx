/**
 * [INPUT]: 依赖工作空间 Kubernetes ImageBuild、Pod 观测接口与共享状态。
 * [OUTPUT]: 提供等高资源摘要行、名称搜索与只读实例详情。
 * [POS]: 镜像构建器显示当前集群资源与对应 Pod。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useState, type ReactNode } from "react";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { Empty, ErrorBox, Loading, PageTitle, SkeletonBlock, Status } from "@/components/common";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { ListToolbar } from "@/components/ui/list-toolbar";
import { useRemote } from "@/lib/api";
import type { ImageBuilder, ImageBuilderDetail, ImageBuilderPage, ImageBuilderPod } from "@/lib/types";

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0">
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd className="mt-1 wrap-anywhere font-mono text-code leading-relaxed">{children ?? "—"}</dd>
  </div>;
}

function Timestamp({ value }: { value: string | null }) {
  const { date } = useUI();
  return value ? <time dateTime={value} title={value}>{date(value)}</time> : "—";
}

function ResourceQuantities({ values }: { values: Record<string, string> }) {
  const entries = Object.entries(values);
  return entries.length ? entries.map(([name, value]) => (
    <span key={name} className="block">{name} {value}</span>
  )) : "—";
}

function Phase({ value }: { value: string | null }) {
  const { t } = useUI();
  return <Status small value={value?.toLowerCase() || "unknown"} label={value || t("imageBuilders.awaitingStatus")} />;
}

function Ready({ value }: { value: boolean | null }) {
  const { t } = useUI();
  const status = value === null ? "unknown" : value ? "ready" : "not_ready";
  return <Status small value={status} label={t(`imageBuilders.readiness.${status}`)} />;
}

const builderRowClass = "grid h-44 min-w-0 content-center items-center gap-3 px-4 sm:h-32 sm:px-5 lg:h-20 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]";
const resourceSpecClass = "rounded-2xl border border-border bg-card p-4 sm:p-5";
const resourceFactsClass = "grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3";

export function ImageBuildersSkeleton() {
  return <Loading>
    <div className="panel">
      <ul className="divide-y divide-border">
        {[0, 1, 2].map(row => <li className={builderRowClass} key={row}>
          <div className="min-w-0"><SkeletonBlock className="mb-2 h-4 w-3/5" /><SkeletonBlock className="w-24" /></div>
          <div className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-4">
            {[0, 1, 2, 3].map(fact => <div className="grid gap-2 py-1" key={fact}>
              <SkeletonBlock className="w-14" /><SkeletonBlock className="w-4/5" />
            </div>)}
          </div>
        </li>)}
      </ul>
    </div>
  </Loading>;
}

function BuilderRow({ item, onOpen }: { item: ImageBuilder; onOpen: () => void }) {
  const { t } = useUI();
  return <li className={builderRowClass}>
    <div className="min-w-0">
      <Button variant="ghost" onClick={onOpen} title={item.name} className="max-w-full justify-start px-0 text-left hover:bg-transparent hover:text-primary">
        <span className="min-w-0 truncate font-mono">{item.name}</span>
        <ArrowUpRight className="shrink-0" aria-hidden="true" />
      </Button>
      <p className="truncate text-xs text-muted-foreground">{t("imageBuilders.imageBuild")}</p>
    </div>
    <dl className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-4 [&_dt]:truncate [&_dd]:flex [&_dd]:h-6 [&_dd]:items-center [&_dd>span]:min-w-0 [&_dd>span:not(.status)]:truncate [&_time]:truncate">
      <Fact label={t("imageBuilders.phase")}>{item.deletion_timestamp ? <Status small value="deleting" /> : <Phase value={item.phase} />}</Fact>
      <Fact label={t("imageBuilders.pool")}><span title={item.pool || undefined}>{item.pool || "—"}</span></Fact>
      <Fact label={t("imageBuilders.platforms")}><span title={item.platforms.join(" · ")}>{item.platforms.join(" · ") || "—"}</span></Fact>
      <Fact label={t("common.createdAt")}><Timestamp value={item.created_at} /></Fact>
    </dl>
  </li>;
}

function PodDetails({ pod }: { pod: ImageBuilderPod }) {
  const { t } = useUI();
  return <article className="rounded-2xl border border-border bg-card p-4 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <h4 className="min-w-0 wrap-anywhere font-mono text-sm font-medium">{pod.name}</h4>
      <Phase value={pod.phase} />
    </div>
    <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
      <Fact label={t("imageBuilders.platform")}>{pod.platform}</Fact>
      <Fact label={t("imageBuilders.node")}>{pod.node_name}</Fact>
      <Fact label={t("imageBuilders.startTime")}><Timestamp value={pod.start_time} /></Fact>
      <Fact label={t("common.createdAt")}><Timestamp value={pod.created_at} /></Fact>
      <Fact label={t("imageBuilders.reason")}>{pod.reason}</Fact>
      {pod.deletion_timestamp && <Fact label={t("imageBuilders.deletionTime")}><Timestamp value={pod.deletion_timestamp} /></Fact>}
      <Fact label="UID">{pod.uid}</Fact>
    </dl>
    {pod.conditions.length > 0 && <details className="mt-4 border-t border-border pt-3">
      <summary className="py-2 text-sm font-medium">{t("imageBuilders.conditions")}</summary>
      <ul className="mt-2 divide-y divide-border">
        {pod.conditions.map(condition => <li key={condition.type} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2 font-mono text-code leading-relaxed">
          <span className="break-all text-foreground">{condition.type}</span>
          <Status small appearance="text" value={condition.status === "True" ? "ready" : condition.status === "False" ? "not_ready" : "unknown"} label={condition.status} />
          {condition.reason && <span className="break-all text-muted-foreground">{condition.reason}</span>}
          <span className="text-muted-foreground"><Timestamp value={condition.last_transition_time} /></span>
        </li>)}
      </ul>
    </details>}
    {pod.containers.length > 0 && <section className="mt-4 border-t border-border pt-4">
      <h5 className="text-sm font-medium">{t("imageBuilders.containers")}</h5>
      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        {pod.containers.map(container => <div key={`${container.init}/${container.name}`} className="min-w-0 rounded-xl bg-secondary p-3">
          <h6 className="wrap-anywhere font-mono text-code font-medium">
            {container.name}{container.init ? ` · ${t("imageBuilders.initContainer")}` : ""}
          </h6>
          {container.image && <p className="mt-1 wrap-anywhere font-mono text-code text-muted-foreground">{container.image}</p>}
          <dl className="mt-3 grid grid-cols-2 gap-3">
            <Fact label={t("common.status")}><Phase value={container.state} /></Fact>
            <Fact label={t("imageBuilders.ready")}><Ready value={container.ready} /></Fact>
            <Fact label={t("imageBuilders.restarts")}>{container.restart_count}</Fact>
            <Fact label={t("imageBuilders.exitCode")}>{container.exit_code}</Fact>
            {container.reason && <Fact label={t("imageBuilders.reason")}>{container.reason}</Fact>}
            <Fact label={t("imageBuilders.requests")}><ResourceQuantities values={container.requests} /></Fact>
            <Fact label={t("imageBuilders.limits")}><ResourceQuantities values={container.limits} /></Fact>
          </dl>
        </div>)}
      </div>
    </section>}
  </article>;
}

function BuilderDetails({ item, onClose }: { item: ImageBuilder; onClose: () => void }) {
  const { t } = useUI();
  const remote = useRemote<ImageBuilderDetail>(`/image-builders/${encodeURIComponent(item.name)}?uid=${encodeURIComponent(item.uid)}`);
  const data = remote.error ? undefined : remote.data;

  return <Modal open onOpenChange={open => { if (!open) onClose(); }} size="wide"
    title={<span className="block wrap-anywhere">{t("imageBuilders.details")}</span>}
    description={`ImageBuild · ${item.namespace}/${item.name}`}
    footer={<Button variant="secondary" onClick={() => void remote.reload()}>
      <RefreshCw aria-hidden="true" />{t(remote.error || data?.pods_available === false ? "common.retry" : "common.refresh")}
    </Button>}>
    <ErrorBox message={remote.error} />
    {!data ? !remote.error && <Loading>
      <div className={resourceSpecClass}>
        <dl className={resourceFactsClass}>
          {Array.from({ length: 11 }, (_, field) => <div className="space-y-2" key={field}>
            <dt><SkeletonBlock className="w-20" /></dt><dd><SkeletonBlock className="w-3/5" /></dd>
          </div>)}
        </dl>
      </div>
      <div className="mt-6"><SkeletonBlock className="h-4 w-16" /><SkeletonBlock className="mt-3 h-20 w-full" /></div>
    </Loading> : <>
      <section aria-label={t("imageBuilders.resourceSpec")} className={resourceSpecClass}>
        <dl className={resourceFactsClass}>
          <Fact label={t("imageBuilders.phase")}><Phase value={data.resource.phase} /></Fact>
          <Fact label={t("imageBuilders.pool")}>{data.resource.pool}</Fact>
          <Fact label={t("imageBuilders.platforms")}>{data.resource.platforms.join(" · ") || "—"}</Fact>
          <Fact label={t("imageBuilders.generation")}>{data.resource.generation}</Fact>
          <Fact label={t("imageBuilders.observedGeneration")}>{data.resource.observed_generation}</Fact>
          <Fact label={t("imageBuilders.timeoutSeconds")}>{data.resource.timeout_seconds}</Fact>
          <Fact label={t("imageBuilders.publishOnly")}>{String(data.resource.publish_only)}</Fact>
          <Fact label={t("imageBuilders.allowEmulation")}>{String(data.resource.allow_emulation)}</Fact>
          <Fact label={t("imageBuilders.cancelRequested")}><Status small value={data.resource.cancel_requested ? "canceling" : "not_requested"} /></Fact>
          <Fact label={t("common.createdAt")}><Timestamp value={data.resource.created_at} /></Fact>
          {data.resource.deletion_timestamp && <Fact label={t("imageBuilders.deletionTime")}><Timestamp value={data.resource.deletion_timestamp} /></Fact>}
          <Fact label="UID">{data.resource.uid}</Fact>
        </dl>
      </section>
      <section className="mt-6">
        <h3 className="font-medium">{t("imageBuilders.pods")}</h3>
        {!data.pods_available ? <p className="mt-3 text-sm text-muted-foreground" role="status">{t("imageBuilders.podsUnavailable")}</p> : (
          data.pods.length ? <div className="mt-3 grid gap-3">
            {data.pods.map(pod => <PodDetails key={pod.uid} pod={pod} />)}
          </div> : <p className="mt-3 text-sm text-muted-foreground">{t("imageBuilders.noPods")}</p>
        )}
      </section>
    </>}
  </Modal>;
}

export function ImageBuildersWorkspace() {
  const { t } = useUI();
  const [selected, setSelected] = useState<ImageBuilder>();
  const [query, setQuery] = useState("");
  const remote = useRemote<ImageBuilderPage>("/image-builders");
  const page = remote.data;
  const needle = query.trim().toLowerCase();
  const items = page?.items.filter(item => item.name.toLowerCase().includes(needle));

  return <section>
    <PageTitle
      eyebrow={t("workspace.workspace")}
      title={t("imageBuilders.title")}
      description={t("imageBuilders.description")}
    >
      <Button variant="secondary" onClick={() => void remote.reload()}>
        <RefreshCw aria-hidden="true" />{t(remote.error ? "common.retry" : "common.refresh")}
      </Button>
    </PageTitle>
    {page?.namespace && <p className="mb-4 text-sm text-muted-foreground">
      {t("imageBuilders.namespace")} <code className="wrap-anywhere text-foreground">{page.namespace}</code>
    </p>}
    {(Boolean(page?.items.length) || Boolean(query)) && <ListToolbar query={query} onQueryChange={setQuery}
      placeholder={t("imageBuilders.searchPlaceholder")} count={items?.length} />}
    <ErrorBox message={remote.error} />
    {!page ? !remote.error && <ImageBuildersSkeleton /> : (
      <div className="panel">
        {items?.length ? <ul className="divide-y divide-border" aria-label={t("imageBuilders.title")}>
          {items.map(item => <BuilderRow key={item.uid} item={item} onOpen={() => setSelected(item)} />)}
        </ul> : <Empty
          title={t(!page.enabled ? "imageBuilders.disabled" : needle ? "workspace.noResults" : "imageBuilders.empty")}
          detail={t(!page.enabled ? "imageBuilders.disabledDetail" : needle ? "imageBuilders.searchEmpty" : "imageBuilders.emptyDetail")}
          action={needle && <Button variant="secondary" onClick={() => setQuery("")}>{t("workspace.clearSearch")}</Button>}
        />}
      </div>
    )}
    {selected && <BuilderDetails key={selected.uid} item={selected} onClose={() => setSelected(undefined)} />}
  </section>;
}
