/**
 * [INPUT]: 依赖构建快照、版本写权限、澄清与补充接口、审计记录解析、引文预览、输入法按键判断、共享弹窗、复制按钮和长草稿编辑器。
 * [OUTPUT]: 按轮次校验回执和已保存补充。送达未确认时可回看和复制提交原文。回看时收起本次提示。状态核对独立。回执区分回答与补充。成功通知后只显示同步进度。换轮后直接恢复草稿和选区。追问时预览并按需追加补充。折叠答案优先保留区别文字。列表、长草稿与回读摘要共用差异字段。回读时分别摘录选项与手写说明。同格式候选只展示一次首尾共同条件。二选一按实际布局计高。短屏浏览时收起键进顶栏。问题与列表放不下时，收起键显示问题。顶栏切换问题时重新对齐列表。四项及以上候选按文字宽度平衡各行。方向键按可见行列移动。鼠标与键盘选中后聚焦说明。触屏点选保留阅读位置。候选组共用一个 Tab 停靠点。选中或手写后收起占去过半阅读区的候选。改选和移除折叠选项保留手写选区。按完整提交内容校验字节数。输入法选词时暂停候选导航、收起与发送。
 * [POS]: 过程、计划与对话共用回答框。顶栏与输入区共用收起补充框按钮。区分空白补充入口、草稿预览和换轮恢复。收起带引用的正文时保留引号和读屏提示。选项和手写说明独立保存。回读、限额与发送共用组合文本。区分手写超限与选项、引文超限。行内与展开编辑共享引文选段。原引文只在草稿内供恢复。只有对话提供重新规划操作。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Bot, Check, ChevronDown, ChevronRight, LoaderCircle, PanelBottomClose, Pencil, Quote, RefreshCw, RotateCcw, X } from "lucide-react";
import { AgentDraftEditor, replyBytes, replyLimit, revealSelection, SelectExcess } from "@/components/agent-draft";
import { CopyButton } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/input";
import { useUI } from "@/components/providers";
import { AuditDocument, AuditInline, QuotePreview } from "@/components/planning-audit-content";
import { APIError, mutation } from "@/lib/api";
import { notify } from "@/lib/notify";
import { auditObject } from "@/lib/planning-audit";
import { asError } from "@/lib/errors";
import { isCompositionKey } from "@/lib/utils";
import type { Build } from "@/lib/types";
import { latestPlanningRun, type BuildActivity } from "@/lib/build-activity";

export type AgentQuote = { author: string; text: string };
type DraftQuote = AgentQuote & { original?: string };

export type AgentReceipt = {
  buildId: string;
  key: string;
  round: number;
  message: string;
  question?: string;
  nextRun?: string;
};

function quotedMessage(quote: AgentQuote | undefined, answer: string) {
  if (!quote) return answer;
  const lines = quote.text.replace(/\r\n?/g, "\n").split("\n");
  return [quote.author, ...lines].map(line => "> " + line).join("\n") + "\n\n" + answer;
}

// 限制预览和读屏长度。只折叠预览里的空白，保留原文和选区。
function draftExcerpt(text: string) {
  return text.trim().replace(/\s+/g, " ").replace(/^(.{96}).+$/u, "$1…");
}

function browseChoices(event: React.KeyboardEvent<HTMLButtonElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || isCompositionKey(event.nativeEvent)) return;
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
  const button = event.currentTarget;
  const group = button.parentElement;
  if (!group) return;
  event.preventDefault();
  const items = Array.from(group.querySelectorAll("button"));
  const step = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    // 同列的起点会随文字宽度偏移。按行内顺序找相邻行，短行停在末项。
    const rows = [...new Set(items.map(item => item.offsetTop))];
    if (rows.length > 1) {
      const column = items.filter(item => item.offsetTop === button.offsetTop).indexOf(button);
      const top = rows[(rows.indexOf(button.offsetTop) + rows.length + step) % rows.length];
      const adjacent = items.filter(item => item.offsetTop === top);
      adjacent[Math.min(column, adjacent.length - 1)].focus();
      return;
    }
  }
  const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
    : (items.indexOf(button) + items.length + step) % items.length;
  items[next].focus();
}

// 先按内容排一行。换行后对齐相邻行，避免五项排成四加一。
function choiceColumns(group: HTMLElement, labels: HTMLElement[]) {
  const button = getComputedStyle(group.children[0]);
  const padding = parseFloat(button.paddingLeft) + parseFloat(button.paddingRight);
  const gap = parseFloat(getComputedStyle(group).columnGap);
  const available = group.parentElement!.clientWidth - (group.offsetWidth - group.clientWidth);
  const widths = labels.map(label => {
    const style = getComputedStyle(label);
    return label.offsetHeight > Math.ceil(parseFloat(style.lineHeight)) ? Infinity : parseFloat(style.width) + padding;
  });
  if (widths.some(width => !Number.isFinite(width))) return;
  const fits = (sizes: number[]) => sizes.reduce((sum, width) => sum + width, gap * (sizes.length - 1)) <= available;
  if (fits(widths)) return widths.length;
  // 只在不会额外增加行数时使用对齐列。长说明仍按自然宽度换行。
  let rows = 1, used = 0;
  for (const width of widths) {
    if (used && used + gap + width > available) {
      rows++;
      used = 0;
    }
    used += (used ? gap : 0) + width;
  }
  const columns = Math.ceil(widths.length / rows);
  if (columns < 2) return;
  const sizes = Array<number>(columns).fill(0);
  for (const [index, width] of widths.entries()) {
    const column = index % columns;
    sizes[column] = Math.max(sizes[column], width);
  }
  return fits(sizes) ? columns : undefined;
}

// WebKit 用 Tab 返回输入框后会把光标移到开头。只在这次按键确实进入原框时恢复。
function keepNoteSelection(input: HTMLTextAreaElement) {
  const { value, selectionStart, selectionEnd, selectionDirection } = input;
  if (!selectionEnd) return;
  requestAnimationFrame(() => {
    if (input !== document.activeElement || input.value !== value || input.selectionEnd) return;
    input.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
    revealSelection(input);
  });
}

// 只合并首尾连续相同的字段。平台和架构等差异按原顺序一起保留。
function choiceFields(choices: string[]) {
  const separator = choices[0].match(/ [·|—] /)?.[0];
  if (!separator || choices.some(value => /[\r\n]/.test(value))) return;
  const rows = choices.map(choice => choice.split(separator));
  const fields = rows[0];
  if (rows.some(row => row.length !== fields.length || row.some(field => !field.trim() || / [·|—] /.test(field)))) return;
  const changed = fields.map((_, i) => i).filter(i => rows.some(row => row[i] !== fields[i]));
  if (!changed.length) return;
  const start = changed[0], end = changed[changed.length - 1] + 1;
  if (!start && end === fields.length) return;
  const values = rows.map(row => row.slice(start, end).join(separator));
  // 合并空白后重名时，列表和草稿都保留原文。
  if (new Set(values.map(value => value.trim().replace(/\s+/g, " "))).size !== choices.length) return;
  return { separator, before: fields.slice(0, start).join(separator), after: fields.slice(end).join(separator), values };
}

function choiceSummary(selected: string, choices: string[], fields: ReturnType<typeof choiceFields>) {
  const index = choices.indexOf(selected);
  if (!fields || index < 0) return choiceText(selected, choices);
  const { before, after, separator, values } = fields;
  return <span className="agent-choice-fields">
    {before && <span>{before.replace(/\s+/g, " ") + separator}</span>}
    <span>
      <span className="record-line">{choiceText(values[index], values)}</span>
      {after && <span>{separator + after.replace(/\s+/g, " ")}</span>}
    </span>
  </span>;
}

// 选项开头相同时，优先留出第一个区别位置。只在预览中合并空白。
function choiceText(selected: string, choices: string[]) {
  let shared = 0;
  for (const other of choices) {
    if (other === selected) continue;
    let i = 0;
    while (i < selected.length && selected[i] === other[i]) i++;
    shared = Math.max(shared, i);
  }
  if (!shared || typeof Intl.Segmenter !== "function") return selected;
  // 同一标识中的差异保留前几位。组合字符和表情从完整字符开始。
  const index = Math.min(shared, selected.length - 1);
  const prefix = selected.slice(0, index);
  const context = /[a-z0-9_]/i.test(selected[index]) ? prefix.match(/[a-z0-9_]{1,4}$/i)?.[0] : "";
  const split = new Intl.Segmenter().segment(selected).containing(index - (context?.length ?? 0))?.index;
  if (!split) return selected;
  return <span className="agent-choice-difference">
    <span className="record-line">{selected.slice(0, split).replace(/\s+/g, " ")}</span>
    <span className="record-line">{selected.slice(split).replace(/\s+/g, " ")}</span>
  </span>;
}

// 回读时分开截短选项与说明。仅在摘要可见时比较候选的共同开头。
function DraftSelection({ selected, choices, note }: { selected: string; choices: string[]; note: string }) {
  return <bdi className="agent-return-answer record-line">
    <span className="record-line">{choiceText(selected, choices)}</span>
    {note && <><span>{" · "}</span><span className="record-line">{note}</span></>}
  </bdi>;
}

function AnswerChoices({ choices, selected, hasAnswer, question, questionId, expanded, sending, choose, followReply, field }: {
  choices: string[]; selected?: string; hasAnswer: boolean; question?: string; questionId: string; expanded: boolean; sending: boolean;
  field: React.RefObject<HTMLTextAreaElement | null>;
  choose?: (value: string, focusAnswer: boolean) => void;
  followReply?: (force?: boolean) => void;
}) {
  const { t } = useUI();
  const optionsId = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const change = useRef<HTMLButtonElement>(null);
  const [tight, setTight] = useState<"overflow" | "answered">();
  const [columns, setColumns] = useState<number>();
  const [browsing, setBrowsing] = useState<string>();
  const selectedIndex = selected ? choices.indexOf(selected) : -1;
  const tabStop = browsing && choices.includes(browsing) ? browsing : choices[Math.max(0, selectedIndex)];
  const [revising, setRevising] = useState(false);
  const afterClose = useRef<"trigger" | "answer" | null>(null);
  // 同一设备可以交替使用鼠标和触屏。按本次指针判断，触屏点选不主动唤起键盘。
  const mousePick = useRef(false);
  const writable = !!choose;
  const shared = writable ? choiceFields(choices) : undefined;
  const measureColumns = writable && choices.length >= 4;
  const aligned = measureColumns && columns && columns < choices.length ? columns : undefined;
  const compact = writable && !!tight && !revising;
  const showQuestion = expanded && revising && tight === "overflow" && question;
  const label = revising ? t("ai.hideChoices") : selected ? t("ai.changeChoice") : t("ai.showChoices", { count: choices.length });

  useLayoutEffect(() => {
    const group = list.current;
    if (!group || !measureColumns) return;
    const labels = Array.from(group.querySelectorAll<HTMLElement>("button > span"));
    const measure = () => setColumns(choiceColumns(group, labels));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(group.parentElement!);
    for (const label of labels) observer.observe(label);
    return () => observer.disconnect();
  }, [measureColumns, choices]);

  useLayoutEffect(() => {
    const group = list.current;
    const panel = group?.closest<HTMLElement>(".planning-audit");
    const prompt = document.getElementById(questionId);
    const bar = panel?.querySelector<HTMLElement>(".agent-reading-bar");
    const editor = panel?.querySelector<HTMLElement>(".agent-current");
    const wrapper = wrap.current;
    if (!writable || !panel || !wrapper || !group || !prompt || !bar || !editor) return;
    const context = wrapper.querySelector<HTMLElement>(".agent-choice-context");
    const viewport = window.visualViewport;
    // 从列表外侧测量到问题的距离。忽略收放按钮自身，避免临界高度下反复开合。
    const measure = () => {
      const style = getComputedStyle(panel);
      const height = expanded
        ? panel.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
        : (viewport?.height ?? window.innerHeight) - parseFloat(getComputedStyle(bar).top) - parseFloat(getComputedStyle(editor).scrollMarginBottom);
      // 二选一时共同条件和按钮能排在同一行。折叠时仍按列表的实际底边计高。
      const listHeight = context
        ? group.getBoundingClientRect().bottom - group.parentElement!.getBoundingClientRect().top
        : group.offsetHeight;
      const needed = wrapper.getBoundingClientRect().top - prompt.getBoundingClientRect().top
        + listHeight + parseFloat(getComputedStyle(group).marginBottom);
      // 插入补充与选项共用滚动区。为入口留出高度，避免它被回答框挡住。
      const recover = wrapper.parentElement?.querySelector<HTMLElement>(".agent-recover");
      const reserved = recover ? recover.offsetHeight + parseFloat(getComputedStyle(recover).marginBottom) : 0;
      const available = height - bar.offsetHeight - editor.offsetHeight - reserved;
      // 点选或手写后，给问题上方的解释留出空间。仅有引文或空白时保留候选。
      const crowded = needed > available + 1 ? "overflow" : hasAnswer && listHeight > available / 2 ? "answered" : undefined;
      setTight(crowded);
      if (!crowded) setRevising(false);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const node of [panel, group, prompt, bar, editor]) observer.observe(node);
    if (context) observer.observe(context);
    if (wrapper.parentElement) observer.observe(wrapper.parentElement);
    if (!expanded) viewport?.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      viewport?.removeEventListener("resize", measure);
    };
  }, [expanded, questionId, writable, hasAnswer, choices]);

  useLayoutEffect(() => {
    if (revising) {
      const current = list.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ?? list.current?.querySelector("button");
      // 顶栏提供收起键时，先对齐列表，再滚到可见区外的已选项。
      const pinned = change.current && getComputedStyle(change.current).position === "fixed";
      if (pinned || !selected) {
        const start = pinned ? list.current?.parentElement : document.getElementById(questionId);
        start?.scrollIntoView({ block: "start", behavior: "instant" });
      }
      current?.scrollIntoView({ block: selected && !pinned ? "center" : "nearest", behavior: "instant" });
      current?.focus({ preventScroll: true });
      return;
    }
    followReply?.(!!afterClose.current);
    if (compact && (afterClose.current === "trigger" || list.current?.contains(document.activeElement))) {
      change.current?.focus({ preventScroll: true });
    }
    afterClose.current = null;
  }, [compact, revising, questionId, selected, showQuestion, followReply]);

  return <div className="agent-choice-wrap" ref={wrap} onMouseDown={event => {
    // WebKit 在按下按钮时会把焦点移给外层面板。等点击完成后再收起选项。
    if (revising && event.button === 0 && (event.target as Element).closest("button")) event.preventDefault();
  }} onBlur={event => {
    if (revising && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setRevising(false);
  }} onKeyDown={event => {
    if (isCompositionKey(event.nativeEvent)) return;
    if (event.key === "Tab" && !event.shiftKey && field.current) keepNoteSelection(field.current);
    if (!revising || event.key !== "Escape") return;
    event.preventDefault();
    afterClose.current = "trigger";
    setRevising(false);
  }}>
    {choose && tight && <div className="agent-choice-summary">
      {selected && !revising && <Button type="button" size="icon" variant="ghost" className="agent-remove-choice"
        aria-label={t("ai.removeChoice")} title={t("ai.removeChoice")} aria-description={selected} disabled={sending}
        onClick={() => {
          afterClose.current = "answer";
          choose(selected, true);
        }}><X aria-hidden="true" /></Button>}
      <Button ref={change} type="button" size="sm" variant={selected || revising ? "ghost" : "secondary"}
        className="agent-change-choice" aria-label={showQuestion ? undefined : label} aria-expanded={revising} aria-controls={optionsId}
        aria-describedby={selected || revising ? undefined : questionId} aria-description={selected}
        title={revising ? label : selected} disabled={sending} onClick={() => {
          afterClose.current = revising ? "trigger" : null;
          setRevising(!revising);
        }}>
        {selected && !revising && <bdi className="record-line">{choiceSummary(selected, choices, shared)}</bdi>}
        {showQuestion && <span className="agent-choice-question"><AuditInline text={showQuestion} /></span>}
        <span>{label}</span><ChevronDown aria-hidden="true" />
      </Button>
    </div>}
    <div className="agent-choice-options" id={optionsId} inert={compact} data-pair={shared && choices.length === 2 ? true : undefined}>
      {shared && <div className="agent-choice-context" aria-hidden="true">
        {[shared.before, shared.after].filter(Boolean).join(shared.separator)}
      </div>}
      <div className="agent-choices" ref={list} role="group" data-layout={aligned ? "grid" : measureColumns && columns ? "row" : undefined}
        style={aligned ? { gridTemplateColumns: `repeat(${aligned}, minmax(max-content, 1fr))` } : undefined}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setBrowsing(undefined); }}
        aria-label={t("audit.fields.choices")} aria-describedby={questionId}>
        {choices.map((choice, index) => choose ?
          <Button key={choice} variant="outline" size="sm" type="button" disabled={sending}
            style={aligned && index === choices.length - 1 ? { gridColumn: `${index % aligned + 1} / -1` } : undefined}
            aria-label={shared ? choice : undefined} title={shared ? choice : undefined}
            tabIndex={tabStop === choice ? 0 : -1} onFocus={() => setBrowsing(choice)}
            aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Home End"
            onPointerDown={event => { mousePick.current = event.pointerType === "mouse"; }}
            aria-pressed={selected === choice} onKeyDown={browseChoices} onClick={event => {
              afterClose.current = "answer";
              setRevising(false);
              choose(choice, event.detail === 0 || mousePick.current);
            }}>
            <Check aria-hidden="true" />
            <span>{shared ? shared.values[index] : choice}</span>
          </Button> : <span key={choice}>{choice}</span>)}
      </div>
    </div>
  </div>;
}

type Attempt = { round: number; message: string };
type Previous = { key: string; answer: string; quote?: DraftQuote; unconfirmed?: Attempt };

function DeliveryReview({ attempt, checking, sending, onReview, check }: {
  attempt: Attempt; checking: boolean; sending: boolean; onReview: () => void; check: () => void;
}) {
  const { t } = useUI();
  const [open, setOpen] = useState(false);
  const title = t("ai.lastSubmission");
  return <div className="agent-delivery">
    <Button type="button" variant="ghost" size="sm" disabled={sending} aria-haspopup="dialog"
      title={title} aria-description={title} onClick={event => {
        event.currentTarget.focus({ preventScroll: true });
        onReview();
        setOpen(true);
      }}>
      {t("ai.deliveryUnknown")}<ChevronRight aria-hidden="true" />
    </Button>
    <Button className="agent-check" variant="ghost" size="sm" type="button"
      aria-busy={checking} aria-disabled={checking || sending} onClick={check}>
      {checking ? <LoaderCircle className="status-spin" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
      {t("ai.checkDelivery")}
    </Button>
    <Modal open={open} onOpenChange={setOpen} title={title} description={t("ai.unconfirmed")} size="wizard"
      navigation={<div className="agent-submission-copy">
        <CopyButton value={attempt.message} label={t("common.copy")} />
      </div>}>
      <div tabIndex={0} className="agent-review-text whitespace-pre-wrap [overflow-wrap:anywhere]">{attempt.message}</div>
    </Modal>
  </div>;
}

function newRunId(value: unknown, run: string) {
  const next = typeof value === "string" ? value.trim() : "";
  return next && next !== run ? next : undefined;
}

// 快照和活动独立到达。只认提交时对应位置的补充，历史中同文的其他轮次不作凭据。
function savedSupplement(build: Build, run: string, attempt?: Attempt) {
  if (!attempt) return;
  const pair = auditObject(build.planning_context?.clarifications?.[attempt.round]);
  if (pair?.kind !== "supplement" || pair.answer !== attempt.message) return;
  return newRunId(pair.run_id, run);
}

type Draft = {
  buildId?: string;
  key?: string;
  run?: string;
  answer: string;
  choice?: string;
  quote?: DraftQuote;
  open: boolean;
  unconfirmed?: Attempt;
  previous?: Previous;
};

// 选项和说明在提交时分行。手写内容不参与推断选项。
function replyText({ choice, answer }: Draft) {
  return choice ? (answer.trim() ? choice + "\n" + answer : choice) : answer;
}

// 只有主动补充或提交后改写的内容可以跨轮。已确认的原文留在历史中。
function recoverableDraft(draft: Draft, saved: boolean): Previous | undefined {
  const answer = replyText(draft);
  if (!draft.key || (!answer.trim() && !draft.quote)) return;
  const { quote, unconfirmed, key } = draft;
  const changed = unconfirmed && quotedMessage(quote, answer) !== unconfirmed.message;
  if (changed) return { key, answer, quote };
  if (draft.run && !saved) return { key, answer, quote, unconfirmed };
}

function activeRun(build?: Build, activity?: BuildActivity) {
  if (!build?.goal || !build.source_manifest_id || build.cancel_requested || activity?.build_id !== build.id ||
    !["planning", "replanning"].includes(build.status)) return;
  const run = latestPlanningRun(activity);
  return run && ["queued", "leased"].includes(run.state) ? run.id : undefined;
}

export function useAgentReply(build: Build | undefined, activity: BuildActivity | undefined, writable: boolean, refresh: () => Promise<void>) {
  const { t } = useUI();
  const questionId = useId();
  const hintId = useId();
  const quoteNotice = useId();
  const deliveryNotice = useId();
  const clarification = build?.status === "needs_input" ? build.clarification : undefined;
  const question = clarification?.question;
  const choices = clarification?.choices;
  const run = writable ? activeRun(build, activity) : undefined;
  const round = build?.planning_context?.clarifications?.length ?? 0;
  const key = question && build ? JSON.stringify([build.id, round, clarification.run_id, question]) : run;
  const empty: Draft = { buildId: build?.id, key, run, answer: "", open: true };
  const [sent, setSent] = useState<AgentReceipt>();
  const [draft, setDraft] = useState(empty);
  const [sending, setSending] = useState(false);
  const [refreshing, setRefreshing] = useState<string>();
  const verifying = useRef<Attempt | undefined>(undefined);
  useLayoutEffect(() => () => notify.dismiss(deliveryNotice), [deliveryNotice, key, sent]);
  useLayoutEffect(() => {
    if (refreshing || !verifying.current) return;
    if (verifying.current === draft.unconfirmed) notify.info(t("ai.deliveryPending"), { id: deliveryNotice });
    verifying.current = undefined;
  }, [refreshing, draft.unconfirmed, deliveryNotice, t]);
  const pending = useRef(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const replanHint = useRef<HTMLSpanElement>(null);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const focusOnOpen = useRef(false);
  const selection = useRef<{
    key: string | undefined; start: number; end: number; direction?: HTMLTextAreaElement["selectionDirection"];
  } | null>(null);
  const restoreSelection = useCallback((input: HTMLTextAreaElement | null) => {
    field.current = input;
    const prior = selection.current;
    if (!input) return;
    if (prior && prior.key === key) {
      input.setSelectionRange(prior.start, prior.end, prior.direction);
      revealSelection(input);
    }
    if (focusOnOpen.current) {
      focusOnOpen.current = false;
      input.focus({ preventScroll: true });
      input.form?.scrollIntoView({ block: "nearest" });
    }
  }, [key]);
  useLayoutEffect(() => {
    const input = field.current;
    if (!input) return;
    const range = selection.current;
    if (range && range.key === key && (input.selectionStart !== range.start || input.selectionEnd !== range.end ||
      (range.direction && input.selectionDirection !== range.direction))) {
      input.setSelectionRange(range.start, range.end, range.direction);
    }
    if (document.activeElement !== input) return;
    // 输入换行时保留发送键和重新规划说明。超限时跟随字节提示。
    const hint = replanHint.current;
    const target = hint?.offsetHeight ? hint : input.form?.querySelector("footer");
    target?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [draft.answer, draft.quote, draft.open, key]);
  useLayoutEffect(() => {
    // 改选可能改变可读高度。保留手写说明中原来的选区。
    if (field.current) revealSelection(field.current);
  }, [draft.choice]);
  // 补充会生成新运行。活动和构建快照各自刷新，先到的一方不能重开旧输入框。
  const planning = build && ["planning", "replanning"].includes(build.status);
  const waiting = sent && build?.id === sent.buildId && !build.cancel_requested &&
    (sent.key === key || (!sent.question && planning && round <= sent.round));
  if (sent && !waiting) setSent(undefined);
  const { unconfirmed, previous } = draft;
  const sameBuild = build && draft.buildId === build.id;
  const saved = sameBuild && draft.run && savedSupplement(build, draft.run, unconfirmed);
  const savedPrevious = sameBuild && previous && savedSupplement(build, previous.key, previous.unconfirmed);
  if (draft.key !== key || draft.buildId !== build?.id || saved) {
    if (writable && sameBuild && !build.cancel_requested && (planning || question)) {
      if (saved && unconfirmed && key && key === draft.run) {
        setSent({ buildId: build.id, key, ...unconfirmed, nextRun: saved });
      }
      empty.previous = recoverableDraft(draft, !!saved) ?? (savedPrevious ? undefined : previous);
      if (empty.previous) empty.open = false;
    }
    setDraft(empty);
  } else if (savedPrevious) {
    setDraft({ ...draft, previous: undefined, open: draft.open || (!draft.answer && !draft.quote) });
  }
  async function checkStatus(identity: string) {
    if (pending.current || refreshing === identity) return;
    verifying.current = unconfirmed;
    setRefreshing(identity);
    try { await refresh(); }
    finally { setRefreshing(current => current === identity ? undefined : current); }
  }

  if (sent && waiting) {
    const synced = round > sent.round;
    const busy = sending || refreshing === sent.key;
    const status = <div className="agent-receipt" data-kind={sent.question ? "answer" : "supplement"}>
      <span role="status"><Check size={15} aria-hidden="true" />{t(synced ? "ai.awaitingPlan" : "ai.awaitingBuild")}</span>
      <Button type="button" size="icon" variant="ghost" aria-label={t("ai.refreshStatus")} title={t("ai.refreshStatus")}
        aria-busy={busy} aria-disabled={busy} onClick={() => void checkStatus(sent.key)}>
        {busy ? <LoaderCircle className="status-spin" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
      </Button>
    </div>;
    const reply = sent.question && <section className="agent-reply" aria-label={t("buildDetail.clarification")}>
      <h3><Bot size={18} aria-hidden="true" />{t("ai.agent")}</h3>
      <p><AuditInline text={sent.question} /></p>
      <div className="agent-sent"><AuditDocument text={sent.message} chat="reply" /></div>
      {status}
    </section>;
    return { reply, receipt: sent, receiptStatus: status, awaitingSnapshot: !synced && !sending };
  }
  if (!build || !key || draft.key !== key) return {};
  const answer = replyText(draft);
  const hasAnswer = !!answer.trim();
  const message = quotedMessage(draft.quote, answer);
  const used = replyBytes(message);
  const excess = used - replyLimit;
  const tooLong = excess > 0;
  // 清空说明也会去掉分隔换行。按仅提交引文和选项的字节数判断能否在正文内精简。
  const limitHint = tooLong && draft.choice && replyBytes(quotedMessage(draft.quote, draft.choice)) > replyLimit
    ? t(draft.quote && replyBytes(draft.choice) <= replyLimit ? "ai.shortenQuoteOrChoice" : "ai.shortenChoice")
    : undefined;
  const over = tooLong ? t("ai.draftOver", { count: excess }) : "";
  const onQuote = writable && !sending ? (quote: AgentQuote) => {
    if (pending.current) return false;
    if (replyBytes(quotedMessage(quote, answer)) > replyLimit) {
      notify.warning(t("ai.quoteLimit"), { id: quoteNotice });
      return false;
    }
    notify.dismiss(quoteNotice);
    focusOnOpen.current = !field.current;
    setDraft({ ...draft, open: true, quote });
    field.current?.focus({ preventScroll: true });
    return true;
  } : undefined;

  function rememberSelection(input: HTMLTextAreaElement) {
    const { selectionStart: start, selectionEnd: end, selectionDirection: direction } = input;
    selection.current = { key, start, end, direction };
    if (input !== field.current) field.current?.setSelectionRange(start, end, direction);
  }

  function edit(input: HTMLTextAreaElement) {
    rememberSelection(input);
    setDraft({ ...draft, answer: input.value });
  }

  function choose(value: string, focusAnswer: boolean) {
    if (pending.current) return;
    const choice = draft.choice === value ? undefined : value;
    const input = field.current;
    if (input) rememberSelection(input);
    setDraft({ ...draft, choice });
    if (focusAnswer) input?.focus({ preventScroll: true });
    input?.form?.scrollIntoView({ block: "nearest" });
  }

  const checking = refreshing === key;
  async function send(buildId: string) {
    if (pending.current || checking || !writable || !key || tooLong || !hasAnswer) return;
    pending.current = true;
    setSending(true);
    notify.dismiss(deliveryNotice);
    try {
      // 仅凭 HTTP 成功码不能清空草稿。补充必须换轮，回答必须明确返回成功。
      const result = auditObject(run
        ? await mutation(`/builds/${buildId}/planning/supplements`, { run_id: run, message })
        : await mutation(`/builds/${buildId}/clarifications`, { answer: message, run_id: clarification?.run_id }));
      const nextRun = run ? newRunId(result?.run_id, run) : undefined;
      if (run ? !nextRun : result?.ok !== true) {
        throw new Error(t("ai.supplementFailed"));
      }
      setSent({ buildId, key, round, message, question, nextRun });
      setDraft(current => {
        if (current.buildId !== buildId) return current;
        if (current.key === key) return empty;
        // 活动快照可能比提交回执先到。已提交的内容不能再作为上轮草稿恢复。
        if (current.previous?.key === key) return { ...current, previous: undefined, open: true };
        return current;
      });
      notify.success(t("ai.messageSent"));
      await refresh();
    } catch (error) {
      if (error instanceof APIError && [403, 409].includes(error.status)) {
        notify.error(t(error.status === 409 ? "ai.runChanged" : "ai.readOnly"));
        await refresh();
      } else {
        setDraft(current => {
          if (current.buildId !== buildId) return current;
          const attempt = { round, message };
          if (current.key === key) return { ...current, unconfirmed: attempt };
          if (run && current.previous?.key === run) return { ...current, previous: { ...current.previous, unconfirmed: attempt } };
          return current;
        });
        notify.error(run ? t("ai.supplementFailed") : asError(error), { id: deliveryNotice });
      }
    } finally {
      pending.current = false;
      setSending(false);
    }
  }

  const canRecover = writable && previous && !sending && refreshing !== previous.key && (!run || !draft.answer);
  // 收起时只标出可恢复状态。上轮文字只在展开补充框或回答追问时出现。
  const excerpt = canRecover && (!run || draft.open) && draftExcerpt(previous.answer.trim() || previous.quote?.text || "");
  const recoverLabel = t(run ? "ai.restoreSupplement" : "ai.insertSupplement");
  const recover = canRecover &&
    <Button size="sm" variant="ghost" type="button" className="agent-recover" aria-label={recoverLabel}
      aria-description={excerpt ? (previous.quote ? t("ai.quote") + " " : "") + excerpt : undefined} onClick={() => {
      const note = draft.quote && previous.quote ? quotedMessage(previous.quote, previous.answer) : previous.answer;
      const answer = [draft.answer, note].filter(Boolean).join("\n");
      const prior = selection.current;
      selection.current = run && prior?.key === previous.key && answer === previous.answer
        ? { ...prior, key } : { key, start: answer.length, end: answer.length };
      focusOnOpen.current = !field.current;
      setDraft({ ...draft, open: true, answer, quote: draft.quote ?? previous.quote, previous: undefined });
      field.current?.focus();
    }}>
      <RotateCcw aria-hidden="true" />{recoverLabel}
      {excerpt && <span>{previous.quote && <Quote aria-hidden="true" />}<bdi>{excerpt}</bdi></span>}
    </Button>;
  const selectedAnswer = draft.choice && t("ai.choicePicked", { choice: draft.choice });
  const fields = draft.choice && choices?.length ? choiceFields(choices) : undefined;
  const shortChoice = choices && draft.choice ? fields?.values[choices.indexOf(draft.choice)] : undefined;
  const quotePreview = (compact = false) => draft.quote && <QuotePreview {...draft.quote} disabled={sending}
    compact={compact} onExcerpt={text => {
      const quote = draft.quote;
      if (!quote || pending.current) return;
      const original = quote.original ?? quote.text;
      setDraft({ ...draft, quote: { author: quote.author, text, original: text === original ? undefined : original } });
    }} />;
  const actionLabel = t(run ? "ai.sendSupplement" : "ai.send");
  const sendLabel = sending ? t("ai.sending") : actionLabel;
  const delivery = draft.unconfirmed && <DeliveryReview attempt={draft.unconfirmed} sending={sending}
    checking={checking} check={() => void checkStatus(key)} onReview={() => {
      // 弹窗已显示送达状态。收起本次提示，避免核对结束时重复遮挡原文。
      notify.dismiss(deliveryNotice);
      verifying.current = undefined;
    }} />;
  const suggestions = (expanded: boolean, followReply?: (force?: boolean) => void) => <>
    {choices && choices.length > 1 && <AnswerChoices key={key} choices={choices} selected={draft.choice} hasAnswer={hasAnswer}
      question={question} questionId={questionId} field={field} expanded={expanded} followReply={followReply} sending={sending} choose={writable ? choose : undefined} />}
    {recover}
  </>;
  const response = !writable ? <p className="agent-readonly">{t("ai.readOnly")}</p> :
      <form onSubmit={event => { event.preventDefault(); void send(build.id); }} aria-busy={sending}
        data-replan={!!run} data-limit={tooLong}>
        {run && delivery}
        {draft.quote && <div className="agent-quote">
          {quotePreview()}
          <Button type="button" variant="ghost" size="icon" disabled={sending} aria-label={t("ai.removeQuote")}
            title={t("ai.removeQuote")} onClick={() => {
              setDraft({ ...draft, quote: undefined });
              field.current?.focus({ preventScroll: true });
            }}><X aria-hidden="true" /></Button>
        </div>}
        <div className="agent-draft" key={key}>
          <Textarea ref={restoreSelection} name="answer" rows={1} required={!draft.choice} value={draft.answer} readOnly={sending} aria-invalid={tooLong}
            aria-keyshortcuts="Control+Enter Meta+Enter"
            aria-label={t(run ? "ai.supplement" : "ai.answer")} aria-describedby={`${questionId} ${hintId}`}
            placeholder={t(run ? "ai.supplementPlaceholder" : draft.choice ? "ai.notePlaceholder" :
              choices && choices.length > 1 ? "ai.choicePlaceholder" : "ai.answerPlaceholder")}
            onSelect={event => rememberSelection(event.currentTarget)}
            onChange={event => edit(event.currentTarget)}
            onKeyDown={event => {
              if (isCompositionKey(event.nativeEvent)) return;
              if (run && event.key === "Escape" && !sending) {
                event.preventDefault();
                setDraft({ ...draft, open: false });
                toggle.current?.focus();
                return;
              }
              if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }} />
          <AgentDraftEditor field={field} answer={draft.answer} used={used} limitHint={limitHint} question={question}
            choice={draft.choice} shortChoice={shortChoice}
            quote={quotePreview(!!question)}
            edit={edit} rememberSelection={rememberSelection} />
        </div>
        {!run && delivery}
        <footer>
          <span id={hintId} role="status" aria-label={tooLong ? [t("ai.answerLimit"), over, limitHint].filter(Boolean).join(" · ") : undefined}>
            {selectedAnswer && <span className="sr-only">{selectedAnswer} </span>}
            {draft.unconfirmed && <span className="sr-only">{t("ai.unconfirmed")} </span>}
            {tooLong ? <>
              <span>{over}</span> <span className="agent-limit-max">{t("ai.draftMax")}</span>
              {limitHint && <span className="agent-limit-help">{limitHint}</span>}
            </> : t("ai.answerShortcut")}
          </span>
          {tooLong && !limitHint && <SelectExcess field={field} excess={excess} />}
          <Button type="submit" size="sm" disabled={sending || checking || tooLong || !hasAnswer}
            aria-label={sendLabel} aria-describedby={run ? questionId : undefined} title={sendLabel + " · " + t("ai.answerShortcut")}>
            <ArrowUp aria-hidden="true" />
            <span className="agent-send-label">{actionLabel}</span>
            {run && <span className="agent-replan-short">{t("ai.replanShort")}</span>}
            {sending && <span className="agent-sending" aria-hidden="true">
              <LoaderCircle className="status-spin" /><span className="agent-send-label">{sendLabel}</span>
            </span>}
          </Button>
        </footer>
      </form>;
  const editor = <section className="agent-reply" aria-label={t(run ? "ai.supplement" : "buildDetail.clarification")}>
    {question && <>
      <h3><Bot size={18} aria-hidden="true" />{t("ai.agent")}</h3>
      <p id={questionId}><AuditInline text={question} /></p>
    </>}
    {suggestions(false)}{response}
    {run && <span ref={replanHint} id={questionId} className="agent-replan-hint">
      {t("ai.supplementHint")} <span>{t("ai.supplementScope")}</span>
    </span>}
  </section>;
  const preview = (!run || !draft.open) && draftExcerpt(hasAnswer ? answer : draft.quote?.text ?? "");
  if (!run) {
    const note = draft.choice ? draftExcerpt(draft.answer) : "";
    const selection = draft.choice && <DraftSelection selected={shortChoice || draft.choice}
      choices={fields?.values ?? choices ?? []} note={note} />;
    const summary = writable && !sending && !draft.unconfirmed && !tooLong && preview
      ? { text: draft.choice && note ? draftExcerpt(draft.choice) + " · " + note : preview, selection, quoted: !!draft.quote, hasAnswer }
      : undefined;
    return { reply: editor, chatReply: { questionId, suggestions, response, summary }, onQuote };
  }
  const toggleLabel = t(draft.open ? "ai.collapseSupplement" : preview ? "ai.resumeSupplement" : "ai.supplement");
  return { onQuote, supplement: <>
    {!draft.open && !preview && recover}
    <Button ref={toggle} size="sm" variant="ghost" type="button" aria-expanded={draft.open}
      className={preview ? "agent-resume" : !draft.open && !canRecover ? "agent-add" : undefined}
      aria-describedby={preview ? hintId : undefined}
      aria-label={toggleLabel} title={toggleLabel} disabled={sending} onClick={() => {
        focusOnOpen.current = !draft.open;
        setDraft({ ...draft, open: !draft.open });
      }}>
      {draft.open ? <PanelBottomClose aria-hidden="true" /> : preview ? <>
        <span id={hintId}>
          <span>
            {draft.quote && hasAnswer && <>
              <Quote className="agent-resume-quote" aria-hidden="true" />
              <span className="sr-only">{t("ai.quote")} · </span>
            </>}
            {t(hasAnswer ? "status.draft" : "ai.quote")}
          </span> <bdi>{preview}</bdi>
        </span>
        <span className="hidden sm:inline">{toggleLabel}</span>
        <ChevronDown className="rotate-180 sm:hidden" aria-hidden="true" />
      </> : <><Pencil aria-hidden="true" /><span className="hidden sm:inline">{toggleLabel}</span></>}
    </Button>
    {draft.open && editor}
  </> };
}
