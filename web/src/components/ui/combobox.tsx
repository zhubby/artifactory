/**
 * [INPUT]: 依赖引用候选、受控草稿、确认值和弹窗焦点范围。
 * [OUTPUT]: 提供按类别与匹配度搜索的 Combobox。
 * [POS]: 等宽浮层只渲染视口附近的引用，选择或确认草稿时写入表单。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import { useFocusScopeBranch } from "@radix-ui/react-focus-scope";
import { Check, ChevronDown, GitBranch, Search, Tag } from "lucide-react";
import { cn } from "@/lib/utils";
import styles from "./combobox.module.css";

const categories = ["all", "branch", "tag"] as const;
type Category = typeof categories[number];
const rowHeight = 40;
const overscan = 3;
const noOptions: ComboboxOption[] = [];

export type ComboboxOption = { value: string; label: string; kind: Exclude<Category, "all"> };
type ComboboxProps = Omit<ComponentProps<"input">, "value" | "defaultValue" | "onChange" | "list" | "children"> & {
  value: string;
  draft: string;
  onDraftChange: (draft: string) => void;
  onValueChange: (value: string) => void;
  options: ComboboxOption[];
  defaultRef?: string | null;
  canUseDraft: boolean;
  loading?: boolean;
  error?: boolean;
  labels: Record<Category | "category" | "defaultBranch" | "useDraft" | "empty" | "loading" | "error", string>;
};

export function Combobox({
  value, draft, onDraftChange, onValueChange, options, defaultRef, canUseDraft,
  loading = false, error = false, labels, className, disabled, readOnly,
  onFocus, onBlur, onClick, onKeyDown, ...inputProps
}: ComboboxProps) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [popup, setPopup] = useState<HTMLDivElement | null>(null);
  // 将浮层登记到弹窗的滚动范围。
  useFocusScopeBranch(popup);
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<Category>("all");
  const [activeIndex, setActiveIndex] = useState(-1);
  const [scrollTop, setScrollTop] = useState(0);
  const [position, setPosition] = useState<{ top: number; left: number; width: number; maxHeight: number; transform: string }>();

  const indexed = useMemo(() => {
    const entries = options.map(option => ({
      option,
      label: option.label.toLowerCase(),
      value: option.value.toLowerCase(),
    }));
    const primary = entries.findIndex(entry => entry.option.value === defaultRef);
    if (primary > 0) entries.unshift(...entries.splice(primary, 1));
    return entries;
  }, [options, defaultRef]);
  const query = draft === value ? "" : draft.trim().toLowerCase();
  const results = useMemo(() => {
    if (loading || error) return noOptions;
    const exact: ComboboxOption[] = [];
    const prefix: ComboboxOption[] = [];
    const partial: ComboboxOption[] = [];
    for (const entry of indexed) {
      if (category !== "all" && entry.option.kind !== category) continue;
      if (!query || entry.label === query || entry.value === query) exact.push(entry.option);
      else if (entry.label.startsWith(query) || entry.value.startsWith(query)) prefix.push(entry.option);
      else if (entry.label.includes(query) || entry.value.includes(query)) partial.push(entry.option);
    }
    return exact.concat(prefix, partial);
  }, [indexed, category, query, loading, error]);

  const showDraft = canUseDraft && draft !== value;
  const count = results.length + Number(showDraft);
  const expanded = open && !disabled && !readOnly;
  const showPopup = expanded && !!position;
  const listID = `${id}-list`;
  const firstVisible = Math.floor(scrollTop / rowHeight);
  const windowStart = Math.min(results.length, Math.max(0, firstVisible - overscan));
  const windowEnd = Math.min(results.length, firstVisible + Math.ceil((position?.maxHeight ?? 0) / rowHeight) + overscan);
  const activeInWindow = activeIndex >= windowStart && activeIndex < windowEnd;
  const draftActive = showDraft && activeIndex === results.length;
  const optionID = (index: number) => `${id}-option-${index}`;

  function close() {
    setOpen(false);
    setActiveIndex(-1);
    setScrollTop(0);
  }
  function choose(next: string) {
    onValueChange(next);
    close();
    input.current?.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    if (!expanded) return;
    function place() {
      const anchor = input.current?.getBoundingClientRect();
      if (!anchor) return;
      const viewport = window.visualViewport;
      const leftEdge = viewport?.offsetLeft || 0;
      const topEdge = viewport?.offsetTop || 0;
      const width = viewport?.width || innerWidth;
      const height = viewport?.height || innerHeight;
      const below = topEdge + height - anchor.bottom - 8;
      const upperAnchor = root.current?.getBoundingClientRect().top ?? anchor.top;
      const above = upperAnchor - topEdge - 8;
      const downward = below >= 160 || below >= above;
      const maxHeight = Math.max(48, Math.min(280, downward ? below : above));
      const popupWidth = Math.min(anchor.width, width - 16);
      setPosition({
        left: Math.max(leftEdge + 8, Math.min(anchor.left, leftEdge + width - popupWidth - 8)),
        top: downward ? anchor.bottom + 4 : upperAnchor - 4,
        width: popupWidth, maxHeight, transform: downward ? "none" : "translateY(-100%)",
      });
    }
    const placeOnScroll = (event: Event) => {
      if (event.target instanceof Node && popup?.contains(event.target)) return;
      place();
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", placeOnScroll, true);
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", placeOnScroll, true);
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", place);
    };
  }, [expanded, popup]);

  useEffect(() => {
    if (!expanded) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target) && !popup?.contains(event.target)) close();
    };
    // 在 Radix 的 document 捕获监听前消费 Escape。
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || !(event.target instanceof Node)) return;
      if (event.target !== input.current && !popup?.contains(event.target)) return;
      event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation(); close();
    };
    document.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", escape, true);
    };
  }, [expanded, popup]);

  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0;
    setScrollTop(0);
    setActiveIndex(-1);
  }, [results]);

  useLayoutEffect(() => {
    const scroller = viewport.current;
    if (!showPopup || !scroller || activeIndex < 0 || activeIndex >= results.length) return;
    const rowTop = activeIndex * rowHeight;
    if (rowTop < scroller.scrollTop) scroller.scrollTop = rowTop;
    else if (rowTop + rowHeight > scroller.scrollTop + scroller.clientHeight) {
      scroller.scrollTop = rowTop + rowHeight - scroller.clientHeight;
    }
    setScrollTop(scroller.scrollTop);
  }, [showPopup, activeIndex, results.length, position?.maxHeight]);

  return <div ref={root}>
    <div className={styles.filters} role="group" aria-label={labels.category}>
      {categories.map(item => <button type="button" key={item} aria-pressed={item === category}
        disabled={disabled || readOnly} onClick={() => {
          setCategory(item);
          input.current?.focus({ preventScroll: true });
          setOpen(true);
        }}>{labels[item]}</button>)}
    </div>
    <div className={styles.root}>
      <Search className={styles.search} size={16} aria-hidden="true" />
      <input {...inputProps} ref={input} value={draft} disabled={disabled} readOnly={readOnly}
        className={cn("input", styles.input, className)} autoComplete="off"
        role="combobox" aria-autocomplete="list" aria-expanded={expanded}
        aria-controls={showPopup ? listID : undefined}
        aria-activedescendant={showPopup && (activeInWindow || draftActive) ? optionID(activeIndex) : undefined}
        onChange={event => { onDraftChange(event.target.value); setActiveIndex(-1); setOpen(true); }}
        onFocus={event => { onFocus?.(event); if (!event.defaultPrevented) setOpen(true); }}
        onBlur={event => { onBlur?.(event); if (!popup?.contains(event.relatedTarget)) close(); }}
        onClick={event => { onClick?.(event); if (!event.defaultPrevented) setOpen(true); }}
        onKeyDown={event => {
          onKeyDown?.(event);
          if (event.defaultPrevented || disabled || readOnly || event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape" && expanded) {
            event.preventDefault(); event.stopPropagation(); event.nativeEvent.stopImmediatePropagation(); close();
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault(); setOpen(true);
            if (!count) return;
            const current = expanded && activeIndex < count ? activeIndex : -1;
            const next = event.key === "ArrowDown"
              ? (current + 1) % count
              : current < 0 ? count - 1 : (current - 1 + count) % count;
            setActiveIndex(next);
          } else if (expanded && activeIndex >= 0 && (event.key === "Home" || event.key === "End")) {
            event.preventDefault(); setActiveIndex(event.key === "Home" ? 0 : count - 1);
          } else if (event.key === "Enter" && expanded) {
            event.preventDefault();
            const selected = results[activeIndex];
            if (selected) choose(selected.value);
            else if (showDraft) choose(draft);
            else close();
          } else if (event.key === "Tab") close();
        }} />
      {!readOnly && <ChevronDown className={styles.chevron} size={15} aria-hidden="true" />}
    </div>
    {showPopup && createPortal(<div ref={setPopup} className={styles.popup} style={position}
      onMouseDown={event => {
        if (event.target instanceof Element && event.target.closest("button")) event.preventDefault();
      }}>
      {loading ? <div role="status" className={styles.loading}>
        <span className="sr-only">{labels.loading}</span>
        <span className={styles.skeleton} aria-hidden="true" /><span className={styles.skeleton} aria-hidden="true" />
      </div> : (error || !results.length) && <p role="status" className={styles.message}>{error ? labels.error : labels.empty}</p>}
      <div id={listID} role="listbox" className={styles.list} aria-label={inputProps["aria-label"]} aria-busy={loading && !showDraft}>
        <div ref={viewport} className={styles.viewport} onScroll={event => setScrollTop(event.currentTarget.scrollTop)}>
          <div className={styles.track} style={{ height: results.length * rowHeight }}>
            <div className={styles.window} style={{ top: windowStart * rowHeight }}>
              {results.slice(windowStart, windowEnd).map((option, offset) => {
                const index = windowStart + offset;
                const Icon = option.kind === "branch" ? GitBranch : Tag;
                return <button type="button" role="option" tabIndex={-1}
                  id={optionID(index)} key={option.value} aria-selected={option.value === value}
                  aria-posinset={index + 1} aria-setsize={count} style={{ height: rowHeight }}
                  title={option.value} className={styles.option} data-value={option.value}
                  data-active={activeIndex === index || undefined} onClick={() => choose(option.value)}>
                  <span className={styles.copy}><Icon size={15} aria-hidden="true" /><span>{option.label}</span></span>
                  <span className={styles.kind}>{option.value === defaultRef ? labels.defaultBranch : labels[option.kind]}</span>
                  {option.value === value && <Check size={14} aria-hidden="true" />}
                </button>;
              })}
            </div>
          </div>
        </div>
        {showDraft && <div className={styles.manual}>
          <button id={optionID(results.length)} type="button" role="option" tabIndex={-1}
            aria-selected={false} aria-posinset={count} aria-setsize={count} style={{ height: rowHeight }}
            className={styles.option} data-active={draftActive || undefined} onClick={() => choose(draft)}>
            <span className={styles.kind}>{labels.useDraft}</span>
            <span className={styles.draft} title={draft}>{draft}</span>
          </button>
        </div>}
      </div>
    </div>, document.body)}
  </div>;
}
