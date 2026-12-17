/**
 * [INPUT]: 依赖问答、回执、分页审计、消息定位、历史区位置、右滑手势、共享状态图标、弹窗导航与带代次的预览。
 * [OUTPUT]: 同批工具用等待计数展开操作列表。普通操作中，两种操作都成功后并列显示名称和重复次数。文件异常入口与计数同行。混合操作中的同名文件保留区别目录。同轮末段追问与说明分开。问题只显示一次。已回答的问题与同轮回答共用气泡。两条消息独立定位、复制与引用。合并同代重复提案与说明间的成功读取。运行中的多项源码操作成功且后续说明已保存时合组。会话结束且读完记录后纳入单项。展开或聚焦的组保留入口。按文件身份续读。列表详情按调用顺序切换。成功读取的详情标题保留文件名和目录。文件入口和查找只切换文件。计划回执置于摘要前。查找与折叠组共用文件详情和续读位置。同代相似短消息只折叠中段。区分失败、拒绝和缺失。
 * [POS]: 对话读取构建快照和审计历史。鼠标进入回复内容时定位复制与引用。行尾空白保留点选。键盘聚焦时保留入口。单项成功操作在名称前显示勾号。路径优先保留末级目录与扩展名。长操作组读完后优先展示异常。同名文件独立标出目录。操作记录保留原始顺序。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Bot, Check, ChevronLeft, ChevronRight, CircleAlert, FileText, Quote, UserRound, Wrench } from "lucide-react";
import { CopyButton, Status } from "@/components/common";
import { Button } from "@/components/ui/button";
import { AuditDocument, AuditInspector, AuditOutcome, auditTitle } from "@/components/planning-audit-content";
import type { AgentReceipt } from "@/components/agent-reply";
import { useMessageSwipe, type MessageHit } from "@/lib/agent-reading";
import { Modal } from "@/components/ui/dialog";
import { useUI } from "@/components/providers";
import { auditObject, auditSubject } from "@/lib/planning-audit";
import { auditIssue, sessionKey, type AuditAction } from "@/lib/planning-audit-history";
import type { Build } from "@/lib/types";

type Message = {
  id: string; role: "agent" | "user" | "goal" | "supplement"; text: string;
  plan?: AuditAction; session?: string; questionId?: string; answeredQuestion?: { id: string; text: string };
};
type Actions = { id: string; role: "tools"; session: string; entries: AuditAction[]; sourceReview?: boolean };
type Turn = Message | Actions;
const authors = { agent: "ai.agent", user: "ai.userMessage", goal: "ai.goal", supplement: "ai.supplement" } as const;
export type AgentMessage = Message & { author: typeof authors[Message["role"]] };

function fileRead(entry: AuditAction) {
  const path = auditObject(entry.arguments)?.path;
  return entry.kind === "tool" && entry.name === "read_file" && !!entry.callId && typeof path === "string" && !!path.trim();
}

function completedRead(entry: AuditAction) {
  return entry.outcome === "completed" && fileRead(entry);
}

const sourceTools = new Set(["git_metadata", "list_tree", "search_source", "read_file"]);

// 预览不在 turns 中。后续说明写入前，保留当前批次和等待行。单项工具仍可直达。
function readGroup({ entries, session }: Actions, following?: Turn) {
  if (entries.every(completedRead)) return "files";
  const narrated = entries.length > 1 && following?.role === "agent" && following.session === session
    && !following.plan && !following.questionId;
  if (verifiedTools(entries) && entries.every(entry =>
    (entry.historyEnd === "settled" || (entry.historyEnd === "running" && narrated)) &&
    entry.outcome === "completed" && entry.name && sourceTools.has(entry.name) && auditObject(entry.arguments))) return "source";
}

// 保留首次读取的位置和中间的每条说明。审计列表仍按原时间排列。
function groupSourceReads(turns: Turn[], held: ReadonlySet<string>) {
  const rows: Turn[] = [];
  let group: Actions | undefined;
  let kind: ReturnType<typeof readGroup>;
  for (const [index, turn] of turns.entries()) {
    if (turn.role === "tools") {
      const next = readGroup(turn, turns[index + 1]);
      if (next && kind && group?.session === turn.session && !held.has(turn.id)) {
        group.entries.push(...turn.entries);
        if (kind === "source" || next === "source") group.sourceReview = true;
        continue;
      }
      // 单批混合源码操作也提供文件直达。同一工具重复调用时保留工具名。
      if (next === "source" && turn.entries.some(entry => entry.name !== turn.entries[0].name)) {
        turn.sourceReview = true;
      }
      group = next ? turn : undefined;
      kind = next;
    } else if (turn.role !== "agent" || turn.questionId || turn.plan || turn.session !== group?.session) {
      group = undefined;
    }
    rows.push(turn);
  }
  return rows;
}

// 只分离独立成行的原题。正文里的举例、引文和未闭合代码保留原样。
function beforeQuestion(text: string, question: string) {
  const body = text.trimEnd();
  if (!question || !body.endsWith(question)) return;
  const lead = body.slice(0, -question.length);
  if (!lead.trim()) return "";
  if (!/\n[ \t]*$/.test(lead)) return;
  let inCode = false;
  for (const [line] of lead.matchAll(/^[ \t]*```[^\n]*/gm)) {
    if (!inCode || line.trim() === "```") inCode = !inCode;
  }
  if (!inCode) return lead.trimEnd();
}

export function conversationTurns(entries: AuditAction[], build: Build, held: ReadonlySet<string>, receipt?: AgentReceipt, currentId?: string) {
  const turns: Turn[] = [];
  let goal = "";
  let answered = 0;
  let recorded = false;
  let asked: { message: Message; run: string; question: string } | undefined;
  function appendQuestion(text: string, index: number, run?: string, questionId?: string) {
    const last = turns.at(-1);
    const tail = entries.at(-1);
    const question = text.trim();
    // 历史只存问答，须有同代提案。当前快照还可核对同轮已读完的待回答会话。
    const accepted = asked && last === asked.message && (!run || asked.run === run) && asked.question === question;
    const settled = run && tail?.session.run_id === run && tail.session.status === "needs_input"
      && tail.historyEnd === "settled" && tail.kind === "assistant" && last?.id === tail.id;
    if ((accepted || settled) && last?.role === "agent" && !last.plan) {
      const lead = beforeQuestion(last.text, question);
      if (lead === "") {
        last.questionId = questionId;
        return last;
      }
      if (lead) last.text = lead;
    }
    const message: Message = { id: "question/" + index, role: "agent", text, questionId };
    turns.push(message);
    return message;
  }
  function appendAnswers(history: unknown) {
    if (!Array.isArray(history)) return;
    for (let i = answered; i < history.length; i++) {
      const pair = auditObject(history[i]);
      const question = auditObject(pair?.question)?.question ?? pair?.question;
      if (receipt && i >= receipt.round && pair?.answer === receipt.message &&
        (receipt.nextRun ? pair.run_id === receipt.nextRun : question === receipt.question)) recorded = true;
      const prompt = typeof question === "string" ? appendQuestion(question, i) : undefined;
      if (typeof pair?.answer === "string") turns.push({
        id: "answer/" + i, role: pair.kind === "supplement" ? "supplement" : "user", text: pair.answer,
        answeredQuestion: pair.kind === "supplement" ? undefined : prompt,
      });
    }
    answered = Math.max(answered, history.length);
  }
  for (const entry of entries) {
    if (entry.kind === "runtime" || entry.kind === "system") continue;
    const last = turns.at(-1);
    const session = sessionKey(entry.session);
    const preceding = last?.role === "agent" && last.session === session && !last.plan ? last : undefined;
    if (entry.name === "request_input" && entry.outcome === "accepted") {
      const text = auditObject(entry.arguments)?.question;
      asked = preceding && typeof text === "string"
        ? { message: preceding, run: entry.session.run_id, question: text.trim() } : undefined;
      continue;
    }
    if (entry.kind === "context") {
      const context = auditObject(entry.result);
      if (typeof context?.goal === "string" && context.goal !== goal) {
        goal = context.goal;
        turns.push({ id: entry.id, role: "goal", text: goal });
      }
      appendAnswers(auditObject(context?.project_context)?.clarifications);
      continue;
    }
    if ((entry.kind === "user" || entry.kind === "assistant") && entry.text.trim()) {
      turns.push(entry.kind === "user" ? { id: entry.id, role: "user", text: entry.text }
        : { id: entry.id, role: "agent", text: entry.text, session });
      continue;
    }
    const summary = entry.name === "submit_plan" && entry.outcome === "accepted" && auditObject(auditObject(entry.arguments)?.plan)?.summary;
    if (typeof summary === "string" && summary.trim()) {
      if (preceding && preceding.text.trim() === summary.trim()) preceding.plan = entry;
      else turns.push({ id: entry.id + "/summary", role: "agent", text: summary, plan: entry });
      continue;
    }
    if (last?.role === "tools" && last.session === session) last.entries.push(entry);
    else turns.push({ id: entry.id, role: "tools", session, entries: [entry] });
  }
  // 构建先保存回答，下一轮模型上下文稍后才会出现在审计记录中。
  if (!goal && build.goal) turns.unshift({ id: "goal", role: "goal", text: build.goal });
  appendAnswers(build.planning_context?.clarifications);
  // 只补上服务端已确认的正文。沿用历史位置的键，接替时保留选段与定位。
  if (receipt && !recorded) {
    const answeredQuestion = receipt.question ? appendQuestion(receipt.question, answered, build.clarification?.run_id) : undefined;
    turns.push({ id: "answer/" + answered, role: receipt.question ? "user" : "supplement",
      text: receipt.message, answeredQuestion });
  }
  if (currentId && build.clarification?.question) {
    appendQuestion(build.clarification.question, answered, build.clarification.run_id, currentId);
  }
  return groupSourceReads(turns, held).map(turn => turn.role === "tools" ? turn : { ...turn, author: authors[turn.role] });
}

function fileDirectory(path: string) {
  return path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
}

// 同名文件只省略共同父目录。标题、读屏名称和详情始终使用完整路径。
function directoryLabels(entries: AuditAction[]) {
  const shared = new Map<string, string>();
  const ambiguous = new Set<string>();
  const paths = entries.map(entry => {
    const path = auditSubject(entry);
    const parent = fileDirectory(path);
    const name = path.slice(parent.length);
    const prefix = shared.get(name);
    if (prefix === undefined) shared.set(name, parent);
    else if (prefix !== parent) {
      ambiguous.add(name);
      let i = 0;
      while (i < prefix.length && prefix[i] === parent[i]) i++;
      shared.set(name, fileDirectory(prefix.slice(0, i)));
    }
    return { parent, name };
  });
  return paths.map(({ parent, name }, i) => {
    const prefix = shared.get(name) ?? "";
    const label = prefix && parent !== prefix ? "…" + parent.slice(prefix.length - 1) : parent;
    // 同名文件不依赖上一个可见行。折叠入口和异常行都能单独识别。
    if (ambiguous.has(name)) return { row: label || "./", distinct: parent.slice(prefix.length) || parent || "./" };
    const repeated = i > 0 && parent === paths[i - 1].parent && !auditIssue(entries[i]);
    return { row: repeated ? "" : label, distinct: "" };
  });
}

function OperationRows({ entries, issues, render }: {
  entries: AuditAction[]; issues: AuditAction[]; render: (entry: AuditAction, index: number) => ReactNode;
}) {
  const { t } = useUI();
  const [all, setAll] = useState(false);
  // 分页未读完、等待回执和未分类的动作必须逐行保留。
  const filterable = issues.length > 0 && entries.length - issues.length >= 4 &&
    entries.every(entry => entry.historyEnd === "settled" &&
      (entry.outcome === "completed" || entry.outcome === "accepted" || auditIssue(entry)));
  return <>
    {filterable && <Button className="agent-action-filter" type="button" size="sm" variant="ghost"
      aria-expanded={all} onClick={() => setAll(!all)}>
      <ChevronRight aria-hidden="true" />
      {all ? t("ai.issuesOnly") : t("ai.showAllActions", { count: entries.length })}
    </Button>}
    <ul>{entries.map((entry, i) => !filterable || all || auditIssue(entry)
      ? <li key={entry.id}>{render(entry, i)}</li> : null)}</ul>
  </>;
}

// 单项操作在窄屏保留最后一级父目录。路径文本和分隔符沿用原记录。
function PathLabel({ path }: { path: string }) {
  const parent = fileDirectory(path);
  const prefix = fileDirectory(parent.slice(0, -1));
  return <span className="record-line" dir="rtl" aria-hidden="true"><span dir="ltr">
    {prefix.length > 1 ? <><span className="agent-path-prefix"><span>{prefix.slice(0, -1)}</span></span>{path.slice(prefix.length - 1)}</> : path}
  </span></span>;
}

function FileName({ filename }: { filename: string }) {
  const ext = filename.match(/\.[a-z0-9]{1,8}$/i)?.index;
  return <bdi aria-hidden="true" className="record-line">
    {ext ? <><span className="record-line">{filename.slice(0, ext)}</span>{filename.slice(ext)}</> : filename}
  </bdi>;
}

function InspectionTitle({ entry, members }: { entry: AuditAction; members: AuditAction[] }) {
  const { t } = useUI();
  const label = auditTitle(entry, t);
  const path = completedRead(entry) ? auditSubject(entry) : "";
  const parent = fileDirectory(path);
  const filename = path.slice(parent.length);
  if (!filename) return <span className="agent-inspection-title">
    <span className="sr-only">{t("audit.detail")} · </span>{label}
  </span>;
  // 同名文件沿用折叠行的区别目录。其余文件只标出上一级目录。
  const files = members.filter(completedRead);
  const folder = directoryLabels(files)[files.indexOf(entry)]?.distinct || parent.slice(fileDirectory(parent.slice(0, -1)).length);
  return <span className="agent-inspection-file" title={path}>
    <span className="sr-only">{t("audit.detail")} · {label} · {path}</span>
    <span className="agent-inspection-title"><FileName filename={filename} /></span>
    {folder && <bdi aria-hidden="true" className="record-line">{folder}</bdi>}
  </span>;
}

function ActionSubject({ entry, directory, standalone }: { entry: AuditAction; directory?: string; standalone?: boolean }) {
  const subject = auditSubject(entry);
  if (!subject) return null;
  if (entry.name === "list_tree" && auditObject(entry.arguments)?.path === subject) {
    return <code className="min-w-0" title={subject}><span className="sr-only">{subject}</span><PathLabel path={subject} /></code>;
  }
  const parent = fileDirectory(subject);
  const filename = entry.name === "read_file" && subject.slice(parent.length);
  if (!filename) return <code className="record-line" title={subject}>{subject}</code>;
  return <code className="agent-file" title={subject}>
    <span className="sr-only">{subject}</span>
    {standalone && parent && <PathLabel path={parent} />}
    <FileName filename={filename} />
    {directory && <bdi aria-hidden="true" className="record-line">{directory}</bdi>}
  </code>;
}

function useProgressButton() {
  const button = useRef<HTMLButtonElement | null>(null);
  const track = useCallback((node: HTMLButtonElement | null) => {
    // 仅在当前入口消失时接回焦点。轮询不打断草稿输入。
    const previous = button.current;
    if (!node && previous && document.activeElement === previous) {
      previous.closest<HTMLElement>(".agent-progress")?.focus({ preventScroll: true });
    }
    button.current = node;
  }, []);
  return { button, track };
}

// 等待行和源码查看只合并标识唯一、能逐项核对的工具。
function verifiedTools(batch: AuditAction[]) {
  return batch.every(entry => entry.kind === "tool" && entry.name && entry.callId &&
    !auditIssue(entry) && (entry.name !== "read_file" || fileRead(entry))) &&
    new Set(batch.map(entry => entry.callId)).size === batch.length;
}

function usePendingBatch(turns: ReturnType<typeof conversationTurns>, pending?: AuditAction) {
  const { t } = useUI();
  const id = useId();
  const ref = useRef<HTMLDetailsElement>(null);
  const { button, track } = useProgressButton();
  const [expanded, setExpanded] = useState(false);
  const turn = pending && turns.findLast(row => row.role === "tools" && row.entries.includes(pending));
  const entries = turn?.role === "tools" ? turn.entries : [];
  const batch = pending ? entries.filter(entry => entry.session === pending.session && entry.sequence === pending.sequence
    && (entry.kind === "tool" || entry.kind === "proposal")) : [];
  const inline = batch.length > 1 && batch.length === entries.length && verifiedTools(batch);
  useLayoutEffect(() => {
    setExpanded(!!ref.current?.open);
  }, [inline, turn?.id]);
  if (!turn || batch.length < 2) return;
  const results = { count: batch.filter(entry => entry.outcome).length, total: batch.length };
  const label = t("ai.batchResults", results);
  const details = inline ? { id, ref, onToggle: () => {
    const group = ref.current;
    if (!group) return;
    if (!group.open && group.contains(document.activeElement)) button.current?.focus();
    setExpanded(group.open);
  } } : undefined;
  const toggle = inline && <button type="button" ref={track} className="agent-batch-toggle" aria-controls={id}
    aria-expanded={expanded} aria-label={label} title={label} onClick={event => {
      const group = ref.current;
      if (!group) return;
      group.open = !group.open;
      if (group.open) group.querySelector("summary")?.focus();
      else event.currentTarget.focus();
    }}>
    {results.count}/{results.total}<ChevronRight size={14} aria-hidden="true" />
  </button>;
  return { turn, results, details, toggle };
}

export function useAgentInspection(entries: AuditAction[], turns: ReturnType<typeof conversationTurns>, pending?: AuditAction) {
  const { t } = useUI();
  const [inspection, setInspection] = useState<string>();
  const [entryPoint, setEntryPoint] = useState<"action" | "file" | "search">("action");
  const fromSearch = entryPoint === "search";
  // 查找只接收动作身份和路径。同一路径保留最后一次成功读取。
  const reads = useMemo(() => {
    const latest = new Map<string, string>();
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (!completedRead(entry)) continue;
      const path = auditSubject(entry);
      if (!latest.has(path)) latest.set(path, entry.id);
    }
    return Array.from(latest, ([path, id]) => ({ path, id }));
  }, [entries]);
  const [lastFiles, setLastFiles] = useState<string[]>([]);
  const origin = useRef<{ button: HTMLElement; row: HTMLElement; list: HTMLElement | null } | null>(null);
  const [tab, setTab] = useState("result");
  const selected = inspection && entries.find(entry => entry.id === inspection);
  const group = selected && turns.find(turn => turn.role === "tools" && turn.entries.includes(selected));
  const members = group && group.role === "tools" ? group.entries : [];
  const source = group && group.role === "tools" && group.sourceReview;
  // 文件名和查找入口只切换文件。展开源码列表后按全部操作的原序切换。
  const files = source ? entryPoint !== "action" : members.length > 1 && members.every(completedRead);
  const sequence = files && source ? members.filter(completedRead) : files || source ? members
    : selected && auditIssue(selected) ? members.filter(auditIssue) : [];
  const index = sequence.findIndex(entry => entry.id === inspection);
  const previousLabel = t(files ? "ai.previousFile" : "ai.previousIssue");
  const nextLabel = t(files ? "ai.nextFile" : "ai.nextIssue");
  const next = useRef<HTMLButtonElement>(null);
  function move(step: number, trigger?: HTMLButtonElement) {
    // 同组保留当前标签和导航焦点，每条记录从头读。
    trigger?.focus({ preventScroll: true });
    const body = next.current?.closest("[data-app-modal]")?.querySelector("[data-modal-scroll]");
    if (body) body.scrollTop = 0;
    setInspection(sequence[(index + step + sequence.length) % sequence.length].id);
  }
  const inspect = (id: string, button: HTMLElement, via: "action" | "file" = "action") => {
    const row = button.closest<HTMLElement>(".agent-transcript > li, .agent-progress");
    origin.current = row ? { button, row, list: row.parentElement } : null;
    button.focus({ preventScroll: true });
    setEntryPoint(button instanceof HTMLInputElement ? "search" : via);
    setTab("result");
    setInspection(id);
  };
  const { track } = useProgressButton();
  const batch = usePendingBatch(turns, pending);
  const waiting = pending && <>
    <button ref={track} type="button" className="agent-awaiting" aria-haspopup="dialog"
      onClick={event => inspect(pending.id, event.currentTarget)}>
      <span className="record-line">{auditTitle(pending, t)}</span>
      <ActionSubject entry={pending} />
      <span>{t("ai.awaitingAction")}</span>
      {!batch?.details && <ChevronRight size={14} aria-hidden="true" />}
    </button>
    {batch?.toggle}
  </>;
  const dialog = <Modal open={!!selected} onOpenChange={open => {
    if (open) return;
    // 记录阅读顺序。后续说明合并两组时，保留最近实际查看的文件。
    if (selected && completedRead(selected)) {
      setLastFiles(current => [...current.filter(id => id !== selected.id), selected.id]);
    }
    setInspection(undefined);
  }}
    onCloseAutoFocus={() => {
      // 查看单次操作时，后续消息可能把入口替换成折叠组。
      const trigger = origin.current;
      origin.current = null;
      if (!trigger || trigger.button.isConnected) return;
      if (trigger.row.matches(".agent-progress")) trigger.row.focus({ preventScroll: true });
      else if (trigger.row.isConnected) trigger.row.querySelector("summary")?.focus();
      else {
        // 后续回执可将整行并入更早的读取组。
        const moved = Array.from(trigger.list?.querySelectorAll<HTMLButtonElement>(".agent-action") ?? [])
          .find(item => item.dataset.action === trigger.button.dataset.action);
        (moved?.closest("details:not([open])")?.querySelector("summary") ?? moved)?.focus();
      }
    }}
    title={selected && <InspectionTitle entry={selected} members={members} />}
    description={t("ai.inspectAction")} size="wizard"
    initialFocus={sequence.length > 1 ? next : undefined}
    navigation={sequence.length > 1 && selected && <div className="agent-action-nav" onKeyDown={event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      move(event.key === "ArrowRight" ? 1 : -1);
    }}>
      <Button type="button" variant="ghost" size="icon" aria-label={previousLabel} title={previousLabel}
        aria-keyshortcuts="ArrowLeft" onClick={event => move(-1, event.currentTarget)}><ChevronLeft aria-hidden="true" /></Button>
      <span role="status" aria-atomic="true" data-single-digit={sequence.length < 10}>
        {index + 1} / {sequence.length}<span className="sr-only"> {auditSubject(selected) || auditTitle(selected, t)}</span>
      </span>
      <Button ref={next} type="button" variant="ghost" size="icon" aria-label={nextLabel} title={nextLabel}
        aria-keyshortcuts="ArrowRight" onClick={event => move(1, event.currentTarget)}><ChevronRight aria-hidden="true" /></Button>
    </div>}>
    {selected && <div className="agent-inspection">
      <AuditInspector inDialog key={selected.id} entry={selected} tab={tab} setTab={setTab} />
    </div>}
  </Modal>;
  // 详情挂在发起查找的弹窗内，关闭后由共享弹窗恢复输入焦点。
  const fileSearch = { reads, inspect, dialog: fromSearch && dialog };
  return { dialog: !fromSearch && dialog, inspect, waiting, batch, lastFiles, fileSearch };
}

type MessageControls = {
  inspect: (id: string, button: HTMLButtonElement, via?: "file") => void;
  hit?: MessageHit;
  select: (hit?: MessageHit) => void;
  quote?: (message: AgentMessage) => void;
};

type Updates = { role: "updates"; id: string; messages: AgentMessage[] };
type Exchange = { role: "exchange"; question: AgentMessage; answer: AgentMessage };

// 只折叠同代重复短句或单个递增序号。排除提问、代码、路径和多行说明。
function shortUpdate(row: AgentMessage | Actions | Exchange): row is AgentMessage {
  return row.role === "agent" && !!row.session && !row.plan && !row.questionId && row.text.length <= 120
    && !/[\r\n?？`*#<>/\\]/.test(row.text);
}

// 先按回执和历史给出的消息身份配对。同文追问和普通用户消息各自保留。
function groupExchanges(turns: (AgentMessage | Actions)[]) {
  const rows: (AgentMessage | Actions | Exchange)[] = [];
  for (const turn of turns) {
    const previous = rows.at(-1);
    if (turn.role === "user" && previous?.role === "agent" && turn.answeredQuestion?.id === previous.id) {
      rows[rows.length - 1] = { role: "exchange", question: previous, answer: turn };
    } else rows.push(turn);
  }
  return rows;
}

function groupUpdates(turns: (AgentMessage | Actions | Exchange)[]) {
  const rows: (AgentMessage | Actions | Exchange | Updates)[] = [];
  for (let i = 0; i < turns.length; i++) {
    const first = turns[i];
    rows.push(first);
    if (!shortUpdate(first)) continue;
    const second = turns[i + 1];
    const identical = second?.role === "agent" && second.text === first.text;
    const number = first.text.match(/^([^0-9]*[^0-9A-Za-z._-])([1-9]\d{0,8})([^0-9]*)$/);
    const run = [first];
    for (let j = i + 1; j < turns.length; j++) {
      const next = turns[j];
      if (!shortUpdate(next) || next.session !== first.session) break;
      const expected = identical ? first.text : number && number[1] + (Number(number[2]) + j - i) + number[3];
      if (next.text !== expected) break;
      run.push(next);
    }
    // 保留首尾。至少用一行入口替换三条消息。
    if (run.length < 5) continue;
    rows.push({ role: "updates", id: first.id, messages: run.slice(1, -1) }, run[run.length - 1]);
    i += run.length - 1;
  }
  return rows;
}

function SimilarMessages({ messages, ...controls }: MessageControls & { messages: AgentMessage[] }) {
  const { t } = useUI();
  const group = useRef<HTMLDetailsElement>(null);
  const selected = messages.some(row => row.id === controls.hit?.id);
  // 新消息到达后，原本在末尾的选中项也会移入组内。
  useLayoutEffect(() => {
    if (!selected || !group.current || group.current.open) return;
    group.current.open = true;
    group.current.querySelector("[data-selected=true]")?.scrollIntoView({ block: "center", behavior: "instant" });
  }, [selected]);
  return <li>
    <details ref={group} className="agent-updates" onToggle={event => {
      if (!event.currentTarget.open && selected) controls.select(undefined);
    }}>
      <summary><ChevronRight size={14} aria-hidden="true" />{t("ai.similarMessages", { count: messages.length })}</summary>
      <ol>{messages.map(turn => <MessageRow key={turn.id} turn={turn} previewing={false} {...controls} />)}</ol>
    </details>
  </li>;
}

function MessageRow({ turn, previewing, hit, select, inspect, quote }: MessageControls & {
  turn: AgentMessage; previewing: boolean;
}) {
  const { t } = useUI();
  const [quickY, setQuickY] = useState<number>();
  const plan = turn.plan;
  const selected = hit?.id === turn.id;
  const quick = !hit && !previewing;
  const swipe = useMessageSwipe(quick && !!quote, () => quote?.(turn));
  const className = previewing ? "agent-turn agent-preview" : turn.questionId ? "agent-turn agent-question" : "agent-turn";
  return <li className={className} data-role={turn.role} data-swipe={quick && !!quote}
    data-message={previewing ? undefined : turn.id} data-selected={previewing ? undefined : selected}
    data-swiping={quick && quote ? swipe.hint : undefined} {...swipe.handlers}
    onPointerOver={event => {
      if (!quick || event.pointerType !== "mouse" || quickY !== undefined) return;
      // 从行尾空白进入时，不能在鼠标下方弹出引用按钮。
      if (turn.role === "agent" && event.target === event.currentTarget) return;
      // 进入时只量一次。普通对话按页面定位，展开后改用历史区。
      const stream = event.currentTarget.closest('.planning-audit[data-expanded=true] > .agent-stream');
      setQuickY(Math.round(event.clientY - (stream?.getBoundingClientRect().top ?? 0)));
    }}
    onPointerLeave={event => {
      if (!event.currentTarget.querySelector(".agent-quick :focus-visible")) setQuickY(undefined);
    }}
    onClick={previewing ? undefined : event => {
      if (event.detail && swipe.dragged.current) return;
      if (!event.currentTarget.contains(event.target as Node) || (event.target as Element).closest("button, summary") || !window.getSelection()?.isCollapsed) return;
      select(selected ? undefined : { id: turn.id });
    }}>
    <div className="agent-author">
      {turn.role === "agent" ? <Bot size={17} aria-hidden="true" /> : <UserRound size={15} aria-hidden="true" />}
      <span>{t(turn.author)}</span>
    </div>
    {plan && <button className="agent-plan-receipt" type="button" aria-haspopup="dialog"
      onClick={event => inspect(plan.id, event.currentTarget)}>
      <Check size={16} aria-hidden="true" />{t("ai.planAccepted")}<ChevronRight size={14} aria-hidden="true" />
    </button>}
    <AuditDocument id={turn.questionId} text={turn.text} highlight={selected ? hit.query?.toLowerCase() : undefined}
      chat={previewing ? "preview" : turn.role === "user" || turn.role === "supplement" ? "reply" : true} />
    {quick && quickY !== undefined && <div className="agent-quick" style={{ "--quick-y": quickY + "px" } as CSSProperties}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget) && !event.currentTarget.parentElement?.matches(":hover")) {
          setQuickY(undefined);
        }
      }}><div>
      <CopyButton value={turn.text} label={t("ai.copyMessage")} />
      {quote && <Button size="icon" variant="ghost" type="button" title={t("ai.quoteMessage")}
        aria-label={t("ai.quoteMessage")} onClick={() => quote(turn)}><Quote aria-hidden="true" /></Button>}
    </div></div>}
  </li>;
}

export function AgentTranscript({ hidden, entries, turns, preview, pendingAction, batch, lastFiles, holdGroup, ...controls }: MessageControls & {
  hidden: boolean;
  lastFiles: string[];
  holdGroup: (id: string, hold: boolean) => void;
  batch: ReturnType<typeof usePendingBatch>;
  entries: AuditAction[]; turns: ReturnType<typeof conversationTurns>; preview?: { key: string; text: string }; pendingAction?: AuditAction;
}) {
  const { inspect } = controls;
  const { t } = useUI();
  if (!turns.length && !preview) return !hidden && entries.length ? <p className="audit-empty">{t("ai.noMessages")}</p> : null;
  const action = (entry: AuditAction, directory?: string, group?: "complete" | "live" | "single" | "source", files = false) => {
    const source = group === "source";
    const compact = group === "single" && entry.outcome === "completed";
    const Icon = compact ? Check : entry.name === "read_file" ? FileText : Wrench;
    return <button type="button" className="agent-action" data-action={entry.id} aria-haspopup="dialog"
      data-compact={compact || undefined} onClick={event => inspect(entry.id, event.currentTarget)}>
      {!files && !source && <Icon size={14} aria-hidden="true" />}
      <span className="agent-action-label">
        <span className={files ? "sr-only" : undefined}>{auditTitle(entry, t)}</span>
        <ActionSubject entry={entry} directory={directory} standalone={compact || source} />
      </span>
      {entry.outcome === "completed" ? <>
        {!compact && !source && !(files && group === "complete") && <Check className="agent-action-done" size={15} aria-hidden="true" />}
        <span className="sr-only">{t("audit.outcomes.completed")}</span>
      </> : !entry.outcome && entry.historyEnd === "running" && (group === "live" || files && fileRead(entry))
        ? <Status value="waiting" appearance="icon" label={t("audit.waitingResult")} />
        : <AuditOutcome entry={entry} />}
      <ChevronRight size={14} aria-hidden="true" />
    </button>;
  };
  // 预览占用本代上一条正式回复之后的位置。仅在渲染时追加，不参与查找、选段和引用。
  const live: AgentMessage | undefined = preview && {
    id: "preview", role: "agent", author: authors.agent, session: preview.key, text: preview.text,
  };
  const rows = groupUpdates(groupExchanges(turns));
  if (live) rows.push(live);
  const previous = new Map<string, string>();
  const order = new Map(lastFiles.map((id, index) => [id, index]));
  return <ol className="agent-transcript" hidden={hidden} aria-label={t("ai.conversation")}>
    {rows.map(turn => {
      if (turn.role === "exchange") {
        const { question, answer } = turn;
        if (question.session) previous.set(question.session, question.id);
        return <li key={answer.id} className="agent-exchange"><ol>
          <MessageRow key={question.id} turn={question} previewing={false} {...controls} />
          <MessageRow key={answer.id} turn={answer} previewing={false} {...controls} />
        </ol></li>;
      }
      if (turn.role === "updates") {
        return <SimilarMessages key={"updates/" + turn.id} messages={turn.messages} {...controls} />;
      }
      if (turn.role === "tools") {
        if (turn.entries.length === 1) {
          const entry = turn.entries[0];
          return entry === pendingAction ? null : <li key={turn.id}>{action(entry, undefined, "single")}</li>;
        }
        const issues = turn.entries.filter(auditIssue);
        const failures = issues.filter(item => item.outcome === "failed").length;
        const rejections = issues.filter(item => item.outcome === "rejected").length;
        const incomplete = issues.length - failures - rejections;
        const primary = issues.findLast(item => auditIssue(item) === "failure") ?? issues.at(-1);
        const files = turn.entries.every(entry => entry.name === "read_file" && auditSubject(entry));
        const directories = files ? directoryLabels(turn.entries) : undefined;
        const issueFile = primary && fileRead(primary);
        // 混合组只比较文件读取。目录浏览和搜索参数不参与同名判断。
        const mixed = !files && primary ? turn.entries.filter(fileRead) : [];
        const distinct = new Map(directoryLabels(mixed).map((label, i) => [mixed[i], label.distinct]));
        const reads = turn.sourceReview ? turn.entries.filter(completedRead)
          : files && turn.entries.every(completedRead) ? turn.entries : [];
        const fileIndex = reads.reduce((last, entry, i) =>
          (order.get(entry.id) ?? -1) > (order.get(reads[last].id) ?? -1) ? i : last, 0);
        const shortcut = reads[fileIndex];
        const fileLabels = directories ?? (shortcut ? directoryLabels(reads) : undefined);
        const complete = turn.entries.every(item => item.outcome === "completed" || item.outcome === "accepted");
        const titles = new Map<string, number>();
        for (const entry of turn.entries) {
          const title = auditTitle(entry, t);
          titles.set(title, (titles.get(title) ?? 0) + 1);
        }
        const current = turn === batch?.turn ? batch : undefined;
        const singleBatch = current?.results.total === turn.entries.length;
        const repeated = files || (complete && titles.size === 1);
        const pair = !turn.sourceReview && complete && titles.size === 2;
        const name = auditTitle(turn.entries[0], t);
        const label = turn.sourceReview ? t("ai.sourceLookups", { count: turn.entries.length })
          : repeated ? t("ai.repeatedAction", { name, count: turn.entries.length })
          : t("ai.operations", { count: turn.entries.length });
        const Icon = complete ? Check : issueFile ? CircleAlert : files ? FileText : Wrench;
        return <li key={turn.id} className={shortcut ? "agent-reads" : issueFile ? "agent-file-issue" : undefined} data-live-batch={current?.details && true}>
          <details className="agent-operations" data-files={files} data-source={turn.sourceReview} id={current?.details?.id} ref={current?.details?.ref}
            onFocus={() => holdGroup(turn.id, true)}
            onBlur={event => {
              if (!event.currentTarget.open && !event.currentTarget.contains(event.relatedTarget)) holdGroup(turn.id, false);
            }}
            onToggle={event => {
              current?.details?.onToggle();
              const group = event.currentTarget;
              holdGroup(turn.id, group.open || group.contains(document.activeElement));
            }}>
            <summary>
              <Icon size={complete ? 15 : 14} aria-hidden="true" className={issueFile && primary.outcome === "failed" ? "text-destructive" : undefined} />
              <span className="agent-operation-title">
                {pair ? <>
                  <span className="sr-only">{label}</span>
                  <span className="agent-operation-summary record-line">
                    {Array.from(titles, ([title, count]) => count > 1 ? `${title} ×${count}` : title).join(" · ")}
                  </span>
                </> : singleBatch && !current?.details && titles.size === 1 ? name : label}
                {current && !current.details && <span className="agent-batch-results">
                  {t(singleBatch ? "ai.batchResults" : "ai.latestBatchResults", current.results)}
                </span>}
                <ChevronRight size={14} aria-hidden="true" />
              </span>
              {complete && !pair && !turn.sourceReview && titles.size > 1 && <span className="agent-operation-summary record-line">
                {Array.from(titles.keys()).slice(0, 2).join(" · ")}…
              </span>}
              {issues.length > 0 && <span className="agent-issue-counts">
                {failures > 0 && <span className="agent-failures">{t("ai.failures", { count: failures })}</span>}
                {rejections > 0 && <span className="agent-failures">{t("ai.rejections", { count: rejections })}</span>}
                {incomplete > 0 && <span>{t("ai.incompleteActions", { count: incomplete })}</span>}
              </span>}
            </summary>
            <OperationRows entries={turn.entries} issues={issues} render={(entry, i) =>
              action(entry, directories?.[i].row ?? distinct.get(entry),
                turn.sourceReview ? "source" : complete ? "complete" : current?.details ? "live" : undefined, files)} />
          </details>
          {shortcut && <button type="button" className="agent-file-link agent-file-entry" aria-haspopup="dialog"
            data-action={shortcut.id} title={auditSubject(shortcut)}
            onClick={event => inspect(shortcut.id, event.currentTarget, "file")}>
            <span className="sr-only">{auditTitle(shortcut, t)}</span>
            <ActionSubject entry={shortcut} directory={fileLabels?.[fileIndex].distinct} />
          </button>}
          {primary && <button type="button" className={issueFile ? "agent-issue agent-file-entry" : "agent-issue"}
            aria-haspopup="dialog" data-issue={auditIssue(primary)} title={issueFile ? auditSubject(primary) : undefined}
            aria-description={primary.outcome ? t(`audit.outcomes.${primary.outcome}`) : t("ai.incompleteActions", { count: 1 })}
            onClick={event => inspect(primary.id, event.currentTarget)}>
            {!issueFile && <CircleAlert size={14} aria-hidden="true" />}
            <span className={files || issueFile ? "sr-only" : undefined}>{auditTitle(primary, t)}</span>
            <ActionSubject entry={primary} directory={directories?.[turn.entries.indexOf(primary)].distinct ?? distinct.get(primary)} />
            {!issueFile && <ChevronRight size={14} aria-hidden="true" />}
          </button>}
        </li>;
      }
      const key = turn.session ? "after/" + (previous.get(turn.session) ?? turn.session) : turn.id;
      if (turn.session) previous.set(turn.session, turn.id);
      return <MessageRow key={key} turn={turn} previewing={turn === live} {...controls} />;
    })}
  </ol>;
}
