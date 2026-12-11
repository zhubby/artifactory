/**
 * [INPUT]: 依赖工作空间审计分页 API、双语词条、共享筛选栏与弹窗。
 * [OUTPUT]: 提供可读审计目录、组合筛选、分页和原始标识详情。
 * [POS]: 工作空间管理员的只读审计入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useState } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, Monitor, RefreshCw, UserRound, Workflow } from "lucide-react";
import { Empty, ErrorBox, TableSkeleton } from "@/components/common";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { DirectoryToolbar } from "@/components/ui/directory-toolbar";
import { Select } from "@/components/ui/select";
import { useRemote } from "@/lib/api";
import type { Audit, AuditPage } from "@/lib/types";
import { short } from "@/lib/utils";

const initialFilters = { q: "", action: "", actor: "", resource_type: "", days: "0" };
const systemActors = new Set(["publisher", "terminal-runtime", "enrollment", "anonymous", "emissary", "system"]);

export function AuditWorkspace() {
  const { t, locale, number } = useUI();
  const [filters, setFilters] = useState(initialFilters);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [size, setSize] = useState(20);
  const [selected, setSelected] = useState<Audit>();
  const [facets, setFacets] = useState<Pick<AuditPage, "actions" | "actors" | "resource_types">>();
  useEffect(() => {
    if (search.trim() === filters.q) return;
    const timer = window.setTimeout(() => {
      setFilters(previous => ({ ...previous, q: search.trim() }));
      setPage(0);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search, filters.q]);
  const params = new URLSearchParams({ limit: String(size), offset: String(page * size) });
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
  const remote = useRemote<AuditPage>(`/audit?${params}`, false);
  const data = remote.data;
  useEffect(() => {
    if (data) setFacets({ actions: data.actions, actors: data.actors, resource_types: data.resource_types });
  }, [data]);
  const options = data ?? facets;
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / size));
  useEffect(() => {
    if (data && page >= pages) setPage(pages - 1);
  }, [data, page, pages]);

  function label(group: string, value: string) {
    const key = `workspaceAudit.${group}.${value.replaceAll(".", "_").replaceAll("-", "_")}`;
    return t.has(key) ? t(key) : value.replaceAll("_", " ").replaceAll(".", " ");
  }
  function actorName(id: string, name?: string | null) {
    if (systemActors.has(id)) return label("systems", id);
    if (name) return name;
    return /^[0-9a-f-]{36}$/i.test(id) ? t("workspaceAudit.unknownActor", { id: short(id) }) : id;
  }
  function resourceName(entry: Audit) {
    if (entry.resource_name) return entry.resource_name;
    return /^[0-9a-f-]{36}$/i.test(entry.resource_id)
      ? t("workspaceAudit.unresolvedResource", { type: label("resources", entry.resource_type || "unknown"), id: short(entry.resource_id) })
      : entry.resource_id;
  }
  function changeFilter(key: keyof typeof initialFilters, value: string) {
    setFilters(previous => ({ ...previous, [key]: value }));
    setPage(0);
  }
  const fullDate = new Intl.DateTimeFormat(locale, {
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
  function reset() {
    setFilters(initialFilters);
    setSearch("");
    setPage(0);
  }
  const headers = ["action", "actor", "resource", "time"] as const;
  return <section className="workspace-audit">
    <div className="audit-filter-bar">
      <DirectoryToolbar query={search} onQueryChange={value => { if (new TextEncoder().encode(value).length <= 256) setSearch(value); }} searchLabel={t("workspaceAudit.search")}>
        <Select aria-label={t("common.action")} value={filters.action} onChange={event => changeFilter("action", event.target.value)}>
          <option value="">{t("workspaceAudit.allActions")}</option>
          {(options?.actions ?? []).map(action => <option key={action} value={action}>{label("actions", action)}</option>)}
        </Select>
        <Select aria-label={t("common.actor")} value={filters.actor} onChange={event => changeFilter("actor", event.target.value)}>
          <option value="">{t("workspaceAudit.allActors")}</option>
          {(options?.actors ?? []).map(actor => <option key={actor.id} value={actor.id}>{actorName(actor.id, actor.name)}</option>)}
        </Select>
        <Select aria-label={t("common.resource")} value={filters.resource_type} onChange={event => changeFilter("resource_type", event.target.value)}>
          <option value="">{t("workspaceAudit.allResources")}</option>
          {(options?.resource_types ?? []).map(type => <option key={type} value={type}>{label("resources", type)}</option>)}
        </Select>
        <Select aria-label={t("workspaceAudit.period")} value={filters.days} onChange={event => changeFilter("days", event.target.value)}>
          <option value="0">{t("workspaceAudit.allTime")}</option>
          {[1, 7, 30, 90].map(days => <option key={days} value={String(days)}>{t("workspaceAudit.lastDays", { days })}</option>)}
        </Select>
        <Button variant="ghost" onClick={reset}>{t("projectDirectory.clear")}</Button>
      </DirectoryToolbar>
    </div>
    <ErrorBox message={remote.error} />
    <div className="panel audit-records">
      <div className="audit-list-summary">
        <span role="status">{data ? t("common.recordCount", { count: number(data.total) }) : remote.error ? "—" : t("common.loading")}</span>
        <Button variant="ghost" size="sm" onClick={() => void remote.reload()}><RefreshCw size={15} />{t("common.refresh")}</Button>
      </div>
      <div className="record-table audit-record-table">
        <table aria-label={t("security.audit")}>
          <thead><tr>{headers.map(value => <th key={value} scope="col">{t(`common.${value}`)}</th>)}</tr></thead>
          {data ? <tbody>{data.items.map(entry => {
            const actor = actorName(entry.actor, entry.actor_name);
            const resource = resourceName(entry);
            const ActorIcon = entry.actor_type === "node" ? Monitor : entry.actor_type === "system" || systemActors.has(entry.actor) ? Workflow : UserRound;
            return <tr key={entry.id}>
              <td data-label={t("common.action")}><button type="button" className="audit-operation" title={label("actions", entry.action)} onClick={() => setSelected(entry)} aria-haspopup="dialog"><span className="record-line">{label("actions", entry.action)}</span><ArrowUpRight size={14} aria-hidden="true" /></button></td>
              <td data-label={t("common.actor")}><div className="audit-actor"><span className="audit-actor-icon"><ActorIcon size={15} aria-hidden="true" /></span><span className="record-line" title={actor}>{actor}</span></div></td>
              <td data-label={t("common.resource")}><span className="record-line font-medium" title={resource}>{resource}</span><span className="audit-resource-type record-line">{label("resources", entry.resource_type || "unknown")}</span></td>
              <td data-label={t("common.time")}><time dateTime={entry.created_at} title={fullDate.format(new Date(entry.created_at))}>{fullDate.format(new Date(entry.created_at))}</time></td>
            </tr>;
          })}</tbody> : !remote.error && <TableSkeleton columns={["text", "text", "stacked", "text"]} />}
        </table>
      </div>
      {data?.items.length === 0 && <Empty title={t("workspaceAudit.empty")} detail={t("workspaceAudit.emptyHint")} action={<Button variant="secondary" onClick={reset}>{t("projectDirectory.clear")}</Button>} />}
      {remote.error && !data && <div className="p-4"><Button variant="secondary" onClick={() => void remote.reload()}>{t("common.retry")}</Button></div>}
      <div className="audit-pagination" role="group" aria-label={t("workspaceAudit.pagination")}>
        <div className="audit-page-size"><span>{t("workspaceAudit.pageSize")}</span><Select aria-label={t("workspaceAudit.pageSize")} value={String(size)} onChange={event => { setSize(Number(event.target.value)); setPage(0); }}>
          {[20, 50, 100].map(value => <option key={value} value={String(value)}>{value}</option>)}
        </Select></div>
        <div className="audit-page-controls">
          <span>{data ? t("workspaceAudit.pageRange", { first: data.total === 0 ? 0 : Math.min(page * size + 1, data.total), last: Math.min((page + 1) * size, data.total), total: data.total }) : "—"}</span>
          <Button variant="outline" size="icon" aria-label={t("common.previous")} disabled={!data || page === 0} onClick={() => setPage(value => value - 1)}><ChevronLeft aria-hidden="true" /></Button>
          <Button variant="outline" size="icon" aria-label={t("common.next")} disabled={!data || page + 1 >= pages} onClick={() => setPage(value => value + 1)}><ChevronRight aria-hidden="true" /></Button>
        </div>
      </div>
    </div>
    <Modal open={!!selected} onOpenChange={open => { if (!open) setSelected(undefined); }} title={t("workspaceAudit.details")} description={selected ? label("actions", selected.action) : ""}>
      {selected && <dl className="settings-readout audit-detail">
        <div><dt>{t("common.action")}</dt><dd>{label("actions", selected.action)}<code>{selected.action}</code></dd></div>
        <div><dt>{t("common.actor")}</dt><dd>{actorName(selected.actor, selected.actor_name)}<code>{selected.actor}</code></dd></div>
        <div><dt>{t("common.resource")}</dt><dd>{resourceName(selected)}<code>{selected.resource_id}</code></dd></div>
        <div><dt>{t("common.time")}</dt><dd>{fullDate.format(new Date(selected.created_at))}</dd></div>
      </dl>}
    </Modal>
  </section>;
}
