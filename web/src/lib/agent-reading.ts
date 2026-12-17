/**
 * [INPUT]: 依赖对话激活状态、阅读模式切换、记录与预览各自的版本、构建状态、进度入口与动作、原生选区、输入法按键判断、表格可见性与尺寸、工作区顶栏、版本返回入口、构建标题与标签、历史正文、回答回执和输入区的草稿收起标记。
 * [OUTPUT]: 按回读起点的记录、回复身份与预览版本判断未读。长回复先定位首行。撤回预览时重新核对。构建状态只影响定位。从详情返回时恢复布局、回读位置和焦点。动作变化时聚焦当前进度。问答能同屏时一起定位。普通视图按实测顶栏高度定位代码操作。回答框移除时恢复跟随位置。普通对话仅在回答回执超出视口时滚到回执。自动跟随末尾时让固定顶栏避开构建导航行。展开时跟随恢复的候选列表。键盘挤压时跟随回答。用 Home 和 End 定位首尾。选词时忽略首尾定位和 Esc。返回末尾时补齐草稿恢复后挤出的行。草稿增高和展开编辑期间保留跟随或回读状态。向上回读超过回答区高度后，非编辑中的长草稿可收起。点选消息时复查草稿，无需等历史区变高。区分右滑、选段和控件。横滑宽表时不触发引用。展开操作组时优先露出第一项。按整像素露出组内首屏。定位相似消息、操作组与代码命中。可见表格按对话栏位置移动表头。查找时露出整列与匹配词。查找定位后优先聚焦顶栏计数。
 * [POS]: 构建对话在页面和独立滚动区之间切换。往返操作记录时保留回读位置、表格横滚和未读起点。切换异常与全部操作时露出列表开头。未选答案且草稿为空时先聚焦候选入口。已有选择、说明或引文时聚焦输入框。宽屏鼠标选段在松手时定位操作。滚动后退回顶栏。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { isCompositionKey } from "@/lib/utils";

// 全部消息用空查询。直接点正文或选段时省略查询。
type PassageAnchor = { left: number; top: number; above: boolean };
export type MessageHit = { id: string; query?: string; passage?: string; recap?: boolean; popup?: PassageAnchor };

// 屏幕边缘留给系统返回。允许手指退回阈值内取消引用。
const swipeDistance = 64;
const edgeInset = 28;

export function useMessageSwipe(enabled: boolean, quote: () => void) {
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  const dragged = useRef(false);
  const [hint, setHint] = useState<"moving" | "ready">();
  function cancel() {
    start.current = null;
    setHint(undefined);
  }
  function onPointerDown(event: PointerEvent<HTMLLIElement>) {
    cancel();
    dragged.current = false;
    if (!enabled || event.pointerType !== "touch" || !event.isPrimary ||
      event.clientX < edgeInset || event.clientX > window.innerWidth - edgeInset ||
      (event.target as Element).closest("button, summary, a, pre, .agent-table[tabindex]") || !window.getSelection()?.isCollapsed) return;
    start.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  }
  function onPointerMove(event: PointerEvent<HTMLLIElement>) {
    const from = start.current;
    if (!from || event.pointerId !== from.id) return;
    const dx = event.clientX - from.x;
    const dy = Math.abs(event.clientY - from.y);
    if (!enabled || dy > 28 || dx < -10 || (dy > 10 && dy * 2 > dx) || !window.getSelection()?.isCollapsed) return cancel();
    if (dx < 12) return setHint(undefined);
    dragged.current = true;
    setHint(dx >= swipeDistance ? "ready" : "moving");
  }
  function onPointerUp(event: PointerEvent<HTMLLIElement>) {
    const from = start.current;
    cancel();
    if (enabled && from?.id === event.pointerId && dragged.current && event.clientX - from.x >= swipeDistance &&
      Math.abs(event.clientY - from.y) <= 28 && window.getSelection()?.isCollapsed) quote();
  }
  return { hint, dragged, handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: cancel } };
}

// 操作栏两侧和选区各留 8px。只测相邻段落的行尾，能让出正文时小幅右移。
const popupGap = 8;
const popupInset = 82 + popupGap;
const popupHalfHeight = 20;
function besideLine(x: number, y: number) {
  const paragraph = document.elementFromPoint(x, y)?.closest(".audit-document p");
  if (!paragraph) return;
  const lines = document.createRange();
  lines.selectNodeContents(paragraph);
  let left = x;
  for (const line of lines.getClientRects()) {
    if (line.bottom > y - popupHalfHeight && line.top < y + popupHalfHeight) left = Math.max(left, line.right + popupInset);
  }
  if (left - x <= 72 && left + popupInset <= document.documentElement.clientWidth) return left;
}

// 只在松手时测量。多行选段优先靠近松手的一端。
function passageAnchor(range: Range, mouse: MouseEvent, bar: HTMLElement, history: HTMLElement): PassageAnchor | undefined {
  const rect = range.getBoundingClientRect();
  const top = bar.getBoundingClientRect().bottom;
  const bottom = Math.min(history.getBoundingClientRect().bottom, window.innerHeight);
  const space = 2 * (popupHalfHeight + popupGap);
  const above = rect.top - top >= space;
  const below = bottom - rect.bottom >= space;
  if (!rect.height || mouse.clientY < top || mouse.clientY > bottom || (!above && !below)) return;
  const left = Math.max(popupInset, Math.min(mouse.clientX, document.documentElement.clientWidth - popupInset));
  const upper = rect.top - popupGap;
  const lower = rect.bottom + popupGap;
  const short = rect.height < space;
  const before = short && above ? besideLine(left, upper - popupHalfHeight) : undefined;
  const after = short && below ? besideLine(left, lower + popupHalfHeight) : undefined;
  if (after !== undefined && (before === undefined || after < before)) return { left: after, top: lower, above: false };
  const useTop = above && (!below || short || mouse.clientY < (rect.top + rect.bottom) / 2);
  return { left: before ?? left, top: useTop ? upper : lower, above: useTop };
}

function selectedPassage(history: HTMLElement, bar: HTMLElement, mouse?: MouseEvent): MessageHit | undefined {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const start = range.startContainer;
  const body = (start instanceof Element ? start : start.parentElement)?.closest(".agent-turn[data-message] > .audit-document");
  if (!body || !history.contains(body) || !body.contains(range.endContainer)) return;
  for (const controls of body.querySelectorAll(":scope > button, .agent-snippet > div, .agent-snippet summary, .agent-quote-preview")) {
    if (range.intersectsNode(controls)) return;
  }
  const id = body.parentElement?.dataset.message;
  const passage = selection.toString();
  if (id && passage.trim()) return { id, passage, popup: mouse && passageAnchor(range, mouse, bar, history) };
}

function modalOpen() {
  return !!document.querySelector('[data-app-modal][data-state="open"]');
}

// 滚动量取整。两次测量使用同一精度，避免展开再收起时累积半像素误差。
function rowOffset(node: Element, top: number) {
  return Math.round(node.getBoundingClientRect().top - top);
}

function scrollToEnd(history: HTMLDivElement, current: HTMLDivElement, expanded: boolean, lastTop?: number) {
  if (expanded) {
    history.scrollTop = history.scrollHeight;
    return;
  }
  // WebKit 移除表单时会先收回页面滚动量。仅在同步回答回执时恢复跟随位置。
  const answer = lastTop !== undefined && current.querySelector('.agent-receipt[data-kind="answer"]');
  if (answer && lastTop > window.scrollY) window.scrollTo({ top: lastTop, behavior: "instant" });
  if (!answer || current.getBoundingClientRect().bottom > window.innerHeight) {
    current.scrollIntoView({ block: "end", behavior: "instant" });
  }
  // 顶栏截断导航行时，优先用回答框下面的留白露出整行。放不下时将该行移到顶栏上方。
  const detail = current.closest(".build-detail");
  const edge = detail?.closest(".workspace-shell")?.querySelector(".workspace-topbar")?.getBoundingClientRect().bottom;
  if (!detail || !edge) return;
  const rows = detail.querySelectorAll(".build-detail-back, .build-detail-heading, .build-detail-info, .build-detail-cancel, .build-detail-tabs-wrap > .ui-tabs");
  let top = edge, bottom = edge;
  for (const row of rows) {
    const rect = row.getBoundingClientRect();
    if (rect.top < edge && rect.bottom > edge) {
      top = Math.min(top, rect.top);
      bottom = Math.max(bottom, rect.bottom);
    }
  }
  if (bottom === edge) return;
  const room = window.innerHeight - current.getBoundingClientRect().bottom - 8;
  const reveal = Math.ceil(edge - top);
  window.scrollBy({ top: reveal <= room ? -reveal : Math.ceil(bottom - edge), behavior: "instant" });
}

// 跟随和查找共用高度上限。为表格数据留出至少三分之二的阅读区。
function pinnedHeight(head: Element, available: number) {
  const height = head.getBoundingClientRect().height;
  return height * 3 <= available ? height : 0;
}

// 横滚容器会截住纵向 sticky。只移动原表头，列宽、选区和查找仍由同一张表提供。
export function followTableHeader(table: HTMLTableElement) {
  const history = table.closest(".agent-stream");
  const bar = history?.previousElementSibling;
  // WebKit 会把首列画在移动后的 thead 上方。直接定位表头行。
  const head = table.tHead?.rows[0];
  if (!history || !bar || !head) return;
  const align = () => {
    const top = bar.getBoundingClientRect().bottom;
    const bottom = history.hasAttribute("role") ? history.getBoundingClientRect().bottom : window.innerHeight;
    const height = pinnedHeight(head, bottom - top);
    const start = table.getBoundingClientRect().top;
    // 最后一行将表头一起推走。
    const last = table.rows[table.rows.length - 1].getBoundingClientRect().top;
    const offset = height ? Math.min(top, last - height) - start : 0;
    head.style.transform = offset > 0 ? `translateY(${offset}px)` : "";
  };
  const size = new ResizeObserver(align);
  const pause = () => {
    size.disconnect();
    history.removeEventListener("scroll", align);
    window.removeEventListener("scroll", align);
    window.removeEventListener("resize", align);
    head.style.transform = "";
  };
  const visibility = new IntersectionObserver(entries => {
    if (!entries.at(-1)?.isIntersecting) return pause();
    for (const node of [table, head, bar, history]) size.observe(node);
    history.addEventListener("scroll", align, { passive: true });
    window.addEventListener("scroll", align, { passive: true });
    window.addEventListener("resize", align);
    align();
  });
  visibility.observe(table);
  return () => {
    visibility.disconnect();
    pause();
  };
}

// 纵向按匹配词定位，横向补齐首列或右边界挡住的列名。
function revealColumn(cell: HTMLTableCellElement) {
  const pane = cell.closest<HTMLElement>(".agent-table[tabindex]");
  if (!pane || !cell.cellIndex) return;
  const rect = cell.getBoundingClientRect();
  if (rect.width * 2 > pane.clientWidth) return;
  const left = pane.getBoundingClientRect().left + pane.clientLeft;
  const right = left + pane.clientWidth;
  if (rect.left < left + rect.width) pane.scrollLeft -= left + rect.width - rect.left;
  else if (rect.right > right) pane.scrollLeft += rect.right - right;
}

const followDistance = 32;

export function captureChat(source: HTMLButtonElement) {
  const history = source.closest(".planning-audit")?.querySelector<HTMLElement>(".agent-stream[role=region]");
  const reading = history && history.scrollHeight - history.clientHeight - history.scrollTop > followDistance;
  return { source, action: source.dataset.progressAction, expanded: !!history, top: reading ? history.scrollTop : undefined };
}

export type ChatOrigin = ReturnType<typeof captureChat>;

type ReadingRevision = { saved: string; message?: string; preview?: string; status: string };

export function useAgentReading(active: boolean, revision: ReadingRevision, resume?: ChatOrigin) {
  const toolbar = useRef<HTMLDivElement>(null);
  const stream = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const anchor = useRef<{ node: Element; offset: number; pageTop?: number } | null>(null);
  const columns = useRef(new Map<HTMLElement, number>());
  const following = useRef(true);
  const inlineTop = useRef(0);
  const pendingReturn = useRef<ChatOrigin | undefined>(undefined);
  const previousRevision = useRef(revision);
  const [hit, setHit] = useState<MessageHit>();
  const focusAfter = useRef<"editor" | "search" | "result" | null>(null);
  function clearSelection(target: "search" | "editor" = "search") {
    if (hit?.passage) window.getSelection()?.removeAllRanges();
    focusAfter.current = target;
    if (target === "editor") setPausedAt(undefined);
    setHit(undefined);
  }
  function locate(target: MessageHit) {
    focusAfter.current = "result";
    setHit(target);
  }
  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || isCompositionKey(event) || modalOpen()) return;
    const group = event.target instanceof Element && (event.target.closest<HTMLDetailsElement>(".agent-operations[open], .agent-updates[open]")
      ?? event.target.closest(".agent-code-fold")?.querySelector<HTMLDetailsElement>("details[open]"));
    if (group && stream.current?.contains(group)) {
      event.preventDefault();
      group.open = false;
      group.querySelector("summary")?.focus();
    } else if (hit) {
      event.preventDefault();
      clearSelection();
    } else if (expanded) changeLayout();
  });
  const [expanded, setExpanded] = useState(false);
  // 回读时记住离开末尾那一刻的版本。预览撤回后只核对仍在的记录。
  const [pausedAt, setPausedAt] = useState<ReadingRevision & { foldDraft?: boolean }>();
  const unreadReply = pausedAt && (revision.preview && pausedAt.preview !== revision.preview ? "preview"
    : revision.message && pausedAt.message !== revision.message ? "saved" : undefined);
  const unread = pausedAt && (pausedAt.saved !== revision.saved || unreadReply);
  const position = !pausedAt ? "end" : unread ? "unread" : "reading";

  function pauseReading(foldDraft = false) {
    const current = previousRevision.current;
    setPausedAt(previous => foldDraft && !previous?.foldDraft
      ? { ...(previous ?? current), foldDraft } : previous ?? current);
  }

  useLayoutEffect(() => {
    const history = stream.current;
    const bar = toolbar.current;
    if (!active || !history || !bar) {
      setHit(undefined);
      return;
    }
    // 拖选中保留原顶栏。松手后只提交一次，查找和回顾保留当前命中。
    let dragging = false;
    const start = (event: globalThis.PointerEvent) => {
      dragging = event.pointerType === "mouse" && event.button === 0 && event.target instanceof Element
        && history.contains(event.target) && !!event.target.closest(".agent-turn[data-message] > .audit-document")
        && window.matchMedia("(min-width: 768px) and (pointer: fine)").matches;
    };
    const read = (mouse?: MouseEvent) => {
      if (modalOpen()) return;
      if (window.getSelection()?.isCollapsed) {
        if (bar.hasAttribute("data-floating")) setHit(undefined);
        return;
      }
      const next = selectedPassage(history, bar, mouse);
      setHit(previous => {
        if (!next || previous?.id !== next.id) return next;
        if (previous.query !== undefined || previous.recap) return { ...previous, passage: next.passage };
        if (!mouse && previous.passage === next.passage) return previous;
        return next;
      });
    };
    const finish = (event: globalThis.PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      read(event.type === "pointerup" ? event : undefined);
    };
    const readSelection = () => { if (!dragging) read(); };
    const escape = (event: KeyboardEvent) => onEscape(event);
    document.addEventListener("pointerdown", start);
    document.addEventListener("pointerup", finish);
    document.addEventListener("pointercancel", finish);
    document.addEventListener("selectionchange", readSelection);
    window.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", start);
      document.removeEventListener("pointerup", finish);
      document.removeEventListener("pointercancel", finish);
      document.removeEventListener("selectionchange", readSelection);
      window.removeEventListener("keydown", escape);
    };
  }, [active]);

  useLayoutEffect(() => {
    if (!hit?.popup) return;
    const dock = () => setHit(previous => previous?.popup ? { ...previous, popup: undefined } : previous);
    window.addEventListener("scroll", dock, true);
    window.addEventListener("resize", dock);
    return () => {
      window.removeEventListener("scroll", dock, true);
      window.removeEventListener("resize", dock);
    };
  }, [hit?.popup]);

  function rememberPosition(pageTop?: number) {
    const top = toolbar.current?.getBoundingClientRect().bottom;
    if (!following.current && stream.current && top !== undefined) {
      const rows = stream.current.querySelectorAll(".agent-transcript > li:not(.agent-exchange, :has(> .agent-updates[open])), .agent-updates[open] .agent-turn, .agent-exchange .agent-turn");
      const node = Array.from(rows).find(row => row.getBoundingClientRect().bottom > top);
      if (node) anchor.current = { node, offset: rowOffset(node, top), pageTop };
    }
  }

  function changeLayout() {
    rememberPosition();
    toggle.current?.focus({ preventScroll: true });
    setExpanded(value => !value);
  }

  function leaveForRecords() {
    rememberPosition(window.scrollY);
    // 隐藏正文会清空部分浏览器的横滚位置。只恢复原表格，新增或替换的表格从首列开始。
    for (const pane of stream.current?.querySelectorAll<HTMLElement>(".agent-table") ?? []) {
      if (pane.scrollLeft) columns.current.set(pane, pane.scrollLeft);
    }
  }

  useLayoutEffect(() => {
    if (!active) {
      setExpanded(false);
      return;
    }
    pendingReturn.current = resume;
    for (const [pane, left] of columns.current) {
      if (stream.current?.contains(pane)) pane.scrollLeft = left;
    }
    columns.current.clear();
    // 操作记录也会收到正式回复。保留离开末尾时的版本，返回后再判断未读。
    if (anchor.current && !resume) return;
    if (resume) setExpanded(resume.expanded);
    following.current = resume ? resume.top === undefined : !document.activeElement?.matches('[role="tab"]:focus-visible');
    setPausedAt(undefined);
  }, [active, resume]);

  useLayoutEffect(() => {
    const history = stream.current;
    const bar = toolbar.current;
    if (!active || !history || !bar || !end.current) return;
    const current = end.current;
    const scroller = expanded ? history : window;
    if (expanded) window.scrollTo({ top: 0, behavior: "instant" });
    let measuredHeight = expanded ? history.clientHeight : 0;
    const editingDraft = () => !!document.querySelector('[data-app-modal][data-state="open"] .agent-draft-editor');
    const track = () => {
      if (!expanded) inlineTop.current = window.scrollY;
      // 编辑器打开时，视口变化会滚动背后的历史区。保留打开前的阅读状态。
      if (expanded && editingDraft()) return;
      // 草稿增高时，滚动事件能先于尺寸通知到达。沿用原高度判断用户是否主动向上滚动。
      const gap = expanded
        ? history.scrollHeight - Math.max(history.clientHeight, following.current ? measuredHeight : 0) - history.scrollTop
        : current.getBoundingClientRect().bottom - window.innerHeight;
      following.current = gap <= followDistance;
      if (following.current) setPausedAt(undefined);
      else {
        // 收起后仍要离开末尾。只在回读时收起长草稿，保留输入焦点和原生选区。
        const fold = expanded && !current.hidden && current.hasAttribute("data-foldable") &&
          gap > current.offsetHeight + followDistance &&
          !current.contains(document.activeElement) && !!current.querySelector(".agent-draft-open");
        pauseReading(fold);
      }
    };
    // 切换前后的导航高度不同，保留首条可见消息相对导航下沿的位置。
    const origin = pendingReturn.current;
    if (origin && origin.expanded === expanded) {
      pendingReturn.current = undefined;
      if (origin.top !== undefined) history.scrollTop = origin.top;
      else scrollToEnd(history, current, expanded);
      const sameAction = current.contains(origin.source) && origin.action === origin.source.dataset.progressAction;
      const target = sameAction ? origin.source :
        current.querySelector<HTMLElement>("button.agent-progress-label, .agent-progress:not(:has(button))") ?? current;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "nearest", behavior: "instant" });
      track();
    } else if (anchor.current) {
      const { node, offset, pageTop } = anchor.current;
      anchor.current = null;
      // 预览撤回或消息重新分组时，原节点会消失。此时保留原页位置。
      if (pageTop !== undefined) window.scrollTo({ top: pageTop, behavior: "instant" });
      else if (!expanded) bar.scrollIntoView({ block: "start", behavior: "instant" });
      if (history.contains(node)) {
        const delta = rowOffset(node, bar.getBoundingClientRect().bottom) - offset;
        scroller.scrollBy({ top: delta, behavior: "instant" });
      }
      track();
    } else if (following.current && !modalOpen()) {
      scrollToEnd(history, current, expanded);
    } else {
      pauseReading();
    }
    // 展开内容时浏览器未必派发滚动事件。先露出开头，再判断是否仍在末尾。
    const revealGroup = (group: HTMLDetailsElement) => {
      if (group.open && (group.querySelector("mark, .agent-turn[data-selected=true]") ||
        (group.matches(".agent-updates") && document.activeElement === history))) {
        // 查找或历史区的首尾键已经完成定位，延迟到达的展开事件只同步状态。
        track();
        return;
      }
      const height = history.clientHeight;
      if (group.open) {
        // 长列表只为开头几项腾出空间，避免把摘要上方的正文整段推走。
        const firstRows = group.querySelector(":scope > :is(ul, ol) > li:nth-child(5)") ?? group;
        const bottom = expanded ? history.getBoundingClientRect().bottom : window.innerHeight;
        const offset = group.getBoundingClientRect().top - bar.getBoundingClientRect().bottom - 8;
        // 浏览器跟随末尾时，吸顶标题仍可见。按原文起点找回第一行。
        // 浏览器按整像素滚动。向上取整，避免末行的点击区域被裁掉。
        const shift = Math.min(offset, Math.max(0, Math.ceil(firstRows.getBoundingClientRect().bottom - bottom)));
        if (shift) scroller.scrollBy({ top: shift, behavior: "instant" });
      } else if (group.getBoundingClientRect().top < bar.getBoundingClientRect().bottom) {
        group.querySelector("summary")?.scrollIntoView({ block: "start", behavior: "instant" });
      }
      track();
      // 首次回读会插入返回按钮。只在可读高度缩小时补齐被挤出的行。
      if (expanded && group.open && !following.current && group.querySelector(".agent-action-filter")) {
        requestAnimationFrame(() => {
          if (group.open && history.contains(group) && history.clientHeight && history.clientHeight < height) revealGroup(group);
        });
      }
    };
    const toggleGroup = (event: Event) => {
      const group = event.target;
      if (group instanceof HTMLDetailsElement && group.matches(".agent-operations, .agent-updates, .agent-code-fold > details")) revealGroup(group);
    };
    const historyClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      // 滚轮上翻时编辑器仍有焦点。点选消息后顶栏等高，需主动复查草稿。
      if (expanded && !following.current && target.closest(".agent-turn[data-message]") && !target.closest("button, summary")) track();
      // 筛选不触发 details 的 toggle。等列表完成替换，再按首批行高定位。
      const group = target.closest(".agent-action-filter")?.closest("details");
      if (group) requestAnimationFrame(() => {
        if (group.open && history.contains(group) && history.clientHeight) revealGroup(group);
      });
    };
    history.addEventListener("toggle", toggleGroup, true);
    history.addEventListener("click", historyClick);
    scroller.addEventListener("scroll", track, { passive: true });
    if (!expanded) {
      inlineTop.current = window.scrollY;
      // 顶栏会随选段和查找换行。普通对话的代码标题紧接顶栏下沿。
      const measureBar = () => history.style.setProperty("--reading-bar-height", bar.offsetHeight + "px");
      const barSize = new ResizeObserver(measureBar);
      measureBar();
      barSize.observe(bar);
      // 软键盘和候选列表可先后改变可见高度。只跟随正在编辑的末尾，回读时保留位置。
      const viewport = window.visualViewport;
      const fitReply = () => {
        if (following.current && current.querySelector("textarea:focus") && !modalOpen()) {
          current.scrollIntoView({ block: "nearest", behavior: "instant" });
        }
        track();
      };
      window.addEventListener("resize", fitReply);
      viewport?.addEventListener("resize", fitReply);
      return () => {
        barSize.disconnect();
        history.style.removeProperty("--reading-bar-height");
        history.removeEventListener("toggle", toggleGroup, true);
        history.removeEventListener("click", historyClick);
        scroller.removeEventListener("scroll", track);
        window.removeEventListener("resize", fitReply);
        viewport?.removeEventListener("resize", fitReply);
      };
    }
    // 返回按钮会改变历史区高度。先定位并同步跟随状态，避免浏览器滚动途中重算终点。
    const moveToEdge = (event: KeyboardEvent) => {
      if (event.target !== history || event.defaultPrevented || isCompositionKey(event) ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "Home" && event.key !== "End") return;
      event.preventDefault();
      history.scrollTop = event.key === "Home" ? 0 : history.scrollHeight;
      track();
    };
    history.addEventListener("keydown", moveToEdge);
    const viewport = window.visualViewport;
    const followEnd = () => {
      if (following.current && (!modalOpen() || editingDraft()) && bar.dataset.selected !== "true") history.scrollTop = history.scrollHeight;
    };
    const fit = () => {
      if (!viewport || viewport.scale !== 1) return;
      bar.parentElement?.style.setProperty("--chat-height", viewport.height + "px");
      // 视口重排产生的滚动事件可能先于尺寸通知。先按原阅读状态对齐末尾。
      followEnd();
    };
    fit();
    viewport?.addEventListener("resize", fit);
    const observer = new ResizeObserver(() => {
      measuredHeight = history.clientHeight;
      followEnd();
      track();
    });
    observer.observe(history);
    return () => {
      history.removeEventListener("toggle", toggleGroup, true);
      history.removeEventListener("click", historyClick);
      scroller.removeEventListener("scroll", track);
      history.removeEventListener("keydown", moveToEdge);
      viewport?.removeEventListener("resize", fit);
      observer.disconnect();
      bar.parentElement?.style.removeProperty("--chat-height");
    };
  }, [active, expanded]);

  // 连续选中消息并按 End 时，浏览器会合并两次尺寸通知。草稿恢复后按新高度补齐末尾。
  const foldDraft = !!pausedAt?.foldDraft;
  useLayoutEffect(() => {
    const history = stream.current;
    if (active && expanded && !foldDraft && following.current && history && !end.current?.hidden && !modalOpen()) {
      history.scrollTop = history.scrollHeight;
    }
  }, [active, expanded, foldDraft]);

  useLayoutEffect(() => {
    const previous = previousRevision.current;
    if (previous.saved === revision.saved && previous.message === revision.message &&
      previous.preview === revision.preview && previous.status === revision.status) return;
    previousRevision.current = revision;
    if (!active || !end.current || !stream.current) return;
    if (following.current && !modalOpen() && toolbar.current?.dataset.selected !== "true") {
      scrollToEnd(stream.current, end.current, expanded, inlineTop.current);
    } else {
      const below = expanded ? stream.current.scrollHeight > stream.current.clientHeight + stream.current.scrollTop
        : end.current.getBoundingClientRect().bottom > window.innerHeight;
      if (below) setPausedAt(current => current ?? previous);
    }
  }, [active, revision.saved, revision.message, revision.preview, revision.status, expanded]);

  // 手动收起选项时立即移除返回入口，下一次 Tab 可直接进入回答框。
  const followReply = useCallback((force = false) => {
    // 展开对话后，候选列表会重新量高。跟随末尾时即使尚未输入也要露出末项。
    if (!force && (!following.current || toolbar.current?.dataset.selected === "true" ||
      (!expanded && !end.current?.querySelector("textarea:focus")))) return;
    following.current = true;
    setPausedAt(undefined);
    if (stream.current && end.current) scrollToEnd(stream.current, end.current, expanded);
  }, [expanded]);

  // 跳到底部会截掉新回复的开头时，先让首行贴近顶栏。再次点返回即可跟随末尾。
  function readFromStart() {
    const history = stream.current;
    const bar = toolbar.current;
    const current = end.current;
    if (!unreadReply || !history || !bar || !current) return false;
    const row = history.querySelector(unreadReply === "preview" ? ".agent-preview"
      : `[data-message="${CSS.escape(revision.message!)}"]`);
    if (!row?.getClientRects().length) return false;
    const top = expanded ? history.getBoundingClientRect().top : parseFloat(getComputedStyle(bar).top) + bar.offsetHeight;
    const delta = rowOffset(row, top) - 8;
    const remaining = expanded ? history.scrollHeight - history.scrollTop - history.clientHeight
      : current.getBoundingClientRect().bottom - window.innerHeight;
    if (delta <= 0 || remaining - delta <= followDistance) return false;
    following.current = false;
    setPausedAt(revision);
    (expanded ? history : window).scrollBy({ top: delta, behavior: "instant" });
    return true;
  }

  function jump(destination: "question" | "editor" | "end") {
    if (hit?.passage) window.getSelection()?.removeAllRanges();
    setHit(undefined);
    if (destination !== "end" || !readFromStart()) followReply(true);
    const input = destination === "end" ? null : end.current?.querySelector("textarea");
    // 仅在未选答案时，手写框才必填。选过答案或已有草稿时返回说明框。
    const choice = destination === "question" && input?.required && !input.value && !end.current?.querySelector(".agent-quote")
      ? stream.current?.querySelector<HTMLButtonElement>(
          '.agent-change-choice[aria-expanded=false]:enabled, .agent-choice-options:not([inert]) .agent-choices button[tabindex="0"]:enabled')
      : null;
    const target = choice ?? input ?? (expanded ? stream.current : end.current);
    target?.focus({ preventScroll: true });
  }

  const focusTarget = useEffectEvent((target: "editor" | "search" | "result") => {
    if (target === "editor") return jump("editor");
    if (target === "result") {
      const row = stream.current?.querySelector('.agent-turn[data-selected="true"]');
      const mark = row?.querySelector("mark");
      const code = mark?.closest("details");
      if (code) code.open = true;
      const exchange = row?.closest(".agent-exchange");
      const bar = toolbar.current;
      const available = expanded ? stream.current?.clientHeight ?? 0
        : window.innerHeight - (bar ? parseFloat(getComputedStyle(bar).top) + bar.offsetHeight : 0);
      const fits = exchange && exchange.clientHeight + 24 <= available;
      // 长问答从开头读。问题本身占据半屏以上时，回顾直接定位到回答。
      const showQuestion = exchange && !mark && hit?.recap && (row?.previousElementSibling?.clientHeight ?? 0) < available / 2;
      const cell = mark?.closest<HTMLTableCellElement>("th, td");
      const head = cell?.closest("table")?.tHead;
      if (cell && head) cell.style.setProperty("--table-head", pinnedHeight(head, available) + "px");
      const target = fits || showQuestion ? exchange : mark || row;
      const center = fits || mark || (!exchange && hit?.recap) || row?.closest(".agent-updates");
      target?.scrollIntoView({ block: center ? "center" : "start", behavior: "instant" });
      if (cell) revealColumn(cell);
    }
    if (target === "result" && toolbar.current?.querySelector(".agent-matches")?.contains(document.activeElement)) return;
    const button = target === "search" ? ".agent-reading-actions [aria-haspopup]" : ".agent-refine, .agent-selection > button";
    toolbar.current?.querySelector<HTMLButtonElement>(button)?.focus({ preventScroll: true });
  });
  // 快捷引用不改变选区。等草稿和输入框完成布局，再按新的历史区高度回到底部。
  useLayoutEffect(() => {
    const target = focusAfter.current;
    focusAfter.current = null;
    if (active && target) focusTarget(target);
  });

  return { toolbar, stream, end, toggle, expanded: active && expanded, position, foldDraft, unreadReply, leaveForRecords, changeLayout, jump, followReply, hit, setHit, locate, clearSelection };
}
