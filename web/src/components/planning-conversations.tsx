/**
 * [INPUT]: 依赖构建快照、主体规划身份、受权会话、增量消息、分代预览、当前进度、进度跳转前的阅读位置和本轮回答的摘要与引用入口。
 * [OUTPUT]: 正文与进度行共用待回执批次。按展开状态与焦点保留操作组入口。展开回读时在顶栏返回问题。查找与回顾时入口留在正文下方。普通对话保留键盘入口。回读选项时复用回答框的选项与说明摘要。无选项时显示手写内容或引文。读屏保留问题与草稿摘要。展开补充框时按原位置跟读或回读。连接问题与回答框。向候选答案传递展开状态和末尾定位。查找与顶栏计数共用文件详情。按构建保留文件组的阅读位置。顶栏、消息和查找结果共用引用校验。超限时保留草稿与旧引文。待回答时前置分页。返回入口优先摘录未读回复。仅有工具更新时显示操作名和读取的文件名。排除代码块和工具结果。
 * [POS]: 审计记录只读。切换前保存对话位置。用回答摘要标记可收起的草稿。展开对话查找或手动回读长草稿时合并问题与草稿入口。保留原输入框，恢复布局后再聚焦。普通和展开视图共用返回问题或末尾的定位逻辑。选段浮层与顶栏复用同一组操作。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ArrowDown, ArrowUp, Bot, ChevronRight, CircleHelp, FileText, Info, Maximize2, Minimize2, Quote, Search, UserRound, Wrench, X } from "lucide-react";
import { useAgentReading, type ChatOrigin } from "@/lib/agent-reading";
import { useRemote } from "@/lib/api";
import { isBuildTerminal } from "@/lib/build-state";
import { auditObject, auditSubject, type AuditEntry } from "@/lib/planning-audit";
import { auditIssue, usePlanningAuditHistory, type AuditAction } from "@/lib/planning-audit-history";
import { useUI } from "@/components/providers";
import { CopyButton, ErrorBox, Loading, SkeletonBlock } from "@/components/common";
import { AuditInline, AuditInspector, AuditOutcome, auditTitle } from "@/components/planning-audit-content";
import { AgentMatchNavigation, AgentMessageSearch } from "@/components/agent-message-search";
import type { AgentQuote, AgentReceipt } from "@/components/agent-reply";
import { AgentTranscript, conversationTurns, useAgentInspection, type AgentMessage } from "@/components/agent-transcript";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import type { Build, PlanningConversation, PlanningHistory } from "@/lib/types";

const noSessions: PlanningConversation[] = [];

// 只摘录最新自然段。代码围栏内的内容留在正文，流式追加不改变按钮尺寸。
function latestParagraph(text: string) {
  const prose = text.split("```").findLast((part, i) => i % 2 === 0 && !!part.trim());
  return prose?.trim().split(/\n[ \t]*\n/).at(-1)?.trim()
    .replace(/\*\*([^*\n]+)\*\*|`([^`\n]+)`/g, "$1$2").replace(/\s+/g, " ").replace(/^(.{96}).+$/u, "$1…");
}

interface ConversationProps {
  build: Build;
  run?: PlanningHistory["runs"][number];
  active: boolean;
  resume?: ChatOrigin;
  conversation: boolean;
  onConversationChange: (show: boolean) => void;
  reply?: {
    questionId: string;
    suggestions: (expanded: boolean, followReply: (force?: boolean) => void) => ReactNode;
    response: ReactNode;
    summary?: { text: string; selection?: ReactNode; quoted: boolean; hasAnswer: boolean };
  };
  receipt?: AgentReceipt;
  onQuote?: (quote: AgentQuote) => boolean;
  progress: (responding: boolean, waiting?: ReactNode) => ReactNode;
}

export function PlanningConversations(props: ConversationProps) {
  return <AuditConversations key={props.build.id} {...props} />;
}

function AuditConversations({ build, run, active, resume, conversation, onConversationChange, reply, receipt, onQuote, progress }: ConversationProps) {
  const { t } = useUI();
  const buildId = build.id;
  const terminal = isBuildTerminal(build.status);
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
  const generating = !build.cancel_requested && ["planning", "replanning"].includes(build.status)
    && run && ["queued", "leased"].includes(run.state);
  const history = usePlanningAuditHistory(buildId, list, active, conversation, generating ? run : undefined);
  const conversationButton = useRef<HTMLButtonElement>(null);
  const switchingToRecords = useRef(false);
  const last = history.entries.findLast(entry => entry.kind !== "runtime" && entry.kind !== "system");
  const [held, setHeld] = useState(new Set<string>());
  function holdGroup(id: string, hold: boolean) {
    setHeld(current => {
      if (current.has(id) === hold) return current;
      const next = new Set(current);
      if (hold) next.add(id);
      else next.delete(id);
      return next;
    });
  }
  const turns = conversationTurns(history.entries, build, held, receipt, reply?.questionId);
  const latest = turns.findLast(turn => turn.role === "agent");
  const { toolbar, stream, end, toggle, expanded, position, foldDraft, unreadReply, jump, followReply, leaveForRecords, changeLayout, hit, setHit, locate, clearSelection } = useAgentReading(active && conversation, {
    saved: JSON.stringify([last?.id, last?.kind, last?.outcome, receipt?.key, build.clarification?.run_id,
      build.clarification?.question, build.planning_context?.clarifications?.length]),
    message: latest?.id,
    preview: history.preview && history.preview.key + "/" + history.preview.revision,
    status: JSON.stringify([build.status, build.publish_status]),
  }, resume);
  const { dialog, inspect, waiting, batch, lastFiles, fileSearch } = useAgentInspection(history.entries, turns, history.pendingAction);
  const messages = turns.filter(turn => turn.role !== "tools");
  const selected = hit && messages.find(message => message.id === hit.id);
  const popup = selected && hit?.popup;
  const quote = onQuote && ((message: AgentMessage, passage?: string) => {
    if (!onQuote({ author: t(message.author), text: passage ?? message.text })) return false;
    clearSelection("editor");
    return true;
  });
  const search = { messages, locate, fileSearch, quote };
  useLayoutEffect(() => {
    if (hit && !selected) setHit(undefined);
  }, [hit, selected, setHit]);
  const loading = active && !sessions.data && !sessions.error;
  const awaitingAnswer = conversation && !!reply;
  // 查找和手动回读共用摘要。发送中、超限和送达未确认时保留原回答框。
  const readingResult = selected && (hit?.recap || hit?.query !== undefined);
  const readingDraft = expanded && (foldDraft || readingResult) ? reply?.summary : undefined;
  const feed = <AuditFeed key="records" history={history} loading={loading} conversation={conversation} />;
  const toggleLabel = t(expanded ? "ai.collapseChat" : "ai.expandChat");
  const activity = !reply && position === "unread" && !unreadReply && last?.kind === "tool" ? last : undefined;
  const jumpLabel = t(reply ? "ai.currentQuestion" : activity ? "ai.actionUpdate" :
    position === "unread" ? "ai.newMessages" : "ai.backToBottom");
  const returnToChat = () => jump(reply ? "question" : "end");
  // 工具只摘录动作名与读取的文件名。后续工具结果不覆盖尚未阅读的回复。
  const path = activity?.name === "read_file" && auditObject(activity.arguments)?.path;
  const summary = activity ? [auditTitle(activity, t), typeof path === "string" && path.split(/[/\\]/).at(-1)].filter(Boolean).join(" · ")
    : !reply && unreadReply ? latestParagraph(unreadReply === "preview" ? history.preview?.text ?? ""
      : latest?.role === "agent" ? latest.text : "") : undefined;
  // 查找和回顾占用顶栏，问题入口留在正文下方。长草稿已有独立的恢复入口。
  const questionInBar = awaitingAnswer && !readingResult;
  const shortcut = expanded && position !== "end" && !readingDraft && <div className="agent-return">
    <Button type="button" size="sm" data-activity={activity ? "" : undefined} variant={position === "unread" && !summary ? "default" : "secondary"}
      aria-label={jumpLabel} aria-description={reply ? build.clarification?.question : summary}
      title={reply ? build.clarification?.question : undefined} onClick={returnToChat}>
      <ArrowDown aria-hidden="true" /><span>{jumpLabel}</span>
      {summary && <bdi className="agent-latest record-line">{summary}</bdi>}
      {reply && build.clarification && <span className="record-line"><AuditInline text={build.clarification.question} /></span>}
    </Button>
  </div>;
  useLayoutEffect(() => {
    if (conversation || !switchingToRecords.current) return;
    switchingToRecords.current = false;
    const bar = toolbar.current;
    const panel = bar?.parentElement;
    if (!bar || !panel) return;
    const top = parseFloat(getComputedStyle(bar).top);
    const tabs = panel.closest(".build-detail-tabs-wrap");
    if (panel.getBoundingClientRect().top < top) {
      panel.scrollIntoView({ block: "start", behavior: "instant" });
    } else if (tabs && tabs.getBoundingClientRect().top < top) {
      tabs.scrollIntoView({ block: "start", behavior: "instant" });
    }
  }, [conversation, toolbar]);
  useEffect(() => {
    if (!active || !conversation || resume || document.activeElement?.matches('[role="tab"]')) return;
    conversationButton.current?.focus({ preventScroll: true });
  }, [active, conversation, resume]);

  return <section className="planning-audit-shell" aria-label={t(conversation ? "ai.conversation" : "audit.tab")}>
    <div className="planning-audit" data-expanded={expanded}>
      <div ref={toolbar} className="agent-reading-bar" data-chat={conversation} data-selected={!!selected}
        data-passage={selected && hit?.passage ? "" : undefined} data-floating={popup ? "" : undefined}>
        {conversation && quote && !selected && <div className="agent-swipe" aria-hidden="true">
          <Quote size={16} /><span>{t("ai.swipeQuote")}</span><span>{t("ai.releaseQuote")}</span>
        </div>}
        {questionInBar && shortcut}
        {selected && <div className="agent-selection" data-notification-clearance={popup ? undefined : ""}
          role="group" aria-label={t(hit?.passage ? "ai.selectedPassage" : selected.author)}
          style={popup && { left: popup.left, top: popup.top, transform: popup.above ? "translate(-50%, -100%)" : "translateX(-50%)" }}
          onMouseDown={event => { if (popup) event.preventDefault(); }}>
          {expanded && !popup && <h1 className="sr-only">{t("ai.conversation")}</h1>}
          {!popup && <span className="record-line">{t(hit?.passage ? "ai.selectedPassage" : selected.author)}</span>}
          <AgentMatchNavigation {...search} hit={hit} />
          <CopyButton value={hit?.passage ?? selected.text} label={t("common.copy")} />
          {quote && <Button size="sm" variant="ghost" className="agent-quote-action" type="button"
            aria-label={t("ai.quote")} title={t("ai.quote")} onClick={() => quote(selected, hit?.passage)}>
            <Quote aria-hidden="true" /><span>{t("ai.quote")}</span>
          </Button>}
          <Button type="button" size="icon" variant="ghost" aria-label={t("ai.clearSelection")}
            title={t("ai.clearSelection")} onClick={() => clearSelection()}><X aria-hidden="true" /></Button>
        </div>}
        {expanded ? <div className="agent-chat-title">
          <Bot size={20} aria-hidden="true" />
          <h1>{t("ai.conversation")}</h1>
          <span className="record-line">{build.project_name}</span>
          <span>#{build.number}</span>
        </div> : <div className="agent-switch" role="group" aria-label={t("ai.readingMode")}>
          <Button ref={conversationButton} variant="ghost" size="sm" aria-pressed={conversation} onClick={() => onConversationChange(true)}>{t("ai.chat")}</Button>
          <Button variant="ghost" size="sm" aria-pressed={!conversation} onClick={() => {
            if (!conversation) return;
            leaveForRecords();
            switchingToRecords.current = true;
            onConversationChange(false);
          }}>{t("ai.records")}</Button>
        </div>}
        {conversation && <div className="agent-reading-actions">
          {!expanded && (reply || position !== "end") && <Button size="sm" variant={activity ? "secondary" : position === "unread" ? "default" : "ghost"}
            data-at-end={position === "end" || undefined}
            onMouseDown={event => {
              // WebKit 按下时先移走焦点。保留快捷入口直到点击完成。
              if (event.button === 0 && position === "end") event.preventDefault();
            }}
            aria-label={jumpLabel} aria-description={reply ? build.clarification?.question : summary}
            title={summary ? jumpLabel + " · " + summary : jumpLabel}
            className={reply ? "agent-question-jump" : position === "unread" ? "agent-unread" : undefined} onClick={returnToChat}>
            <ArrowDown aria-hidden="true" /><span>{jumpLabel}</span>
            {reply && <span className="agent-question-short">{t("audit.fields.question")}</span>}
          </Button>}
          {(!!messages.length || !!fileSearch.reads.length) && <AgentMessageSearch {...search} />}
          <Button ref={toggle} variant="ghost" size="sm" onClick={changeLayout}
            aria-label={toggleLabel} title={toggleLabel} aria-expanded={expanded}>
            {expanded ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
            <span>{toggleLabel}</span>
          </Button>
        </div>}
      </div>
      <div ref={stream} className="agent-stream" role={expanded ? "region" : undefined}
        aria-label={expanded ? t("ai.chatHistory") : undefined} tabIndex={expanded ? 0 : undefined}>
        <ErrorBox message={sessions.error} />
        {sessions.error && <Button variant="secondary" size="sm" onClick={() => void sessions.reload()}>{t("common.retry")}</Button>}
        {!conversation && sessions.data && !list.length && <div className="audit-empty">
          <CircleHelp size={28} aria-hidden="true" />
          <p>{t("ai.noConversations")}</p>
          <span>{t("audit.emptyDetail")}</span>
        </div>}
        {!conversation && !!list.length && history.loaded && !history.messageCount && <p className="audit-empty">{t("audit.noRecords")}</p>}
        {awaitingAnswer && feed}
        <AgentTranscript hidden={!conversation} entries={history.entries} turns={turns} preview={history.preview}
          pendingAction={history.pendingAction} holdGroup={holdGroup} batch={batch} inspect={inspect} lastFiles={lastFiles} hit={hit} select={setHit} quote={quote} />
        {awaitingAnswer ? <div className="agent-reply" onClick={event => {
          if (readingDraft && (event.target as Element).closest(".agent-choices button, .agent-remove-choice, .agent-recover")) {
            clearSelection("editor");
          }
        }}>{reply.suggestions(expanded, followReply)}</div> : feed}
        {conversation && sessions.data && history.loaded && !history.messageCount && terminal && <p className="agent-note">{t("audit.noRecords")}</p>}
      </div>
      {readingDraft ? <Button type="button" variant="ghost" className="agent-return-draft" title={t("ai.resumeSupplement")}
        aria-label={jumpLabel} aria-description={[build.clarification?.question, readingDraft.quoted && t("ai.quote"),
          readingDraft.hasAnswer && t("status.draft"), readingDraft.text].filter(Boolean).join(" · ")}
        onClick={() => clearSelection("editor")}>
        <span>
          <span className="record-line"><AuditInline text={build.clarification?.question ?? jumpLabel} /></span>
          <span>{readingDraft.quoted && readingDraft.hasAnswer && <Quote aria-hidden="true" />}{t(readingDraft.hasAnswer ? "status.draft" : "ai.quote")}
            {readingDraft.selection || <bdi className="record-line">{readingDraft.text}</bdi>}
          </span>
        </span>
        <ArrowDown aria-hidden="true" />
      </Button> : !questionInBar && shortcut}
      {conversation && <div ref={end} tabIndex={-1} hidden={!!readingDraft} className="agent-current"
        data-foldable={reply?.summary ? "" : undefined} onFocus={event => {
          setHit(undefined);
          // 快速收放可能没有尺寸通知。恢复输入焦点时，仅在原先跟读时补齐末尾。
          if (expanded && event.target.matches(".agent-live textarea")) followReply();
        }}>
        {reply ? <section className="agent-reply" aria-label={t("buildDetail.clarification")}>{reply.response}</section> : progress(!!history.preview?.text, waiting)}
      </div>}
      {conversation && dialog}
    </div>
  </section>;
}

function EntryIcon({ entry }: { entry: AuditEntry }) {
  if (entry.kind === "assistant") return <Bot size={16} />;
  if (entry.kind === "user") return <UserRound size={16} />;
  return entry.kind === "tool" || entry.kind === "proposal" ? <Wrench size={14} /> : entry.kind === "system" || entry.kind === "runtime" ? <Info size={14} /> : <FileText size={14} />;
}

function AuditFeed({ history, loading, conversation }: { history: ReturnType<typeof usePlanningAuditHistory>; loading: boolean; conversation: boolean }) {
  const { t } = useUI();
  const [choice, setChoice] = useState<string>();
  const [tab, setTab] = useState("result");
  const [hintsOpen, setHintsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const feed = useRef<HTMLDivElement>(null);
  const inspector = useRef<HTMLDivElement>(null);
  const { entries, loaded, busy, error, retry, loadMore } = history;
  const normal = entries.filter(entry => entry.kind !== "runtime" && entry.kind !== "system");
  const hints = entries.filter(entry => entry.kind === "runtime" || entry.kind === "system");
  const attention = (entry: AuditAction) => entry.kind === "partial" || !!auditIssue(entry);
  const needle = query.trim().toLocaleLowerCase();
  const matches = (entry: AuditAction) => (!needle || `${auditTitle(entry, t)} ${auditSubject(entry)} ${entry.name || ""} ${entry.callId || ""}`.toLocaleLowerCase().includes(needle)) && (filter === "all" || filter === "attention" && attention(entry) || filter === "tools" && (entry.kind === "tool" || entry.kind === "proposal") || filter === "messages" && ["context", "assistant", "user", "unknown", "partial"].includes(entry.kind));
  const visible = normal.filter(matches);
  const visibleHints = hints.filter(matches);
  const reveal = (target: RefObject<HTMLDivElement | null>) => {
    target.current?.scrollIntoView({ block: "start", behavior: "instant" });
    target.current?.focus({ preventScroll: true });
  };
  const selected = entries.find(entry => entry.id === choice) || normal.find(entry => entry.outcome === "failed" || entry.outcome === "rejected") || normal[0] || entries[0];
  useEffect(() => { if (!choice && selected) setChoice(selected.id); }, [choice, selected]);
  const choose = (entry: AuditEntry) => { setChoice(entry.id); setTab("result"); };
  const row = (entry: AuditAction) => {
    const title = auditTitle(entry, t);
    const subject = auditSubject(entry) || entry.name;
    const message = (entry.kind === "assistant" || entry.kind === "user") && !!subject && subject !== title;
    return <li key={entry.id}><button className="audit-action" type="button" aria-pressed={selected?.id === entry.id} onClick={() => choose(entry)}>
      <span className="audit-action-icon" aria-hidden="true" title={title}><EntryIcon entry={entry} /></span>
      <span className="audit-action-copy">
        <strong className={message ? "sr-only" : "record-line"}>{title}</strong>
        {subject && subject !== title && <span className={message ? "audit-message" : "record-line"} title={subject}>{subject}</span>}
      </span>
      <AuditOutcome entry={entry} /><ChevronRight size={12} aria-hidden="true" />
    </button></li>;
  };
  return <>
    <ErrorBox message={error} />
    {retry && <Button variant="secondary" size="sm" disabled={busy} onClick={() => void retry()}>{t("common.retry")}</Button>}
    {!entries.length && (loading || (!loaded && (!error || busy))) && (conversation ? <Loading>
      <div className="agent-loading"><SkeletonBlock className="h-4 w-28" /><SkeletonBlock className="h-4 w-3/5" /></div>
    </Loading> : <Loading>
      <div className="audit-reading">
        <div className="audit-toolbar">
          <SkeletonBlock className="h-10 flex-1" /><SkeletonBlock className="h-10 w-32" />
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
      </div>
    </Loading>)}
    {!!entries.length && <div className="audit-reading" hidden={conversation}>
      <div className="audit-toolbar">
        <label className="audit-search">
          <Search size={17} aria-hidden="true" />
          <input type="search" value={query} onChange={event => setQuery(event.target.value)}
            aria-label={t("audit.search")} placeholder={t("audit.search")} />
        </label>
        <Select aria-label={t("audit.filter")} value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="all">{t("audit.filters.all")}</option>
          <option value="tools">{t("audit.filters.tools")}</option>
          <option value="messages">{t("audit.filters.messages")}</option>
          <option value="attention">{t("audit.filters.attention")}</option>
        </Select>
      </div>
      <div className="audit-workspace">
        <div className="audit-feed" ref={feed} tabIndex={-1} aria-label={t("audit.actions")}>
          <div className="audit-feed-heading">
            <h2 className="audit-feed-title">{t("audit.actions")}</h2>
            <span>{t("audit.visibleCount", { count: visible.length })}</span>
          </div>
          <ol className="audit-action-list">{visible.map(row)}</ol>
          {!visible.length && <p className="audit-filter-empty" role="status">{t("audit.noFilteredActions")}</p>}
          {!!hints.length && <details className="audit-hints" open={hintsOpen} onToggle={event => setHintsOpen(event.currentTarget.open)}>
            <summary>{t("audit.platformHints", { count: visibleHints.length })}</summary>
            <ol className="audit-action-list">{visibleHints.map(row)}</ol>
          </details>}
          {!conversation && loadMore && <Button variant="secondary" size="sm" disabled={busy} onClick={() => void loadMore()}>{t("ai.moreMessages")}</Button>}
        </div>
        <div className="audit-mobile-jump">
          <Button variant="secondary" size="sm" onClick={() => reveal(inspector)}><ArrowDown />{t("audit.viewSelected")}</Button>
        </div>
        <div className="audit-inspector-anchor" ref={inspector} tabIndex={-1} aria-label={t("audit.detail")}>
          <div className="audit-mobile-jump">
            <Button variant="ghost" size="sm" onClick={() => reveal(feed)}><ArrowUp />{t("audit.backToActions")}</Button>
          </div>
          {selected && <AuditInspector key={selected.id} entry={selected} tab={tab} setTab={setTab} />}
        </div>
      </div>
    </div>}
    {(conversation || !entries.length) && loadMore && <Button variant="secondary" size="sm" disabled={busy} onClick={() => void loadMore()}>{t("ai.moreMessages")}</Button>}
  </>;
}
