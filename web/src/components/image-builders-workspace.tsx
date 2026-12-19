/**
 * [INPUT]: 依赖镜像构建目录、持久日志、Pod 诊断与系统构建池权限。
 * [OUTPUT]: 提供构建分页、池配置与构建模式、真实平台日志和多平台 Pod 详情。
 * [POS]: 镜像构建器合并当前集群状态与 Pod 回收后的排查记录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, Pencil, RefreshCw } from "lucide-react";
import { Empty, ErrorBox, Loading, PageTitle, SkeletonBlock, Status } from "@/components/common";
import { ImageBuilderPoolEditor } from "@/components/image-builder-pool-editor";
import { ImageLogs } from "@/components/image-builds";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { ListToolbar } from "@/components/ui/list-toolbar";
import { useRemote } from "@/lib/api";
import type { ImageBuilder, ImageBuilderDetail, ImageBuilderPage, ImageBuilderPod, ImageBuilderPodDiagnostics, ImageBuilderPool, ImageBuilderPools } from "@/lib/types";

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0">
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd className="mt-1 wrap-anywhere font-mono text-code leading-relaxed">{children ?? "—"}</dd>
  </div>;
}

function Timestamp({ value }: { value?: string | null }) {
  const { locale } = useUI();
  if (!value) return "—";
  const instant = Date.parse(value);
  if (!Number.isFinite(instant)) return "—";
  return <time dateTime={value} title={value}>
    {new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(instant)}
  </time>;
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
const builderFactsClass = "grid min-w-0 grid-cols-2 gap-x-3 sm:grid-cols-[repeat(2,minmax(0,1fr))_repeat(2,minmax(0,1.5fr))]";
const resourceSpecClass = "rounded-2xl border border-border bg-card p-4 sm:p-5";
const resourceFactsClass = "grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3";
const PAGE_SIZE = 12;

export function ImageBuildersSkeleton() {
  return <Loading>
    <div className="panel">
      <ul className="divide-y divide-border">
        {[0, 1, 2].map(row => <li className={builderRowClass} key={row}>
          <div className="min-w-0"><SkeletonBlock className="mb-2 h-4 w-3/5" /><SkeletonBlock className="w-24" /></div>
          <div className={`${builderFactsClass} gap-y-2`}>
            {[0, 1, 2, 3].map(fact => <div className="grid gap-2 py-1" key={fact}>
              <SkeletonBlock className="w-14" /><SkeletonBlock className="w-4/5" />
            </div>)}
          </div>
        </li>)}
      </ul>
    </div>
  </Loading>;
}

function useBuilderLabel(item: ImageBuilder) {
  const { t } = useUI();
  const project = item.project_name || t("imageBuilders.projectUnavailable");
  const build = item.build_number == null
    ? t("imageBuilders.buildUnavailable")
    : t("imageBuilders.buildNumber", { number: String(item.build_number) });
  const summary = item.target ? `${build} · ${item.target}` : build;
  return { project, summary, label: `${project} · ${summary}` };
}

function BuilderRow({ item, onOpen, onOpenPool }: { item: ImageBuilder; onOpen: () => void; onOpenPool: () => void }) {
  const { t } = useUI();
  const { project, summary, label } = useBuilderLabel(item);
  return <li className={builderRowClass}>
    <div className="min-w-0">
      <Button variant="ghost" onClick={onOpen} title={label} aria-label={label} aria-haspopup="dialog" className="max-w-full justify-start px-0 text-left hover:bg-transparent hover:text-primary">
        <span className="min-w-0 truncate">{project}</span>
        <ArrowUpRight className="shrink-0" aria-hidden="true" />
      </Button>
      <p className="truncate text-xs text-muted-foreground" title={summary}>{summary}</p>
    </div>
    <dl className={`${builderFactsClass} gap-y-1 [&_dt]:truncate [&_dd]:flex [&_dd]:min-h-6 [&_dd]:items-center [&_dd>span]:min-w-0 [&_dd>span:not(.status)]:truncate [&_time]:font-sans`}>
      <Fact label={t("imageBuilders.phase")}>{item.deletion_timestamp ? <Status small value="deleting" /> : <Phase value={item.phase} />}</Fact>
      <Fact label={t("imageBuilders.pool")}>
        {item.pool && <button type="button" onClick={onOpenPool} aria-haspopup="dialog"
          aria-label={t("imageBuilders.openPool", { name: item.pool })} title={item.pool}
          className="inline-flex min-h-6 max-w-full cursor-pointer items-center gap-1 rounded-sm text-primary underline decoration-muted-foreground underline-offset-2 hover:decoration-current">
          <span className="truncate">{item.pool}</span><ArrowUpRight size={13} className="shrink-0" aria-hidden="true" />
        </button>}
      </Fact>
      <Fact label={t("imageBuilders.platforms")}><span title={item.platforms.join(" · ")}>{item.platforms.join(" · ") || "—"}</span></Fact>
      <Fact label={t("common.createdAt")}><Timestamp value={item.created_at} /></Fact>
    </dl>
  </li>;
}

function PoolDetails({ name, pool }: { name: string; pool?: ImageBuilderPool }) {
  const { t, number } = useUI();
  return <section className={resourceSpecClass} aria-label={t("imageBuilders.poolConfiguration")}>
    <h3 className="wrap-anywhere font-medium">{t("imageBuilders.poolNamed", { name })}</h3>
    {pool?.status === "available" ? <>
      <p className="mt-1 text-sm text-muted-foreground">{t("imageBuilders.poolCurrent")}</p>
      <dl className={`mt-4 ${resourceFactsClass}`}>
        <Fact label={t("imageBuilders.poolMaxActive")}>{number(pool.max_active)}</Fact>
        <Fact label={t("imageBuilders.poolMaxPerProject")}>{number(pool.max_per_project)}</Fact>
        <Fact label={t("imageBuilders.poolNodeSelector")}>
          {Object.keys(pool.node_selector).length ? Object.entries(pool.node_selector).map(([key, value]) => (
            <span key={key} className="block">{key}={value}</span>
          )) : t("imageBuilders.poolNoNodeSelector")}
        </Fact>
        {pool.emulation_platforms.length > 0 && <>
          <Fact label={t("imageBuilders.poolEmulationPlatforms")}>{pool.emulation_platforms.join(" · ")}</Fact>
          <Fact label={t("imageBuilders.poolEmulationNodeSelector")}>
            {Object.entries(pool.emulation_node_selector).map(([key, value]) => (
              <span key={key} className="block">{key}={value}</span>
            ))}
          </Fact>
        </>}
      </dl>
      <h4 className="mt-4 border-t border-border pt-4 text-sm font-medium">{t("imageBuilders.poolResources")}</h4>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(["source", "runner", "buildkit", "publisher"] as const).map(role => {
          const resources = pool.resources[role];
          return resources && <div key={role} className="min-w-0 rounded-xl bg-secondary p-3">
            <h5 className="text-xs font-medium">{t(`imageBuilders.poolRoles.${role}`)}</h5>
            <div className="mt-1 wrap-anywhere font-mono text-code">
              <ResourceQuantities values={{
                CPU: resources.cpu,
                [t("imageBuilders.poolMemory")]: resources.memory,
                [t("imageBuilders.poolStorage")]: resources.ephemeral_storage,
              }} />
            </div>
          </div>;
        })}
      </div>
    </> : <p className="mt-2 text-sm text-muted-foreground" role="status">
      {t(pool?.status === "missing" ? "imageBuilders.poolMissing" : "imageBuilders.poolUnavailable")}
    </p>}
  </section>;
}

function PodPlatform({ value, platforms }: { value: string | null; platforms: string[] }) {
  const { t } = useUI();
  if (value === "multi") return `${t("imageBuilders.multiPlatform")}${platforms.length ? ` (${platforms.join(" · ")})` : ""}`;
  return value === "publish" ? t("images.publication") : value ?? "—";
}

function PodDetails({ pod, platforms }: { pod: ImageBuilderPod; platforms: string[] }) {
  const { t } = useUI();
  return <article className="rounded-2xl border border-border bg-card p-4 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <h4 className="min-w-0 wrap-anywhere font-mono text-sm font-medium">{pod.name}</h4>
      <Phase value={pod.phase} />
    </div>
    <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
      <Fact label={t("imageBuilders.platform")}><PodPlatform value={pod.platform} platforms={platforms} /></Fact>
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

function PodDiagnostics({ archive, platforms }: { archive?: ImageBuilderPodDiagnostics | null; platforms: string[] }) {
  const { t, number } = useUI();
  return <section className={resourceSpecClass}>
    <h3 className="font-medium">{t("imageBuilders.podDiagnostics")}</h3>
    {!archive ? <p className="mt-2 text-sm text-muted-foreground">{t("imageBuilders.noPodDiagnostics")}</p> : <>
      {!archive.complete && <p className="mt-2 text-sm text-muted-foreground" role="status">{t("imageBuilders.incompletePodDiagnostics")}</p>}
      {archive.pods.length > 0 && <div className="mt-3 divide-y divide-border">
        {archive.pods.map(pod => <details key={pod.uid} className="min-w-0 py-2">
          <summary className="cursor-pointer wrap-anywhere py-2 text-sm font-medium">
            <PodPlatform value={pod.platform} platforms={platforms} /> · {pod.name}
          </summary>
          <dl className="my-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Fact label={t("imageBuilders.phase")}><Phase value={pod.phase ?? null} /></Fact>
            <Fact label={t("imageBuilders.node")}>{pod.node_name}</Fact>
            <Fact label={t("imageBuilders.reason")}>{pod.reason}</Fact>
            <Fact label="UID">{pod.uid}</Fact>
          </dl>
          {!pod.complete && archive.complete && <p className="mb-3 text-sm text-muted-foreground">{t("imageBuilders.incompletePodDiagnostics")}</p>}
          {pod.containers.length > 0 && <div className="my-3">
            <h4 className="text-sm font-medium">{t("imageBuilders.containers")}</h4>
            <ul className="mt-2 space-y-2">
              {pod.containers.map(container => <li key={`${container.init}/${container.name}`} className="rounded-xl bg-secondary p-3">
                <span className="wrap-anywhere font-mono text-code font-medium">{container.name}{container.init ? ` · ${t("imageBuilders.initContainer")}` : ""}</span>
                <dl className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3">
                  <Fact label={t("common.status")}><Phase value={container.state ?? null} /></Fact>
                  <Fact label={t("imageBuilders.reason")}>{container.reason}</Fact>
                  <Fact label={t("imageBuilders.exitCode")}>{container.exit_code}</Fact>
                  {container.waiting_reason && container.waiting_reason !== container.reason &&
                    <Fact label={t("imageBuilders.previousWaitingReason")}>{container.waiting_reason}</Fact>}
                </dl>
              </li>)}
            </ul>
          </div>}
          {pod.events.length > 0 && <div className="my-3">
            <h4 className="text-sm font-medium">{t("imageBuilders.podEvents")}</h4>
            <ul className="mt-2 divide-y divide-border">
              {pod.events.map(event => <li key={event.reason} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                <span className="wrap-anywhere font-mono text-code">{event.reason}</span>
                {event.count != null && <span className="text-muted-foreground">{t("imageBuilders.eventCount", { count: number(event.count) })}</span>}
                {event.observed_at && <span className="text-muted-foreground"><Timestamp value={event.observed_at} /></span>}
              </li>)}
            </ul>
          </div>}
        </details>)}
      </div>}
    </>}
  </section>;
}

function BuilderDetails({ item, poolFirst, onClose }: { item: ImageBuilder; poolFirst: boolean; onClose: () => void }) {
  const { t } = useUI();
  const remote = useRemote<ImageBuilderDetail>(`/image-builders/${encodeURIComponent(item.name)}?uid=${encodeURIComponent(item.uid)}`);
  const data = remote.error ? undefined : remote.data;
  const { label } = useBuilderLabel(data?.resource ?? item);
  const poolName = data?.resource.pool || item.pool;
  const poolDetails = data && poolName && <PoolDetails pool={data.pool} name={poolName} />;

  return <Modal open onOpenChange={open => { if (!open) onClose(); }} size="wide"
    title={<span className="block wrap-anywhere">{t(poolFirst ? "imageBuilders.poolConfiguration" : "imageBuilders.details")}</span>}
    description={label}
    footer={<Button variant="secondary" onClick={() => void remote.reload()}>
      <RefreshCw aria-hidden="true" />{t(remote.error || data?.pods_available === false || data?.pool?.status === "unavailable" ? "common.retry" : "common.refresh")}
    </Button>}>
    <ErrorBox message={remote.error} />
    {!data ? !remote.error && <Loading>
      <div className={resourceSpecClass}>
        <dl className={resourceFactsClass}>
          {Array.from({ length: 12 }, (_, field) => <div className="space-y-2" key={field}>
            <dt><SkeletonBlock className="w-20" /></dt><dd><SkeletonBlock className="w-3/5" /></dd>
          </div>)}
        </dl>
      </div>
      <div className="mt-6"><SkeletonBlock className="h-4 w-16" /><SkeletonBlock className="mt-3 h-20 w-full" /></div>
    </Loading> : <div className="space-y-6">
      {poolFirst && poolDetails}
      <section aria-label={t("imageBuilders.resourceSpec")} className={resourceSpecClass}>
        <dl className={resourceFactsClass}>
          <Fact label={t("imageBuilders.phase")}><Phase value={data.resource.phase} /></Fact>
          <Fact label={t("imageBuilders.pool")}>{data.resource.pool}</Fact>
          <Fact label={t("imageBuilders.platforms")}>{data.resource.platforms.join(" · ") || "—"}</Fact>
          {!data.resource.publish_only && <Fact label={t("imageBuilders.buildMode")}>{t(`imageBuilders.buildModes.${data.resource.build_mode ?? "distributed"}`)}</Fact>}
          <Fact label={t("imageBuilders.generation")}>{data.resource.generation}</Fact>
          <Fact label={t("imageBuilders.observedGeneration")}>{data.resource.observed_generation}</Fact>
          <Fact label={t("imageBuilders.timeoutSeconds")}>{data.resource.timeout_seconds}</Fact>
          <Fact label={t("imageBuilders.publishOnly")}>{String(data.resource.publish_only)}</Fact>
          <Fact label={t("imageBuilders.allowEmulation")}>{String(data.resource.allow_emulation)}</Fact>
          <Fact label={t("imageBuilders.cancelRequested")}><Status small value={data.resource.cancel_requested ? "canceling" : "not_requested"} /></Fact>
          <Fact label={t("common.createdAt")}><Timestamp value={data.resource.created_at} /></Fact>
          {data.resource.deletion_timestamp && <Fact label={t("imageBuilders.deletionTime")}><Timestamp value={data.resource.deletion_timestamp} /></Fact>}
          <Fact label={t("imageBuilders.resourceName")}>{data.resource.name}</Fact>
          <Fact label="UID">{data.resource.uid}</Fact>
        </dl>
      </section>
      <section className={resourceSpecClass} aria-label={t("imageBuilders.savedLogs")}>
        {data.log_execution
          ? <ImageLogs key={data.log_execution.id} execution={data.log_execution} />
          : <><h3 className="font-medium">{t("images.logs")}</h3><p className="mt-2 text-sm text-muted-foreground">{t("images.noExecution")}</p></>}
      </section>
      <PodDiagnostics archive={data.pod_diagnostics} platforms={data.resource.platforms} />
      {!poolFirst && poolDetails}
      <section>
        <h3 className="font-medium">{t("imageBuilders.pods")}</h3>
        {!data.pods_available ? <p className="mt-3 text-sm text-muted-foreground" role="status">{t("imageBuilders.podsUnavailable")}</p> : (
          data.pods.length ? <div className="mt-3 grid gap-3">
            {data.pods.map(pod => <PodDetails key={pod.uid} pod={pod} platforms={data.resource.platforms} />)}
          </div> : <p className="mt-3 text-sm text-muted-foreground">{t("imageBuilders.noPods")}</p>
        )}
      </section>
    </div>}
  </Modal>;
}

export function ImageBuildersWorkspace() {
  const { t, number } = useUI();
  const [selected, setSelected] = useState<{ item: ImageBuilder; poolFirst: boolean }>();
  const [query, setQuery] = useState("");
  const [pageNumber, setPageNumber] = useState(1);
  const [editingPools, setEditingPools] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const remote = useRemote<ImageBuilderPage>("/image-builders");
  const pools = useRemote<ImageBuilderPools>("/image-builder-pools", false);
  const page = remote.data;
  const needle = query.trim().toLowerCase();
  const items = page?.items.filter(item =>
    [item.project_name, item.build_number == null ? null : `#${item.build_number}`, item.target, item.name]
      .some(value => value?.toLowerCase().includes(needle)),
  );
  const pageCount = Math.max(1, Math.ceil((items?.length ?? 0) / PAGE_SIZE));
  const currentPage = Math.min(pageNumber, pageCount);
  if (items && pageNumber !== currentPage) setPageNumber(currentPage);
  const start = (currentPage - 1) * PAGE_SIZE;

  function changeQuery(value: string) {
    setQuery(value);
    setPageNumber(1);
  }

  function goToPage(value: number) {
    setPageNumber(value);
    list.current?.scrollIntoView({ block: "start" });
    list.current?.focus({ preventScroll: true });
  }

  return <section>
    <PageTitle
      eyebrow={t("workspace.workspace")}
      title={t("imageBuilders.title")}
      description={t("imageBuilders.description")}
    >
      {pools.data?.can_edit && <Button variant="secondary" aria-haspopup="dialog" onClick={() => setEditingPools(true)}>
        <Pencil aria-hidden="true" />{t("imageBuilders.editPools")}
      </Button>}
      <Button variant="secondary" onClick={() => { void remote.reload(); void pools.reload(); }}>
        <RefreshCw aria-hidden="true" />{t(remote.error ? "common.retry" : "common.refresh")}
      </Button>
    </PageTitle>
    {(Boolean(page?.items.length) || Boolean(query)) && <ListToolbar query={query} onQueryChange={changeQuery}
      placeholder={t("imageBuilders.searchPlaceholder")} count={items?.length} />}
    <ErrorBox message={remote.error} />
    <ErrorBox message={pools.error} />
    {!page ? !remote.error && <ImageBuildersSkeleton /> : (
      <div className="panel">
        {items?.length ? <ul ref={list} tabIndex={-1} className="divide-y divide-border" aria-label={t("imageBuilders.title")}>
          {items.slice(start, start + PAGE_SIZE).map(item => <BuilderRow key={item.uid} item={item}
            onOpen={() => setSelected({ item, poolFirst: false })}
            onOpenPool={() => setSelected({ item, poolFirst: true })} />)}
        </ul> : <Empty
          title={t(!page.enabled ? "imageBuilders.disabled" : needle ? "workspace.noResults" : "imageBuilders.empty")}
          detail={t(!page.enabled ? "imageBuilders.disabledDetail" : needle ? "imageBuilders.searchEmpty" : "imageBuilders.emptyDetail")}
          action={needle && <Button variant="secondary" onClick={() => changeQuery("")}>{t("workspace.clearSearch")}</Button>}
        />}
      </div>
    )}
    {pageCount > 1 && <nav className="project-pagination" aria-label={t("imageBuilders.pagination")}>
      <Button variant="secondary" disabled={currentPage === 1} onClick={() => goToPage(currentPage - 1)}>{t("common.previous")}</Button>
      <span aria-live="polite">{t("imageBuilders.page", { page: number(currentPage), total: number(pageCount) })}</span>
      <Button variant="secondary" disabled={currentPage === pageCount} onClick={() => goToPage(currentPage + 1)}>{t("common.next")}</Button>
    </nav>}
    {selected && <BuilderDetails key={selected.item.uid} {...selected} onClose={() => setSelected(undefined)} />}
    {editingPools && pools.data?.can_edit && <ImageBuilderPoolEditor pools={pools.data.items}
      onSaved={updated => pools.setData(current => current && {
        ...current, items: current.items.map(pool => pool.name === updated.name ? updated : pool),
      })} onClose={() => { setEditingPools(false); void pools.reload({ progress: "background" }); }} />}
  </section>;
}
