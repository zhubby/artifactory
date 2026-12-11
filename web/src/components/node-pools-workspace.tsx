/**
 * [INPUT]: 依赖授权节点池快照、共享目录工具栏、表单和弹窗。
 * [OUTPUT]: 提供节点池搜索、固定行高的双视图与管理操作。
 * [POS]: 节点池目录显示未吊销设备数。删除入口使用设备记录总数。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useState } from "react";
import { Activity, ArrowUpRight, Layers3, Monitor, Pencil, Plus, Trash2 } from "lucide-react";
import { Empty, ErrorBox, Field, Loading, PageTitle, SkeletonBlock } from "@/components/common";
import { SubmitForm } from "@/components/forms";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { DirectoryToolbar, type DirectoryView } from "@/components/ui/directory-toolbar";
import { mutation, useRemote } from "@/lib/api";
import { LocalizedError } from "@/lib/errors";
import { Link } from "@/lib/workspace";
import type { Pool, User } from "@/lib/types";

type PoolAction = { kind: "create" } | { kind: "rename" | "delete"; pool: Pool };

export function NodePoolsSkeleton({ view = "list", canManage = false }: {
  view?: DirectoryView;
  canManage?: boolean;
}) {
  return <Loading>
    <div className={`node-pool-grid${view === "list" ? " is-list" : ""}`}>
      {[0, 1, 2].map(row => <article key={row} className="panel node-pool-card min-w-0">
        <div className="flex min-w-0 items-center gap-3">
          <SkeletonBlock className="node-pool-icon" />
          <div className="min-w-0 flex-1">
            <SkeletonBlock className="h-3.5 w-3/5" />
            <SkeletonBlock className="mt-2 w-4/5" />
          </div>
        </div>
        <dl className="node-pool-metrics">
          {[0, 1].map(metric => <div key={metric}>
            <dt><SkeletonBlock className="w-14" /></dt>
            <dd><SkeletonBlock className="h-5 w-6" /></dd>
          </div>)}
        </dl>
        <div className="node-pool-actions items-center">
          <SkeletonBlock className="h-10 w-24" />
          {canManage && <><SkeletonBlock className="h-10 w-16 max-sm:w-11" /><SkeletonBlock className="h-10 w-16 max-sm:w-11" /></>}
        </div>
      </article>)}
    </div>
  </Loading>;
}

export function NodePoolsWorkspace({ user, readOnly }: { user: User; readOnly: boolean }) {
  const { t, number } = useUI();
  const pools = useRemote<Pool[]>("/pools");
  const [query, setQuery] = useState("");
  const [view, setView] = useState<DirectoryView>("list");
  const [action, setAction] = useState<PoolAction>();
  const canManage = user.role === "admin" && !readOnly;
  const needle = query.trim().toLowerCase();
  const visible = pools.data?.filter(pool =>
    pool.name.toLowerCase().includes(needle) || pool.id.toLowerCase().includes(needle),
  );
  return <section className="node-pools-directory">
    <PageTitle eyebrow={t("workspace.workspaceWorkbench")} title={t("nodePools.title")} description={t("nodePools.description")}>
      {canManage && <Button onClick={() => setAction({ kind: "create" })}><Plus />{t("nodePools.create")}</Button>}
    </PageTitle>
    <DirectoryToolbar query={query} onQueryChange={setQuery} searchLabel={t("nodePools.search")}
      view={view} onViewChange={setView} />
    <p className="directory-count" role="status">{visible && t("redesign.results", { count: number(visible.length) })}</p>
    <ErrorBox message={pools.error} />
    {pools.error && <Button variant="secondary" onClick={() => void pools.reload()}>{t("common.retry")}</Button>}
    {!pools.data ? !pools.error && <NodePoolsSkeleton view={view} canManage={canManage} /> : !visible?.length ? (
      <section className="panel">
        <Empty title={t("nodePools.empty")} detail={t(needle ? "nodePools.noMatches" : "nodePools.emptyHint")} />
        {needle && <div className="directory-empty-action">
          <Button variant="secondary" onClick={() => setQuery("")}>{t("nodePools.clearSearch")}</Button>
        </div>}
      </section>
    ) : <div className={`node-pool-grid${view === "list" ? " is-list" : ""}`}>
      {visible.map(pool => {
        const deviceCount = pool.visible_node_count ?? pool.node_count;
        return <article key={pool.id} aria-label={pool.name} className="panel node-pool-card min-w-0">
          <div className="flex min-w-0 items-center gap-3">
            <span className="node-pool-icon"><Layers3 size={23} aria-hidden="true" /></span>
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-sm font-medium" title={pool.name}>{pool.name}</h2>
              <p className="mt-1 truncate font-mono text-code text-muted-foreground" title={pool.id}>{pool.id}</p>
            </div>
            {pool.is_default && <span className="shrink-0 rounded border border-border px-2 py-1 text-xs text-muted-foreground">{t("nodePools.default")}</span>}
          </div>
          <dl className="node-pool-metrics">
            <div><dt><Monitor size={15} aria-hidden="true" /><span className="truncate">{t("deviceDirectory.deviceCount")}</span></dt><dd title={deviceCount == null ? t("nodePools.countUnavailable") : number(deviceCount)}>{deviceCount == null ? t("nodes.unknown") : number(deviceCount)}</dd></div>
            <div data-known={pool.online_count != null}><dt><Activity size={15} aria-hidden="true" /><span className="truncate">{t("deviceDirectory.onlineCount")}</span></dt><dd title={pool.online_count == null ? t("nodePools.countUnavailable") : number(pool.online_count)}>{pool.online_count == null ? t("nodes.unknown") : number(pool.online_count)}</dd></div>
          </dl>
          <div className="node-pool-actions">
            <Button asChild variant="secondary" size="sm"><Link href={`/nodes?pool=${encodeURIComponent(pool.id)}`}>{t("nodePools.viewDevices")}<ArrowUpRight aria-hidden="true" /></Link></Button>
            {canManage && <>
              <Button variant="ghost" size="sm" onClick={() => setAction({ kind: "rename", pool })}><Pencil aria-hidden="true" />{t("nodePools.rename")}</Button>
              <Button variant="ghost" size="sm" disabled={pool.is_default || (pool.node_count ?? 0) > 0}
                title={pool.is_default ? t("nodePools.defaultProtected") : (pool.node_count ?? 0) > 0 ? t("nodePools.moveDevicesFirst") : undefined}
                onClick={() => setAction({ kind: "delete", pool })}><Trash2 aria-hidden="true" />{t("nodePools.delete")}</Button>
            </>}
          </div>
        </article>;
      })}
    </div>}
    {canManage && action && <PoolDialog key={action.kind === "create" ? "create" : `${action.kind}/${action.pool.id}`}
      action={action} close={() => setAction(undefined)} reload={pools.reload} />}
  </section>;
}

function PoolDialog({ action, close, reload }: { action: PoolAction; close: () => void; reload: () => Promise<void> }) {
  const { t } = useUI();
  const [busy, setBusy] = useState(false);
  const deleting = action.kind === "delete";
  return <Modal open onOpenChange={open => { if (!open) close(); }} dismissible={!busy}
    title={t(deleting ? "nodePools.deleteTitle" : action.kind === "create" ? "nodePools.create" : "nodePools.rename")}
    description={deleting ? t("nodePools.deleteHint", { name: action.pool.name }) : t("nodePools.nameHint")}>
    <SubmitForm label={t(deleting ? "nodePools.deleteTitle" : action.kind === "create" ? "nodePools.create" : "common.save")}
      onCancel={busy ? undefined : close} successMessage={t(deleting ? "nodePools.deleted" : action.kind === "create" ? "nodePools.created" : "nodePools.renamed")}
      onSubmit={async (form, markSaved) => {
        const name = String(form.get("name") || "").trim();
        if (!deleting && (!name || new TextEncoder().encode(name).length > 100 || /[\u0000-\u001f\u007f-\u009f]/.test(name)))
          throw new LocalizedError("nodePools.invalidName");
        setBusy(true);
        try {
          await mutation(action.kind === "create" ? "/pools" : `/pools/${action.pool.id}`, deleting ? {} : { name },
            deleting ? "DELETE" : action.kind === "create" ? "POST" : "PATCH");
          markSaved();
          close();
          await reload();
        } finally { setBusy(false); }
      }}>
      {!deleting && <Field label={t("nodePools.name")}><Input name="name" required maxLength={100} disabled={busy}
        defaultValue={action.kind === "rename" ? action.pool.name : ""} /></Field>}
    </SubmitForm>
  </Modal>;
}
