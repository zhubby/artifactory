/**
 * [INPUT]: 依赖行内回答框、当前问题、所选答案、行内排版、引文入口、完整提交字节数、超限原因、共享弹窗、输入法按键判断和可见视口。
 * [OUTPUT]: 展开编辑长草稿。长答案先显示差异列。按完整问题和答案的宽度显示核对入口。引用可单独核对。行内与弹窗共用 SelectExcess，按完整字符选中超限正文。聚焦的回答框宽高变化时按换行显示选区，退出弹窗恢复焦点。
 * [POS]: 回答与重新规划共用的编辑视图。所选答案只读。只编辑手写说明。草稿归 agent-reply 所有，提交留在原表单。输入法选词时不拦截组合回车。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ChevronRight, Expand } from "lucide-react";
import { AuditInline } from "@/components/planning-audit-content";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/input";
import { isCompositionKey } from "@/lib/utils";

export const replyLimit = 8000;
const encoder = new TextEncoder();
export const replyBytes = (text: string) => encoder.encode(text).length;

// 浏览器选区按 UTF-16 定位。组合字符跨过字节边界时，回退到该字符的开头。
function selectExcess(input: HTMLTextAreaElement, excess: number) {
  const text = input.value;
  const available = Math.max(0, replyBytes(text) - excess);
  const { read } = encoder.encodeInto(text, new Uint8Array(available));
  const start = typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter().segment(text).containing(read)?.index ?? read : read;
  input.focus();
  input.setSelectionRange(start, text.length);
  input.scrollTop = input.scrollHeight;
}

export function SelectExcess({ field, excess }: { field: RefObject<HTMLTextAreaElement | null>; excess: number }) {
  const { t } = useUI();
  const label = t("ai.selectExcess");
  return <Button type="button" size="sm" variant="link" className="agent-limit-action" aria-label={label}
    title={label} onClick={() => { if (field.current) selectExcess(field.current, excess); }}>
    <span>{label}</span><span>{t("ai.selectExcessShort")}</span>
  </Button>;
}

// 恢复选区不会滚动输入框。用等宽副本测量光标前的软换行，保留原框的撤销记录。
export function revealSelection(input: HTMLTextAreaElement) {
  if (input.scrollHeight <= input.clientHeight) return;
  const caret = input.selectionDirection === "backward" ? input.selectionStart : input.selectionEnd;
  if (caret === 0 || caret === input.value.length) {
    input.scrollTop = caret === 0 ? 0 : input.scrollHeight;
    return;
  }
  const copy = input.cloneNode(false) as HTMLTextAreaElement;
  copy.removeAttribute("name");
  copy.style.cssText = `position:absolute;visibility:hidden;height:0;min-height:0;width:${input.offsetWidth}px;overflow-y:scroll`;
  copy.value = input.value.slice(0, caret);
  input.after(copy);
  const bottom = copy.scrollHeight;
  copy.remove();
  input.scrollTop = bottom - input.clientHeight / 2;
}

function DraftQuestion({ question, choice, shortChoice, id, editor }: {
  question: string; choice?: string; shortChoice?: string; id: string; editor: RefObject<HTMLTextAreaElement | null>;
}) {
  const { t } = useUI();
  const preview = useRef<HTMLDivElement>(null);
  const [clipped, setClipped] = useState<"question" | "choice">();
  const [open, setOpen] = useState(false);
  const label = t(choice ? "ai.reviewAnswer" : "ai.currentQuestion");
  useLayoutEffect(() => {
    const row = preview.current;
    if (!row) return;
    // 两行共用一个入口。按整行宽度判断，避免箭头挤占文字后无法消失。
    const measure = () => {
      const [prompt, answer] = row.querySelectorAll(":scope > .record-line");
      setClipped(answer && answer.scrollWidth > row.clientWidth ? "choice"
        : prompt.scrollWidth > row.clientWidth ? "question" : undefined);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, [question, choice]);
  const short = clipped === "choice" && shortChoice;
  return <div className="agent-draft-question">
    <div id={id} ref={preview}>
      <div className="record-line"><AuditInline text={question} /></div>
      {/* 收短后保留原行的测量宽度和读屏内容。 */}
      {choice && <div className="agent-draft-choice record-line" style={short ? { height: 0 } : undefined}>
        {t("ai.choicePicked", { choice })}
      </div>}
      {short && <div className="agent-draft-choice record-line" aria-hidden="true">{t("ai.choicePicked", { choice: short })}</div>}
    </div>
    {clipped && <button type="button" aria-haspopup="dialog" aria-label={label} aria-describedby={id}
      title={label} onClick={event => {
        event.currentTarget.focus({ preventScroll: true });
        setOpen(true);
      }}><ChevronRight size={16} aria-hidden="true" /></button>}
    <Modal open={open} onOpenChange={setOpen} title={label} description={t("ai.agent")} size="wizard"
      onCloseAutoFocus={() => { if (!clipped) editor.current?.focus({ preventScroll: true }); }}>
      <div tabIndex={0} className="agent-review-text whitespace-pre-wrap [overflow-wrap:anywhere]">
        {choice && <span className="agent-review-label">{t("ai.currentQuestion")}</span>}
        <AuditInline text={question} />
        {choice && <div className="agent-reviewed-choice"><span className="agent-review-label">{t("ai.selectedAnswer")}</span><bdi>{choice}</bdi></div>}
      </div>
    </Modal>
  </div>;
}

type DraftEditorProps = {
  field: RefObject<HTMLTextAreaElement | null>;
  answer: string;
  used: number;
  limitHint?: string;
  question?: string;
  choice?: string;
  shortChoice?: string;
  quote?: ReactNode;
  edit: (input: HTMLTextAreaElement) => void;
  rememberSelection: (input: HTMLTextAreaElement) => void;
};

export function AgentDraftEditor({ field, answer, used, limitHint, question, choice, shortChoice, quote, edit, rememberSelection }: DraftEditorProps) {
  const { t } = useUI();
  const countId = useId();
  const promptId = useId();
  const [open, setOpen] = useState(false);
  const [scrollable, setScrollable] = useState(false);
  const editor = useRef<HTMLTextAreaElement | null>(null);
  const original = useRef<HTMLTextAreaElement | null>(null);
  const excess = used - replyLimit;
  const measure = useCallback(() => {
    const input = field.current;
    setScrollable(!!input && input.scrollHeight > input.clientHeight + 1);
  }, [field]);
  useLayoutEffect(measure, [measure, answer]);
  useLayoutEffect(() => {
    const input = field.current;
    if (!input) return;
    const observer = new ResizeObserver(() => {
      measure();
      // 输入框达到高度上限后，宽度变化仍会让选区换行。
      if (input === document.activeElement) revealSelection(input);
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [field]);

  // 移动端软键盘可以只缩小可见视口，弹窗须避开键盘并跟随视口平移。
  const fit = useCallback(() => {
    const viewport = window.visualViewport;
    const input = editor.current;
    const panel = input?.closest<HTMLElement>("[data-app-modal]");
    if (!input || !panel || !viewport || viewport.scale !== 1) return;
    const height = viewport.height + "px";
    const resized = panel.style.getPropertyValue("--draft-height") !== height;
    panel.style.setProperty("--draft-height", height);
    panel.style.setProperty("--draft-center", viewport.offsetTop + viewport.height / 2 + "px");
    if (resized) revealSelection(input);
  }, []);
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!open || !viewport) return;
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    return () => {
      viewport.removeEventListener("resize", fit);
      viewport.removeEventListener("scroll", fit);
    };
  }, [fit, open]);
  const attach = useCallback((input: HTMLTextAreaElement | null) => {
    editor.current = input;
    const prior = original.current;
    if (input && prior) {
      input.setSelectionRange(prior.selectionStart, prior.selectionEnd, prior.selectionDirection);
      if (window.visualViewport) fit();
      else revealSelection(input);
    }
  }, [fit]);

  const expand = t("ai.expandDraft");
  const title = t("ai.editDraft");
  return <>
    {(scrollable || (excess > 0 && !limitHint)) && <Button type="button" variant="ghost" size="icon" className="agent-draft-open"
      title={expand} aria-label={expand} aria-haspopup="dialog" onClick={() => {
        original.current = field.current;
        setOpen(true);
      }}><Expand aria-hidden="true" /></Button>}
    <Modal open={open} onOpenChange={setOpen} size="wide" initialFocus={editor} title={title}
      description={t(quote ? "ai.draftWithQuote" : "ai.draftHint")}
      navigation={(question || quote) && <div className="agent-draft-context">
        {quote}
        {question && <DraftQuestion question={question} choice={choice} shortChoice={shortChoice} id={promptId} editor={editor} />}
      </div>}
      onCloseAutoFocus={() => {
        const prior = original.current;
        if (!prior?.isConnected) return;
        prior.focus({ preventScroll: true });
        revealSelection(prior);
      }}
      footer={<div className="agent-draft-actions">
        <span id={countId} data-over={excess > 0}>
          {t("ai.draftBytes", { count: used.toLocaleString("en-US") })}
          {limitHint && <span className="agent-limit-help">{limitHint}</span>}
        </span>
        {excess > 0 && !limitHint && <SelectExcess field={editor} excess={excess} />}
        <Button type="button" size="sm" onClick={() => setOpen(false)}>{t("ai.finishDraft")}</Button>
      </div>}>
      <Textarea ref={attach} className="agent-draft-editor" value={answer} aria-label={title}
        aria-describedby={question ? promptId + " " + countId : countId}
        aria-invalid={excess > 0} onSelect={event => rememberSelection(event.currentTarget)}
        onChange={event => edit(event.currentTarget)} onKeyDown={event => {
          if (isCompositionKey(event.nativeEvent)) return;
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) event.preventDefault();
        }} />
    </Modal>
  </>;
}
