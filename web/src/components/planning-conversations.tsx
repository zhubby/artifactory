/**
 * [INPUT]: 依赖标签激活状态、受权会话、增量消息与身份关联投影。
 * [OUTPUT]: 按时间展示连续构建对话。筛选已加载动作并保留证据阅读位置。
 * [POS]: 构建详情唯一的只读审计标签；不介入自主规划。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useEffect, useRef, useState, type RefObject } from "react";
import { ArrowDown, ArrowUp, ChevronRight, CircleHelp, FileText, Info, Layers3, Search, Wrench } from "lucide-react";
import { useRemote } from "@/lib/api";
import { auditSubject, type AuditEntry } from "@/lib/planning-audit";
import { usePlanningAuditHistory, type AuditAction } from "@/lib/planning-audit-history";
import { useUI } from "@/components/providers";
import { ErrorBox, Loading, SkeletonBlock } from "@/components/common";
import { AuditInspector, AuditOutcome, auditTitle } from "@/components/planning-audit-content";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import type { PlanningConversation } from "@/lib/types";

const noSessions: PlanningConversation[] = [];

export function PlanningConversations({ buildId, terminal, active }: { buildId: string; terminal: boolean; active: boolean }) {
  return <AuditConversations key={buildId} buildId={buildId} terminal={terminal} active={active} />;
}

function AuditConversations({ buildId, terminal, active }: { buildId: string; terminal: boolean; active: boolean }) {
  const { t } = useUI();
  const [activated, setActivated] = useState(active);
  const sessions = useRemote<{ conversations: PlanningConversation[] }>(
    active || activated ? `/builds/${buildId}/planning/conversations` : null,
    active && !terminal ? 3000 : false,
  );
  const previous = useRef({ active, terminal });
  const finalRead = useRef(false);
  useEffect(() => {
    if (active) setActivated(true);
  }, [active]);
  useEffect(() => {
    if (activated && terminal && !previous.current.terminal) finalRead.current = true;
    if (active && activated && (finalRead.current || !previous.current.active)) {
      finalRead.current = false;
      void sessions.reload({ progress: "background" });
    }
    previous.current = { active, terminal };
  }, [terminal, active, activated, sessions.reload]);
  const list = sessions.data?.conversations ?? noSessions;
  const history = usePlanningAuditHistory(buildId, list, active);

  return <section className="planning-audit-shell" aria-label={t("audit.tab")}>
    <div className="planning-audit">
      <ErrorBox message={sessions.error} />
      {sessions.error && <Button variant="secondary" size="sm" onClick={() => void sessions.reload()}>{t("common.retry")}</Button>}
      {sessions.data && !list.length && <div className="audit-empty">
        <CircleHelp size={28} aria-hidden="true" />
        <p>{t("ai.noConversations")}</p>
        <span>{t("audit.emptyDetail")}</span>
      </div>}
      {!!list.length && history.loaded && !history.messageCount && <p className="audit-empty">{t("audit.noRecords")}</p>}
      <AuditFeed history={history} loading={active && !sessions.data && !sessions.error} />
    </div>
  </section>;
}

function EntryIcon({ entry }: { entry: AuditEntry }) {
  return entry.kind === "tool" || entry.kind === "proposal" ? <Wrench size={14} /> : entry.kind === "system" || entry.kind === "runtime" ? <Info size={14} /> : <FileText size={14} />;
}

function AuditFeed({ history, loading }: { history: ReturnType<typeof usePlanningAuditHistory>; loading: boolean }) {
  const { t } = useUI();
  const [choice, setChoice] = useState<string>();
  const [tab, setTab] = useState("result");
  const [hintsOpen, setHintsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const feed = useRef<HTMLDivElement>(null);
  const inspector = useRef<HTMLDivElement>(null);
  const { entries, messageCount, loaded, busy, error, retry, loadMore } = history;
  const normal = entries.filter(entry => entry.kind !== "runtime" && entry.kind !== "system");
  const hints = entries.filter(entry => entry.kind === "runtime" || entry.kind === "system");
  const attention = (entry: AuditAction) => entry.outcome === "failed" || entry.outcome === "rejected" || entry.kind === "partial" || ((entry.kind === "tool" || entry.kind === "proposal") && !entry.outcome && entry.session.status !== "running");
  const needle = query.trim().toLocaleLowerCase();
  const matches = (entry: AuditAction) => (!needle || `${auditTitle(entry, t)} ${auditSubject(entry)} ${entry.name || ""} ${entry.callId || ""}`.toLocaleLowerCase().includes(needle)) && (filter === "all" || filter === "attention" && attention(entry) || filter === "tools" && (entry.kind === "tool" || entry.kind === "proposal") || filter === "messages" && ["context", "assistant", "user", "unknown", "partial"].includes(entry.kind));
  const visible = normal.filter(matches);
  const visibleHints = hints.filter(matches);
  const attentionCount = normal.filter(attention).length;
  const toolsCount = normal.filter(entry => entry.kind === "tool" || entry.kind === "proposal").length;
  const reveal = (target: RefObject<HTMLDivElement | null>) => {
    target.current?.scrollIntoView({ block: "start", behavior: "instant" });
    target.current?.focus({ preventScroll: true });
  };
  const selected = entries.find(entry => entry.id === choice) || normal.find(entry => entry.outcome === "failed" || entry.outcome === "rejected") || normal[0] || entries[0];
  useEffect(() => { if (!choice && selected) setChoice(selected.id); }, [choice, selected]);
  const choose = (entry: AuditEntry) => { setChoice(entry.id); setTab("result"); };
  const row = (entry: AuditAction) => {
    const title = auditTitle(entry, t);
    const subject = auditSubject(entry) || entry.name || t(`audit.kinds.${entry.kind}`);
    return <li key={entry.id}><button className="audit-action" type="button" aria-pressed={selected?.id === entry.id} onClick={() => choose(entry)}>
      <span className="audit-action-icon" aria-hidden="true"><EntryIcon entry={entry} /></span>
      <span className="audit-action-copy"><strong className="record-line" title={title}>{title}</strong><span className="record-line" title={subject}>{subject}</span></span>
      <AuditOutcome entry={entry} terminal={entry.session.status !== "running"} /><ChevronRight size={12} aria-hidden="true" />
    </button></li>;
  };
  return <>
    <ErrorBox message={error} />
    {retry && <Button variant="secondary" size="sm" disabled={busy} onClick={() => void retry()}>{t("common.retry")}</Button>}
    {!entries.length && (loading || (!loaded && (!error || busy))) && <Loading>
      <div className="audit-summary">
        {[0, 1, 2].map(metric => <div key={metric}><SkeletonBlock className="w-20" /></div>)}
      </div>
      <div className="audit-toolbar">
        <SkeletonBlock className="h-10 w-full" /><SkeletonBlock className="h-10 w-32" />
      </div>
      <div className="audit-workspace">
        <div className="audit-feed space-y-4 p-4">
          {[0, 1, 2].map(row => <div className="flex items-center gap-3" key={row}>
            <SkeletonBlock className="size-8" />
            <div className="min-w-0 flex-1"><SkeletonBlock className="w-3/5" /><SkeletonBlock className="mt-2 w-4/5" /></div>
          </div>)}
        </div>
        <div className="audit-inspector-anchor space-y-4 p-4">
          <SkeletonBlock className="h-5 w-28" /><SkeletonBlock className="w-4/5" /><SkeletonBlock className="w-3/5" />
        </div>
      </div>
    </Loading>}
    {!!entries.length && <>
      <div className="audit-summary" aria-label={t("audit.loadedSummary")}><div><Layers3 size={17} aria-hidden="true" /><span>{t("audit.recordCount", { count: messageCount })}</span></div><div><Wrench size={17} aria-hidden="true" /><span>{t("audit.loadedTools", { count: toolsCount })}</span></div><div data-attention={attentionCount > 0 || undefined}><CircleHelp size={17} aria-hidden="true" /><span>{t("audit.loadedAttention", { count: attentionCount })}</span></div></div>
      <div className="audit-toolbar"><label className="audit-search"><Search size={17} aria-hidden="true" /><input type="search" value={query} onChange={event => setQuery(event.target.value)} aria-label={t("audit.search")} placeholder={t("audit.search")} /></label><Select aria-label={t("audit.filter")} value={filter} onChange={event => setFilter(event.target.value)}><option value="all">{t("audit.filters.all")}</option><option value="tools">{t("audit.filters.tools")}</option><option value="messages">{t("audit.filters.messages")}</option><option value="attention">{t("audit.filters.attention")}</option></Select></div>
      <p className="audit-filter-scope">{t("audit.loadedScope")}</p>
      <div className="audit-mobile-jump"><Button variant="secondary" size="sm" onClick={() => reveal(inspector)}><ArrowDown />{t("audit.viewSelected")}</Button></div>
      <div className="audit-workspace">
      <div className="audit-feed" ref={feed} tabIndex={-1} aria-label={t("audit.actions")}><div className="audit-feed-heading"><h2 className="audit-feed-title">{t("audit.actions")}</h2><span>{t("audit.visibleCount", { count: visible.length })}</span></div><ol className="audit-action-list">{visible.map(row)}</ol>
        {!visible.length && <p className="audit-filter-empty" role="status">{t("audit.noFilteredActions")}</p>}
        {!!hints.length && <details className="audit-hints" open={hintsOpen} onToggle={event => setHintsOpen(event.currentTarget.open)}><summary>{t("audit.platformHints", { count: visibleHints.length })}</summary><ol className="audit-action-list">{visibleHints.map(row)}</ol></details>}
        {loadMore && <Button variant="secondary" size="sm" disabled={busy} onClick={() => void loadMore()}>{t("ai.moreMessages")}</Button>}
      </div>
      <div className="audit-inspector-anchor" ref={inspector} tabIndex={-1} aria-label={t("audit.detail")}><div className="audit-mobile-jump"><Button variant="ghost" size="sm" onClick={() => reveal(feed)}><ArrowUp />{t("audit.backToActions")}</Button></div>{selected && <AuditInspector key={selected.id} entry={selected} tab={tab} setTab={setTab} session={selected.session} />}</div>
    </div></>}
    {!entries.length && loadMore && <Button variant="secondary" size="sm" disabled={busy} onClick={() => void loadMore()}>{t("ai.moreMessages")}</Button>}
    {!!entries.length && <p className="audit-retention-note">{t("audit.retainedOnly")}</p>}
  </>;
}
