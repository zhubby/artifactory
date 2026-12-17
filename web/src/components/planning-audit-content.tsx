/**
 * [INPUT]: 依赖审计阅读投影、会话末页状态、已保存文本、agent-reading 的表头定位、浏览器选区和尺寸观察、双语署名、共享弹窗、剪贴板与统一通知。
 * [OUTPUT]: 行内引文和草稿紧凑入口共用原文弹窗。单独引用文件路径时保留末尾文件名。复制当前引文正文。仅草稿可保留选段或恢复原引文。关闭后返回原入口。提供回答摘要与提问描述锚点。按缩进保留步骤、子项和续行。长清单独立收放子项。查找只展开命中的清单。可见表格按对话栏位置移动原表头。宽表溢出时提供方向键逐列浏览。跨页保留完整代码。对话中的独立路径、引文原文和文件标题共用目录换行位置。动作失败时先显示已记录的原因，再展示文件和其余字段。
 * [POS]: 审计详情阅读层；不执行 HTML，不请求或改写源码。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight, Copy, Quote } from "lucide-react";
import { Modal } from "@/components/ui/dialog";
import { useUI } from "@/components/providers";
import en from "@/messages/en.json";
import zh from "@/messages/zh-CN.json";
import { CopyButton, Status } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Tabs } from "@/components/ui/tabs";
import { auditObject, auditSubject, type AuditEntry } from "@/lib/planning-audit";
import { followTableHeader } from "@/lib/agent-reading";
import { asError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import { bytes } from "@/lib/utils";
import { auditIssue, type AuditAction } from "@/lib/planning-audit-history";

function mark(value: string, highlight?: string) {
  if (!highlight) return value;
  const start = value.toLowerCase().indexOf(highlight);
  if (start < 0) return value;
  const end = start + highlight.length;
  return <>{value.slice(0, start)}<mark>{value.slice(start, end)}</mark>{value.slice(end)}</>;
}

export function AuditInline({ text: value, highlight }: { text: string; highlight?: string }) {
  return value.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g).map((part, index) => part.startsWith("`") && part.endsWith("`")
    ? <code key={index}>{mark(part.slice(1, -1), highlight)}</code> : part.startsWith("**") && part.endsWith("**")
      ? <strong key={index}>{mark(part.slice(2, -2), highlight)}</strong> : <Fragment key={index}>{mark(part, highlight)}</Fragment>);
}

// 仅独立文件路径优先显示末尾。行内代码允许首个分隔符后出现空格。
function standalonePath(text: string) {
  const code = text.match(/^`([^`\r\n]+)`$/)?.[1];
  const path = code ?? text;
  if (path.includes("//") || /[?#`*<>，。；：]/.test(path)) return;
  if (!code && /\s/.test(path)) return;
  if (/^(?:[a-z]:)?[^\s:\\/]*[\\/]/i.test(path) && /\.[a-z0-9_+-]{1,16}$/i.test(path)) return path;
}

// 行尾只够放下目录名时，允许分隔符移到下一行。选段仍读取连续的原文。
function breakablePath(path: string) {
  return path.split(/(?=[/\\])|(?<=[/\\])/).map((part, index) =>
    <Fragment key={index}>{index > 0 && <wbr />}{part}</Fragment>);
}

export function QuotePreview({ author, text, disabled, compact, original, onExcerpt }: {
  author: string; text: string; disabled?: boolean; compact?: boolean;
  original?: string; onExcerpt?: (text: string) => void;
}) {
  const { t } = useUI();
  const [open, setOpen] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const [excerpt, setExcerpt] = useState("");
  const editable = open && !!onExcerpt && !disabled;
  useLayoutEffect(() => {
    if (!editable) return;
    // 只取弹窗正文内的选区。Range 保留原文换行，避开署名和操作文字。
    const read = () => {
      const selection = window.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
      const value = range && body.current?.contains(range.commonAncestorContainer) ? range.toString() : "";
      setExcerpt(value.trim() && value !== text ? value : "");
    };
    document.addEventListener("selectionchange", read);
    return () => document.removeEventListener("selectionchange", read);
  }, [editable, text]);
  const replacement = excerpt || original;
  const path = standalonePath(text);
  const label = t("ai.reviewQuote");
  const trigger = {
    disabled, title: label, "aria-haspopup": "dialog", "aria-label": label + " · " + author,
    "aria-description": path,
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      event.currentTarget.focus({ preventScroll: true });
      setExcerpt("");
      setOpen(true);
    },
  } as const;
  return <>
    {compact ? <Button type="button" size="sm" variant="ghost" className="agent-draft-review" {...trigger}>
      <Quote aria-hidden="true" />{label}
    </Button> : <blockquote className="agent-quote-preview">
      <button type="button" {...trigger}>
        <strong>{author}</strong>
        {path ? <span className="record-line" dir="rtl"><bdi dir="ltr"><AuditInline text={text} /></bdi></span>
          : <span className="record-line"><AuditInline text={text} /></span>}
        <ChevronRight size={14} aria-hidden="true" />
      </button>
    </blockquote>}
    <Modal open={open} onOpenChange={setOpen} description={author} size="wizard"
      title={<><Quote size={16} aria-hidden="true" /><span className="max-sm:sr-only">{label}</span></>}
      navigation={<div className="agent-quote-copy">
        {editable && replacement && <Button type="button" variant="secondary" size="sm" className="agent-excerpt"
          onMouseDown={event => event.preventDefault()} onClick={() => {
            onExcerpt(replacement);
            setOpen(false);
          }}>{t(excerpt ? "ai.keepExcerpt" : "ai.restoreQuote")}</Button>}
        <CopyButton value={text} label={t("common.copy")} />
      </div>}>
      <div ref={body} tabIndex={0} className="agent-review-text whitespace-pre-wrap [overflow-wrap:anywhere]">
        {path ? breakablePath(text) : text}
      </div>
    </Modal>
  </>;
}

// 已保存的引用沿用发送时的语言。普通 Markdown 引用保留原排版。
const quoteAuthors = new Set([zh.ai, en.ai].flatMap(ai => [ai.agent, ai.goal, ai.userMessage, ai.supplement]));

// 只识别回答框生成的署名、逐行引用和空行。查找与复制仍读取完整正文。
function replyStart(lines: string[]) {
  if (!lines[0]?.startsWith("> ") || !quoteAuthors.has(lines[0].slice(2)) || !lines[1]?.startsWith("> ")) return 0;
  let index = 2;
  while (lines[index]?.startsWith("> ")) index++;
  return lines[index] === "" && lines.slice(index + 1).some(line => line.trim()) ? index + 1 : 0;
}

export function replyExcerpt(text: string) {
  if (!text.startsWith("> ")) return text;
  const lines = text.split("\n");
  return lines.slice(replyStart(lines)).join("\n");
}

const listMarker = /^([ \t]*)(?:(\d{1,9})[.)]|[-*])\s+/;
const headingMarker = /^#{1,6}\s+/;
const pageSize = 16000;
const closingFence = /^\s*```\s*$/;

type Outline = {
  start?: number;
  items: { text: string; children: Outline[] }[];
};

function indentWidth(prefix: string) {
  return prefix.replaceAll("\t", "    ").length;
}

// 缩进加深时把下一组挂到上一项。同级切换编号和项目符号时另起一组。
function readOutline(lines: string[], from: number) {
  const first = listMarker.exec(lines[from])!;
  const indent = indentWidth(first[1]);
  const list: Outline = { start: first[2] === undefined ? undefined : Number(first[2]), items: [] };
  let index = from;
  let count = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { index++; continue; }
    const marker = listMarker.exec(line);
    if (!marker) {
      const item = list.items.at(-1);
      const content = line.trimStart();
      if (!item || item.children.length || !lines[index - 1]?.trim() || indentWidth(line.slice(0, line.length - content.length)) <= indent ||
        /^(?:```|>|#{1,6}\s)/.test(content) || tableHeader(lines, index)) break;
      item.text += "\n" + content;
      index++;
      continue;
    }
    const depth = indentWidth(marker[1]);
    if (depth < indent) break;
    if (depth > indent) {
      const child = readOutline(lines, index);
      list.items.at(-1)!.children.push(child.list);
      count += child.count;
      index = child.index;
    } else {
      if (!!marker[2] !== !!first[2]) break;
      list.items.push({ text: line.slice(marker[0].length), children: [] });
      count++;
      index++;
    }
  }
  return { list, index, count };
}

function matchesOutline(list: Outline, query: string): boolean {
  return list.items.some(item => item.text.toLowerCase().includes(query) || item.children.some(child => matchesOutline(child, query)));
}

function ChatOutline({ list, title, count, highlight, saved }: {
  list: Outline; title?: string; count: number; highlight?: string; saved: boolean;
}) {
  const { t } = useUI();
  const [collapsed, setCollapsed] = useState(false);
  const details = count - list.items.length;
  const canFold = saved && details >= 4;
  // 只临时展开命中子项的清单。保留同一消息中其它清单的阅读位置。
  const revealing = highlight && list.items.some(item => item.children.some(child => matchesOutline(child, highlight)));
  const folded = canFold && collapsed && !revealing;
  function render(group: Outline, tail = true): ReactNode {
    const Tag = group.start === undefined ? "ul" : "ol";
    return <Tag start={group.start}>{group.items.map((item, index) => {
      const last = tail && index === group.items.length - 1;
      return <li key={index} data-list-end={last && !item.children.length ? "" : undefined}>
        <AuditInline text={item.text} highlight={highlight} />
        {!folded && item.children.map((child, i) =>
          <Fragment key={i}>{render(child, last && i === item.children.length - 1)}</Fragment>)}
      </li>;
    })}</Tag>;
  }
  const heading = title && <h4><AuditInline text={title} highlight={highlight} /></h4>;
  return <>
    {canFold && !revealing ? <div className="agent-outline-title">
      {heading}
      <Button type="button" size="sm" variant="ghost" aria-expanded={!folded} onClick={() => setCollapsed(!folded)}>
        {folded ? t("ai.showSubitems", { count: details }) : t("ai.hideSubitems")}
        <ChevronRight aria-hidden="true" />
      </Button>
    </div> : heading}
    {render(list)}
  </>;
}

// 与行内代码共用单反引号边界。转义竖线和代码中的竖线都属于当前单元格。
function tableCells(line: string) {
  const cells = [""];
  for (const part of line.trim().split(/(`[^`]+`|\\.|\|)/)) {
    if (part === "|") cells.push("");
    else cells[cells.length - 1] += part.replace(/\\\|/g, "|");
  }
  if (!cells[0]) cells.shift();
  if (!cells.at(-1)) cells.pop();
  return cells.map(cell => cell.trim());
}

function tableHeader(lines: string[], index: number) {
  const divider = lines[index + 1];
  if (!divider?.includes("|") || !/^[\s:|-]+$/.test(divider) || !lines[index].includes("|")) return;
  const markers = tableCells(divider);
  if (markers.length < 2 || !markers.every(cell => /^:?-+:?$/.test(cell))) return;
  const headers = tableCells(lines[index]);
  if (headers.length !== markers.length || headers.some(cell => !cell)) return;
  const first = lines[index + 2];
  if (!first?.includes("|") || /^\s*```/.test(first) || tableCells(first).length !== headers.length) return;
  return headers.map((label, i) => {
    const marker = markers[i];
    const align = marker.endsWith(":") ? (marker.startsWith(":") ? "center" : "right") : "left";
    return { label, align } as const;
  });
}

function ChatTable({ columns, rows, highlight }: {
  columns: NonNullable<ReturnType<typeof tableHeader>>; rows: string[][]; highlight?: string;
}) {
  const pane = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  useLayoutEffect(() => {
    const node = pane.current;
    if (!node) return;
    const table = node.querySelector("table")!;
    const measure = () => setOverflow(node.scrollWidth > node.clientWidth + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observer.observe(table);
    const stop = followTableHeader(table);
    return () => {
      observer.disconnect();
      stop?.();
    };
  }, []);
  return <div ref={pane} className="agent-table table-scroll" tabIndex={overflow ? 0 : undefined}
    role={overflow ? "region" : undefined} aria-label={overflow ? columns.map(col => col.label).join(" · ") : undefined}
    onKeyDown={event => {
      if (!overflow || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      event.preventDefault();
      const node = event.currentTarget;
      node.scrollLeft += (event.key === "ArrowRight" ? 1 : -1) * node.scrollWidth / columns.length;
    }}>
    <table style={{ minWidth: `calc(${columns.length} * var(--agent-column))` }}>
      <thead><tr>{columns.map(({ label, align }, index) =>
        <th key={index} scope="col" style={{ textAlign: align }}><AuditInline text={label} highlight={highlight} /></th>)}</tr></thead>
      <tbody>{rows.map((row, index) => <tr key={index}>{row.map((cell, i) =>
        <td key={i} style={{ textAlign: columns[i].align }}><AuditInline text={cell} highlight={highlight} /></td>)}</tr>)}</tbody>
    </table>
  </div>;
}

// 已保存的代码只占一个折叠块。若分页落在代码内，保留结束围栏和后面的正文。
function chatPageEnd(text: string, limit: number) {
  if (text.length <= limit) return text.length;
  let opening: number | undefined;
  for (const fence of text.matchAll(/^[ \t]*```[^\n]*/gm)) {
    if (opening === undefined) {
      if (fence.index >= limit) break;
      opening = fence.index;
    } else if (closingFence.test(fence[0])) {
      const end = fence.index + fence[0].length;
      if (end > limit) limit += end - opening;
      opening = undefined;
    }
  }
  return limit;
}

function ChatSnippet({ lines, language, copyable, highlight }: {
  lines: string[]; language?: string; copyable: boolean; highlight?: string;
}) {
  const { t } = useUI();
  const snippet = lines.join("\n");
  const copy = copyable && snippet.trim() && <CopyButton value={snippet} label={t("ai.copyCode")} />;
  const block = <pre><code>{mark(snippet, highlight)}</code></pre>;
  if (lines.length <= 8 && snippet.length <= 480) {
    return <div className="agent-snippet">
      {(language || copy) && <div>{language && <span>{language}</span>}{copy}</div>}
      {block}
    </div>;
  }
  return <div className="agent-snippet agent-code-fold">
    <details>
      <summary>
        <span className="agent-code-title">
          <ChevronRight size={14} aria-hidden="true" />
          {language && <span className="record-line">{language}</span>}
          <span>{t("ai.codeLines", { count: lines.length })}</span>
        </span>
        <code className="agent-code-sample" aria-hidden="true">{lines.slice(0, 3).join("\n")}</code>
      </summary>
      {block}
    </details>
    {copy && <div>{copy}</div>}
  </div>;
}

export function AuditDocument({ id, text, code = false, offset = 0, highlight, chat }: {
  id?: string;
  text: string; code?: boolean; offset?: number; highlight?: string; chat?: boolean | "preview" | "reply";
}) {
  const { t } = useUI();
  const [length, setLength] = useState(pageSize);
  const matchEnd = highlight ? text.toLowerCase().indexOf(highlight) + highlight.length : 0;
  if (matchEnd > length) setLength(Math.ceil(matchEnd / pageSize) * pageSize);
  const inline = (value: string) => {
    const path = chat && !highlight && standalonePath(value);
    if (!path) return <AuditInline text={value} highlight={highlight} />;
    return path === value ? breakablePath(path) : <code>{breakablePath(path)}</code>;
  };
  const visible = text.slice(0, chat ? chatPageEnd(text, length) : length);
  const lines = visible.split("\n");
  const nodes: ReactNode[] = [];
  if (code) nodes.push(<pre key="code" className="audit-source-code"><code>{lines.map((line, index) => <span className="audit-code-line" key={index}><span aria-hidden="true">{offset + index + 1}</span><span>{line || " "}</span></span>)}</code></pre>);
  else for (let index = 0; index < lines.length;) {
    const start = index, line = lines[index];
    if (!line.trim()) { index++; continue; }
    const heading = chat && headingMarker.exec(line);
    let listStart = index;
    if (heading) {
      listStart++;
      while (listStart < lines.length && !lines[listStart].trim()) listStart++;
    }
    const columns = chat && tableHeader(lines, index);
    if (/^\s*```/.test(line)) {
      const language = /^\s*```\s*([\w.+#-]{1,30})\s*$/.exec(line)?.[1];
      const content: string[] = []; index++;
      while (index < lines.length && !closingFence.test(lines[index])) content.push(lines[index++]);
      const closed = index < lines.length && (index < lines.length - 1 || visible.length === text.length || text[visible.length] === "\n");
      index++;
      nodes.push(chat
        ? <ChatSnippet key={start} lines={content} language={language} highlight={highlight} copyable={chat !== "preview" && closed} />
        : <pre key={start}><code>{mark(content.join("\n"), highlight)}</code></pre>);
    } else if (columns) {
      const rows: string[][] = [];
      index += 2;
      // 列数不符时交还正文。下一次预览补齐残行后再纳入表格。
      while (lines[index]?.includes("|") && !/^\s*```/.test(lines[index])) {
        const cells = tableCells(lines[index]);
        if (cells.length !== columns.length) break;
        rows.push(cells);
        index++;
      }
      nodes.push(<ChatTable key={start} columns={columns} rows={rows} highlight={highlight} />);
    } else if (chat && listMarker.test(lines[listStart] ?? "") && !tableHeader(lines, listStart)) {
      const outline = readOutline(lines, listStart);
      index = outline.index;
      nodes.push(<ChatOutline key={start} list={outline.list} count={outline.count} saved={chat === true}
        title={heading ? line.slice(heading[0].length) : undefined} highlight={highlight} />);
    } else if (chat && line.startsWith("> ")) {
      const quote: string[] = [];
      while (index < lines.length && lines[index].startsWith("> ")) quote.push(lines[index++].slice(2));
      // 回答开头的署名、逐行引文和空行对应 quotedMessage。查找命中引文时直接露出原句。
      const reply = chat === "reply" && start === 0 && replyStart(lines) > 0;
      const content = quote.join("\n");
      nodes.push(reply && !(highlight && content.toLowerCase().includes(highlight))
        ? <QuotePreview key={start} author={quote[0]} text={quote.slice(1).join("\n")} />
        : <blockquote key={start}>{inline(content)}</blockquote>);
    } else if (headingMarker.test(line)) {
      nodes.push(<h4 key={start}>{inline(line.replace(headingMarker, ""))}</h4>); index++;
    } else if (/^\s*[-*]\s/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*[-*]\s/.test(lines[index])) items.push(lines[index++].replace(/^\s*[-*]\s+/, ""));
      nodes.push(<ul key={start}>{items.map((item, i) => <li key={i}>{inline(item)}</li>)}</ul>);
    } else {
      const paragraph: string[] = [line]; index++;
      while (index < lines.length && lines[index].trim() && !/^\s*(?:```|#{1,6}\s|[-*]\s)/.test(lines[index])
        && !(chat && (listMarker.test(lines[index]) || lines[index].startsWith("> ") || tableHeader(lines, index)))) paragraph.push(lines[index++]);
      nodes.push(<p key={start}>{inline(paragraph.join("\n"))}</p>);
    }
  }
  const preview = chat === "preview";
  return <div id={id} className="audit-document" aria-busy={preview || undefined}
    aria-label={preview ? t("ai.responding") : undefined} role={preview ? "group" : undefined}>
    {nodes}
    {text.length > visible.length && <Button variant="ghost" size="sm"
      onClick={() => setLength(visible.length + pageSize)}>{t("audit.moreContent")}</Button>}
  </div>;
}

const fieldKeys = new Set(["goal", "ref", "commit", "path", "offset", "limit", "query", "target", "summary", "recipe", "targets", "steps", "name", "run", "os", "arch", "platforms", "dockerfile", "context", "pool", "error", "accepted", "plan_revision_id", "question", "choices", "reason", "evidence", "source_manifest", "target_requirements", "parameters"]);
function fieldName(key: string, t: ReturnType<typeof useUI>["t"]) { return fieldKeys.has(key) ? t(`audit.fields.${key}`) : key; }

export function AuditValue({ value, depth = 0 }: { value: unknown; depth?: number }) {
  const { t } = useUI();
  if (typeof value === "string") return <AuditDocument text={value} />;
  if (value === null || value === undefined) return <span className="audit-muted">{t("audit.emptyValue")}</span>;
  if (typeof value !== "object") return <span>{String(value)}</span>;
  if (depth >= 5) return <pre>{JSON.stringify(value, null, 2)}</pre>;
  if (Array.isArray(value)) return <div className="audit-values">{value.slice(0, 100).map((item, index) => <div key={index}><AuditValue value={item} depth={depth + 1} /></div>)}{value.length > 100 && <p className="audit-muted">{t("audit.largeValue")}</p>}{!value.length && <span className="audit-muted">{t("audit.emptyValue")}</span>}</div>;
  const object = auditObject(value)!;
  if (typeof object.path === "string" && typeof object.content === "string") {
    const markdown = /\.(?:md|markdown)$/i.test(object.path);
    return <div className="audit-file">
      <div className="audit-file-bar">
        <code>{breakablePath(object.path)}</code>
        {typeof object.offset === "number" && <span>{t("audit.lineFrom", { line: object.offset + 1 })}</span>}
      </div>
      <AuditDocument text={object.content} code={!markdown} offset={typeof object.offset === "number" ? object.offset : 0} />
      {object.truncated === true && <p className="audit-muted">{t("audit.sourceTruncated")}</p>}
    </div>;
  }
  if (Array.isArray(object.files)) return <><div className="audit-table-wrap record-table" tabIndex={0} role="region" aria-label={t("audit.fileList")}><table><caption>{t("audit.fileList")}</caption><thead><tr><th>{t("audit.fields.path")}</th><th>{t("audit.size")}</th></tr></thead><tbody>{object.files.slice(0, 200).map((file, index) => {
    const row = auditObject(file);
    const path = String(row?.path ?? "");
    return <tr key={index}><td title={path}><code>{path}</code></td><td>{typeof row?.size === "number" ? bytes(row.size) : "—"}</td></tr>;
  })}</tbody></table></div>{object.files.length > 200 && <p className="audit-muted">{t("audit.largeValue")}</p>}{object.next_offset != null && <p className="audit-muted">{t("audit.sourceTruncated")}</p>}</>;
  if (Array.isArray(object.matches)) return <><ul className="audit-search-results">{object.matches.slice(0, 200).map((match, index) => {
    const row = auditObject(match);
    return <li key={index}><code>{String(row?.path ?? "")}:{String(row?.line ?? "")}</code><pre>{String(row?.text ?? "")}</pre></li>;
  })}</ul>{!object.matches.length && <p>{t("audit.noMatches")}</p>}{object.matches.length > 200 && <p className="audit-muted">{t("audit.largeValue")}</p>}{object.truncated === true && <p className="audit-muted">{t("audit.searchTruncated")}</p>}</>;
  if (Array.isArray(object.logs)) return <div className="audit-values">{object.logs.slice(0, 100).map((log, index) => {
    const row = auditObject(log);
    return <div key={index}>{typeof row?.content === "string" ? <><div className="audit-file-bar"><code>{String(row.step ?? "")}</code></div><AuditDocument text={row.content} code /></> : <AuditValue value={log} depth={depth + 1} />}</div>;
  })}{object.logs.length > 100 && <p className="audit-muted">{t("audit.largeValue")}</p>}</div>;
  const fields = Object.entries(object);
  return <dl className="audit-fields">{fields.slice(0, 100).map(([key, item]) => <div key={key}><dt>{fieldName(key, t)}</dt><dd><AuditValue value={item} depth={depth + 1} /></dd></div>)}{fields.length > 100 && <div><dd>{t("audit.largeValue")}</dd></div>}</dl>;
}

function AuditContext({ value }: { value: unknown }) {
  const { t } = useUI();
  const context = auditObject(value);
  if (!context) return <AuditValue value={value} />;
  const primaryKeys = ["goal", "ref", "commit", "target_requirements"];
  const primary = Object.fromEntries(primaryKeys.filter(key => context[key] !== undefined).map(key => [key, context[key]]));
  const extra = Object.fromEntries(Object.entries(context).filter(([key]) => !primaryKeys.includes(key)));
  return <><div className="audit-context-primary"><AuditValue value={primary} /></div>{Object.keys(extra).length > 0 && <details className="audit-context-extra"><summary>{t("audit.moreContext")}</summary><AuditValue value={extra} /></details>}</>;
}

export function auditTitle(entry: AuditEntry, t: ReturnType<typeof useUI>["t"]) {
  const tools = new Set(["read_file", "list_tree", "search_source", "git_metadata", "read_logs", "node_capabilities", "query_nodes", "get_node", "submit_plan", "submit_placements", "request_input"]);
  return entry.name ? tools.has(entry.name) ? t(`audit.tools.${entry.name}`) : entry.name : t(`audit.kinds.${entry.kind}`);
}

export function AuditOutcome({ entry }: { entry: AuditAction }) {
  const { t } = useUI();
  if (entry.outcome) {
    return <Status small value={entry.outcome} label={t(`audit.outcomes.${entry.outcome}`)} />;
  }
  if (auditIssue(entry) === "unlinked") return <Status small value="missing" label={t("audit.missingResult")} />;
  if (entry.historyEnd === "unread" && ["partial", "tool", "proposal"].includes(entry.kind)) {
    return <Status small value="waiting" label={t("audit.unreadResult")} />;
  }
  if (entry.kind === "partial") return <Status small value="partial" label={t("audit.kinds.partial")} />;
  if (entry.kind === "tool" || entry.kind === "proposal") {
    const terminal = entry.historyEnd === "settled";
    return <Status small value={terminal ? "missing" : "waiting"} label={t(terminal ? "audit.missingResult" : "audit.waitingResult")} />;
  }
  return null;
}

// 文件、日志和搜索结果有专用视图。先提取错误，避免这些视图遮住同一回执里的失败原因。
function ActionResult({ entry }: { entry: AuditAction }) {
  if (entry.kind === "context") return <AuditContext value={entry.result} />;
  const result = auditObject(entry.result);
  if (!result || auditIssue(entry) !== "failure") return <AuditValue value={entry.result} />;
  const key = result.error ? "error" : "reason";
  const detail = result[key];
  if (!detail) return <AuditValue value={result} />;
  const rest = { ...result };
  delete rest[key];
  // 拒绝状态已由平台回执标明。原文和复制内容始终保留全部字段。
  if (entry.outcome === "rejected" && rest.accepted === false) delete rest.accepted;
  return <div className="audit-failure-result">
    <AuditValue value={detail} />
    {!!Object.keys(rest).length && <AuditValue value={rest} />}
  </div>;
}

export function AuditInspector({ entry, tab, setTab, inDialog }: {
  entry: AuditAction;
  inDialog?: boolean;
  tab: string;
  setTab: (value: string) => void;
}) {
  const { session } = entry;
  const issue = auditIssue(entry);
  const file = auditObject(entry.result);
  const subject = (issue || inDialog) && (entry.kind === "tool" || entry.kind === "proposal") && auditSubject(entry);
  const showsPath = file?.path === subject && typeof file?.content === "string";
  const { t, date } = useUI();
  const [copying, setCopying] = useState(false);
  const copy = async () => {
    setCopying(true);
    try {
      await navigator.clipboard.writeText(JSON.stringify(entry.records, null, 2));
      notify.success(t("common.copied"));
    } catch (error) {
      notify.error(asError(error));
    } finally {
      setCopying(false);
    }
  };
  return <section className="audit-inspector" role="region" aria-label={t("audit.detail")}>
    <header>
      <div>
        {!inDialog && <h3>{auditTitle(entry, t)}</h3>}
        <div className="audit-detail-meta">
          <time dateTime={entry.records[0].created_at}>{date(entry.records[0].created_at)}</time>
          {entry.durationMs !== undefined && <span>{entry.durationMs} ms</span>}
          <AuditOutcome entry={entry} />
        </div>
      </div>
      <Button type="button" variant="ghost" size={inDialog ? "icon" : "sm"} disabled={copying} aria-busy={copying}
        title={`${t("common.copy")} · ${t("audit.raw")}`} onClick={() => void copy()}>
        <Copy aria-hidden="true" />
        {inDialog ? <span className="sr-only">{t("ai.copyRecords")}</span> : t("common.copy")}
      </Button>
    </header>
    {subject && !showsPath && tab === "result" && <code className="audit-issue-subject">{subject}</code>}
    <Tabs value={tab} onChange={setTab} label={t("audit.detailTabs")} items={[
      { value: "result", label: t(inDialog ? "ai.actionResult" : "audit.readable") },
      { value: "arguments", label: t("audit.arguments") },
      { value: "raw", label: t(inDialog ? "ai.actionRaw" : "audit.raw") },
    ]}>{value => <div className="audit-detail-body">
      {value === "raw" ? <pre className="audit-raw">{JSON.stringify(entry.records, null, 2)}</pre>
        : value === "arguments" ? entry.arguments !== undefined ? <AuditValue value={entry.arguments} /> : <p className="audit-muted">{t("audit.noArguments")}</p>
          : issue === "unlinked" ? <p className="audit-muted">{t("audit.unlinkedResult")}</p>
          : issue === "incomplete" ? <p className="audit-muted">{t(entry.kind === "partial" ? "audit.partialEnd" : "audit.missingEnd")}</p>
          : entry.kind === "partial" ? <p className="audit-muted">{t("audit.partialHint")}</p>
            : entry.result !== undefined ? <ActionResult entry={entry} />
              : entry.text ? <AuditDocument text={entry.text} /> : <p className="audit-muted">{t(entry.kind === "assistant" ? "audit.noPublicText" : "audit.noResult")}</p>}
    </div>}</Tabs>
    <details className="audit-technical">
      <summary>{t("audit.technical")}</summary>
      <dl>
        {entry.name && <div><dt>{t("audit.fields.name")}</dt><dd><code>{entry.name}</code></dd></div>}
        <div><dt>{t("audit.recordSequences")}</dt><dd>{entry.records.map(record => record.sequence).join(", ")}</dd></div>
        {entry.callId && <div><dt>{t("audit.callId")}</dt><dd><code>{entry.callId}</code></dd></div>}
      </dl>
      <h4 className="mb-2 font-medium">{t("audit.sessionTechnical")}</h4>
      <dl>
        <div><dt>Run ID</dt><dd><code>{session.run_id}</code> · {t("ai.generation", { generation: session.generation })}</dd></div>
        <div><dt>Pod UID</dt><dd><code>{session.pod_uid}</code></dd></div>
        {session.model && <div><dt>{t("ai.model")}</dt><dd><code>{session.model}</code></dd></div>}
        {session.source_digest && <div><dt>{t("audit.sourceDigest")}</dt><dd><code>{session.source_digest}</code></dd></div>}
        <div><dt>{t("common.status")}</dt><dd><Status small value={session.status} /></dd></div>
      </dl>
    </details>
  </section>;
}
