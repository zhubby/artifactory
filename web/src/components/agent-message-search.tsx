/**
 * [INPUT]: 依赖已加载的正文、同轮问题、署名引文、成功读取的路径与详情入口、输入法按键判断、可见视口和共享紧凑弹窗。
 * [OUTPUT]: 消息和已读文件分别显示命中数。长标识符缩短命中前的摘要。同名文件优先显示区别目录。分行标出路径命中。按可见高度收放查找标题与快捷键提示。多轮对话按回答回顾问答。选词时忽略导航与引用快捷键。顶栏按消息身份逐条定位。点计数恢复原列表和当前项。文件详情关闭后返回查找。
 * [POS]: 查找只读已加载的记录。弹窗关闭后交给对话引用原文。超限时定位原消息。工具内容、未确认预览和未读页不进入搜索。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useCallback, useId, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { ArrowDown, ArrowUp, Bot, ChevronDown, ChevronUp, CircleHelp, CornerDownLeft, FileText, Pencil, Quote, Search, Target, UserRound, X } from "lucide-react";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import type { AgentMessage, useAgentInspection } from "@/components/agent-transcript";
import type { MessageHit } from "@/lib/agent-reading";
import { isCompositionKey } from "@/lib/utils";
import { AuditInline, replyExcerpt } from "@/components/planning-audit-content";

function excerpt(text: string, index: number, length: number) {
  // 短英文句子从行首显示。连续标识符只保留靠近命中的片段。
  const before = text.slice(Math.max(0, index - 28), index);
  const prefix = /[\w.-]{12}$/.test(before) ? 8 : index <= 28 && /^[ -~]*$/.test(before) ? 28 : 14;
  const start = Math.max(0, index - prefix);
  const end = index + length;
  return <>{start > 0 && "…"}
    <AuditInline text={text.slice(start, end + 100)} highlight={text.slice(index, end).toLowerCase()} />
    {text.length > end + 100 && "…"}</>;
}

function matchesFor(messages: AgentMessage[], needle: string, recap = false) {
  return messages.flatMap(message => {
    if (recap && message.role === "agent" && !message.questionId) return [];
    const index = needle ? message.text.toLowerCase().indexOf(needle) : 0;
    return index === -1 ? [] : [{ id: message.id, message, index }];
  }).reverse();
}

type SearchProps = {
  messages: AgentMessage[]; locate: (hit: MessageHit) => void;
  quote?: (message: AgentMessage) => boolean;
  fileSearch: ReturnType<typeof useAgentInspection>["fileSearch"];
};

export function AgentMatchNavigation({ hit, ...search }: SearchProps & { hit: MessageHit }) {
  const { t } = useUI();
  const { messages, locate } = search;
  if ((hit.query === undefined && !hit.recap) || hit.passage) return null;
  const matches = matchesFor(messages, hit.query?.toLowerCase() ?? "", hit.recap);
  const current = matches.findIndex(row => row.id === hit.id);
  if (current < 0) return null;
  const move = (step: number) => {
    const next = matches[(current + step + matches.length) % matches.length];
    locate({ ...hit, id: next.id });
  };
  const older = t(hit.recap ? "ai.earlierReply" : hit.query ? "ai.olderMatch" : "ai.olderMessage");
  const newer = t(hit.recap ? "ai.laterReply" : hit.query ? "ai.newerMatch" : "ai.newerMessage");
  const label = t(hit.recap ? "ai.recap" : hit.query ? "ai.findChat" : "ai.allMessages");
  return <div className="agent-matches" role="group" aria-label={label}
    onKeyDown={event => {
      // 弹窗通过 Portal 冒泡。方向键只在顶栏按钮上切换正文。
      if (matches.length < 2 || !event.currentTarget.contains(event.target as Node) || event.defaultPrevented ||
        isCompositionKey(event.nativeEvent) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      move(event.key === "ArrowUp" ? 1 : -1);
    }}>
    {matches.length > 1 && <Button type="button" size="icon" variant="ghost" aria-label={older} title={older}
      onClick={() => move(1)}><ChevronUp aria-hidden="true" /></Button>}
    <AgentMessageSearch {...search} resume={{ ...hit, index: current, total: matches.length }} />
    {matches.length > 1 && <Button type="button" size="icon" variant="ghost" aria-label={newer} title={newer}
      onClick={() => move(-1)}><ChevronDown aria-hidden="true" /></Button>}
  </div>;
}

function revealResult(list: HTMLDivElement | null, center = false) {
  list?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: center ? "center" : "nearest", behavior: "instant" });
}

function RecapRow({ message }: { message: AgentMessage }) {
  const { t } = useUI();
  const Icon = { goal: Target, user: UserRound, supplement: Pencil, agent: CircleHelp }[message.role];
  const caption = message.questionId ? "ai.currentQuestion" : message.role === "supplement" ? "ai.savedSupplement" : message.author;
  const answer = message.role === "supplement" || message.role === "user" ? replyExcerpt(message.text) : message.text;
  return <>
    <Icon size={16} aria-hidden="true" />
    <span>
      <strong className="record-line">{message.answeredQuestion
        ? <AuditInline text={message.answeredQuestion.text} /> : t(caption)}</strong>
      <span>{excerpt(answer, 0, 0)}</span>
    </span>
  </>;
}

function MessageRow({ message, index, length, sameAuthor }: {
  message: AgentMessage; index: number; length: number; sameAuthor: boolean;
}) {
  const { t } = useUI();
  const Icon = message.role === "agent" ? Bot : UserRound;
  return <>
    <Icon size={16} aria-hidden="true" />
    <span><strong className={sameAuthor ? "sr-only" : undefined}>{t(message.author)}</strong>
      <span>{excerpt(message.text, index, length)}</span></span>
  </>;
}

function pathKey(path: string) {
  return path.replaceAll("\\", "/").toLowerCase();
}

// 同名文件的末几级目录可能完全相同。只按完整目录比较，保留原路径的大小写和斜杠。
function sharedFolders(paths: { path: string }[]) {
  const folders = new Map<string, string[]>();
  const shared = new Map<string, number>();
  for (const { path } of paths) {
    const parts = path.split(/[\\/]/);
    const name = parts.pop()!;
    const previous = folders.get(name);
    if (!previous) {
      folders.set(name, parts);
      continue;
    }
    let size = 0;
    for (let i = 1; i <= Math.min(previous.length, parts.length) && previous.at(-i) === parts.at(-i); i++) {
      size += parts.at(-i)!.length + 1;
    }
    shared.set(name, Math.min(shared.get(name) ?? size, size));
  }
  return shared;
}

function FileRow({ path, needle, shared }: { path: string; needle: string; shared: Map<string, number> }) {
  const split = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1;
  const start = needle ? pathKey(path).indexOf(needle) : -1;
  const filename = path.slice(split);
  const common = shared.get(filename) ?? 0;
  // 两侧分别收短。目录保留命中前一级，文件名保留末尾的架构与扩展名。
  function tail(value: string) {
    return value && <span className="record-line" dir="rtl"><bdi dir="ltr">{value}</bdi></span>;
  }
  // 文件路径按字面显示。跨越目录和文件名的匹配在两行分别标出。
  function part(begin: number, end: number) {
    const left = Math.max(begin, start);
    const right = Math.min(end, start + needle.length);
    if (left < right) return <>
      {begin === split ? <span className="record-line">{path.slice(begin, left)}</span> : tail(path.slice(begin, left))}
      <mark className="record-line">{path.slice(left, right)}</mark>
      {begin === split ? tail(path.slice(right, end)) : <span className="record-line">{path.slice(right, end)}</span>}
    </>;
    if (begin === split) {
      const suffix = filename.match(/[-_.][a-z0-9]{1,12}(?:\.[a-z0-9]{1,8})?$/i)?.index;
      if (!suffix) return <span className="record-line">{filename}</span>;
      return <><span className="record-line">{filename.slice(0, suffix)}</span>{tail(filename.slice(suffix))}</>;
    }
    return <>{tail(path.slice(0, split - common))}{tail(path.slice(split - common, split))}</>;
  }
  return <>
    <FileText size={16} aria-hidden="true" />
    <span className="agent-match-path">
      <bdi dir="ltr">{part(split, path.length)}</bdi>
      {split > 0 && <span>{part(0, split)}</span>}
    </span>
  </>;
}

export function AgentMessageSearch({ messages, fileSearch, locate, quote, resume }: SearchProps & {
  resume?: MessageHit & { index: number; total: number };
}) {
  const { t } = useUI();
  const id = useId();
  const search = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const switching = useRef(false);
  const pending = useRef<{ hit: MessageHit; quoting: boolean } | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [current, setCurrent] = useState<string>();
  const [scope, setScope] = useState<"auto" | "messages" | "files">("auto");
  const [currentFile, setCurrentFile] = useState<string>();
  const needle = query.trim().toLowerCase();
  const canRecap = () => messages.filter(m => m.role === "user" || m.role === "supplement").length >= 2;
  const hasRecap = open && !needle && canRecap();
  const recap = hasRecap && scope === "auto";
  const texts = open && (scope !== "files" || needle) ? matchesFor(messages, needle, recap) : [];
  const pathNeedle = pathKey(needle);
  const paths = open ? fileSearch.reads.filter(file => !needle || pathKey(file.path).includes(pathNeedle)) : [];
  // 输入路径时优先显示命中的正文。只有路径命中时直接打开文件列表。
  const files = scope === "files" || (scope === "auto" && !texts.length && paths.length > 0);
  const folders = sharedFolders(files ? paths : []);
  const browse = messages.length > 0 && (hasRecap || files || paths.length > 0);
  const showCounts = browse && !!needle;
  const matches = files ? paths : texts;
  const canQuote = !!quote && !files && texts.length > 0;
  const active = files ? currentFile : current;
  const select = files ? setCurrentFile : setCurrent;
  const selected = Math.max(0, matches.findIndex(row => row.id === active));
  const sameAuthor = texts.length > 1 && texts.every(row => row.message.author === texts[0].message.author);
  const combined = fileSearch.reads.length > 0 && scope === "auto";
  const hint = t(scope === "files" ? "ai.findPath" : combined ? "ai.findLoadedOrPath" : "ai.findLoaded");
  const title = !resume ? t("ai.findChat") : resume.query
    ? t("ai.searchResults", { query: resume.query }) : t(resume.recap ? "ai.recap" : "ai.allMessages");
  // 输入法只缩小可见视口。查找框固定在上方，结果在自己的列表内滚动。
  const fit = useCallback((center: boolean) => {
    const viewport = window.visualViewport;
    const panel = results.current?.closest<HTMLElement>("[data-app-modal]");
    if (panel && viewport?.scale === 1) {
      panel.style.setProperty("--find-height", viewport.height + "px");
      panel.style.setProperty("--find-offset", viewport.offsetTop + "px");
      // 先收放标题，再按结果区的新高度露出选中项。
      panel.toggleAttribute("data-short-search", viewport.height < 508 + 24);
    }
    revealResult(results.current, center);
  }, []);
  const attach = useCallback((list: HTMLDivElement | null) => {
    results.current = list;
    if (list) fit(true);
  }, [fit]);
  useLayoutEffect(() => {
    if (!open) return;
    const viewport = window.visualViewport;
    const resize = () => fit(false);
    viewport?.addEventListener("resize", resize);
    viewport?.addEventListener("scroll", resize);
    return () => {
      viewport?.removeEventListener("resize", resize);
      viewport?.removeEventListener("scroll", resize);
    };
  }, [open, fit]);
  // 轮询在列表前端插入记录时，保持已选项可见。
  useLayoutEffect(() => {
    if (open) revealResult(results.current, switching.current);
    switching.current = false;
  }, [open, recap, files, matches.length, scope]);
  function changeQuery(value: string) {
    setQuery(value);
    setCurrent(undefined);
    setCurrentFile(undefined);
    const scroller = results.current?.parentElement;
    if (scroller) scroller.scrollTop = 0;
  }
  function browseScope(next: typeof scope) {
    if (next === scope) return search.current?.focus();
    // 问题和回答在回顾里共用一行。按同轮身份切换，重复提问也不串轮。
    const message = messages.find(item => item.id === current);
    if (next === "auto" && message?.role === "agent" && !message.questionId) {
      setCurrent(messages.find(item => item.answeredQuestion?.id === message.id)?.id);
    }
    switching.current = true;
    setScope(next);
    search.current?.focus();
  }
  // 正文和行尾按钮共用选中项。键盘滚动时，静止的指针不能抢走选中项。
  function pointAt(event: PointerEvent, rowId: string) {
    if (event.pointerType === "mouse" && (event.movementX || event.movementY)) select(rowId);
  }
  function pick(index: number, quoting = false) {
    const row = matches[index];
    if (!row) return;
    if ("path" in row) {
      setScope("files");
      setCurrentFile(row.id);
      if (search.current) fileSearch.inspect(row.id, search.current);
      return;
    }
    const hit = recap ? { id: row.id, recap: true } : { id: row.id, query: query.trim() };
    pending.current = { hit, quoting };
    setOpen(false);
  }
  return <>
    <Button type="button" variant="ghost" size={resume ? "sm" : "icon"} aria-haspopup="dialog"
      className={resume ? "agent-refine" : undefined} title={title} aria-label={title} onClick={event => {
        // WebKit 点按按钮时不自动聚焦。先让弹窗记住真实入口。
        event.currentTarget.focus({ preventScroll: true });
        setQuery(resume?.query ?? "");
        setCurrent(resume?.id);
        // 多轮对话才需要绕过默认回顾。其余对话继续自动匹配文件路径。
        setScope(!messages.length ? "files" : resume?.query === "" && canRecap() ? "messages" : "auto");
        setCurrentFile(undefined);
        setOpen(true);
      }}>
      <Search aria-hidden="true" />
      {resume && <>
        <span className="record-line">{resume.query || title}</span>
        <span role="status" aria-atomic="true">{resume.index + 1} / {resume.total}</span>
      </>}
    </Button>
    <Modal open={open} onOpenChange={setOpen} size="compact" initialFocus={search}
      title={<span className="command-heading">{t("ai.findChat")}
        <span className={showCounts ? "sr-only" : "command-scope"} role="status">
          {showCounts ? <>
            <span id={id + "-messages"}>{t("ai.messageCount", { count: texts.length })}</span>
            {" · "}
            <span id={id + "-files"}>{t("ai.fileCount", { count: paths.length })}</span>
          </> : t(files ? "ai.fileCount" : recap ? "redesign.results" : "ai.messageCount", { count: matches.length })}
        </span>
      </span>}
      description={hint}
      onCloseAutoFocus={() => {
        const action = pending.current;
        pending.current = null;
        if (!action) return;
        // 关闭弹窗后再聚焦草稿。按消息身份取全文，回顾摘要不参与提交。
        const message = messages.find(item => item.id === action.hit.id);
        if (!message) return;
        if (!action.quoting || !quote?.(message)) locate(action.hit);
      }}
      footer={matches.length > 0 && <div className="command-keys">
        <span><kbd><ArrowUp aria-hidden="true" /><ArrowDown aria-hidden="true" /></kbd>{t("redesign.commandSelect")}</span>
        <span><kbd><CornerDownLeft aria-hidden="true" />Enter</kbd>{t(files ? "ai.openFile" : "ai.locateMessage")}</span>
        {canQuote && <span><kbd>⇧ Enter</kbd>{t("ai.quote")}</span>}
        <span><kbd>Esc</kbd>{t("redesign.commandClose")}</span>
      </div>}>
      <div className="command-input agent-search-input">
        <Search size={18} aria-hidden="true" />
        <input ref={search} autoComplete="off" role="combobox" aria-label={hint}
          aria-keyshortcuts={canQuote ? "Shift+Enter" : undefined}
          aria-autocomplete="list" aria-expanded="true" aria-controls={id}
          aria-activedescendant={matches.length ? id + "-" + selected : undefined}
          value={query} placeholder={combined ? t("ai.findMessagesOrFiles") : hint} onChange={event => changeQuery(event.target.value)}
          onKeyDown={event => {
            if (isCompositionKey(event.nativeEvent) || !matches.length) return;
            if (event.key === "Enter") {
              event.preventDefault();
              if (!event.shiftKey) pick(selected);
              else if (canQuote && !event.altKey && !event.metaKey && !event.ctrlKey) pick(selected, true);
              return;
            }
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            event.preventDefault();
            const next = (selected + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
            select(matches[next].id);
            results.current?.children[next]?.scrollIntoView({ block: "nearest" });
          }} />
        {query && !showCounts && <span className="agent-search-count" aria-hidden="true">{matches.length}</span>}
        {query && <Button size="icon" variant="ghost" type="button" aria-label={t("workspace.clearSearch")}
          onClick={() => { changeQuery(""); search.current?.focus(); }}><X aria-hidden="true" /></Button>}
      </div>
      <div className="command-list">
        {browse && <div className="agent-browse" role="group" aria-label={t("ai.chatHistory")}>
          {hasRecap && <Button type="button" size="sm" variant="ghost" aria-pressed={recap} onClick={() => browseScope("auto")}>{t("ai.recap")}</Button>}
          <Button type="button" size="sm" variant="ghost" aria-pressed={!recap && !files} onClick={() => browseScope("messages")}
            aria-describedby={showCounts ? id + "-messages" : undefined}>
            {t("ai.allMessages")}{showCounts && <span aria-hidden="true">{texts.length}</span>}
          </Button>
          {!!fileSearch.reads.length && <Button type="button" size="sm" variant="ghost" aria-pressed={files} onClick={() => browseScope("files")}
            aria-describedby={showCounts ? id + "-files" : undefined}>
            {t("ai.filesRead")}{showCounts && <span aria-hidden="true">{paths.length}</span>}
          </Button>}
        </div>}
        <div className="command-results" data-recap={recap} data-quotable={canQuote}>
          <div ref={attach} id={id} role="listbox" aria-label={t(files ? "ai.filesRead" : "ai.chatHistory")}
            style={canQuote ? { gridRow: "1 / span " + texts.length } : undefined}>
            {matches.map((row, i) => {
              const path = "path" in row ? row.path : undefined;
              const shared = !recap && "message" in row && (sameAuthor || texts[i - 1]?.message.author === row.message.author);
              return <button key={row.id} id={id + "-" + i} type="button" role="option" tabIndex={-1}
                title={path} aria-label={path} className="command-result agent-match"
                data-shared-author={shared} aria-selected={i === selected}
                onPointerMove={event => pointAt(event, row.id)}
                onClick={() => pick(i)}>
                {"path" in row ? <FileRow path={row.path} needle={pathNeedle} shared={folders} />
                  : recap ? <RecapRow message={row.message} />
                  : <MessageRow message={row.message} index={row.index} length={needle.length} sameAuthor={shared} />}
                {!canQuote && <CornerDownLeft className="command-result-enter" size={15} aria-hidden="true" />}
              </button>;
            })}
          </div>
          {canQuote && texts.map((row, i) => <Button key={row.id} type="button" variant="ghost" size="icon"
            className="agent-result-quote" style={{ gridRow: i + 1 }} data-current={selected === i}
            aria-describedby={id + "-" + i} aria-label={t("ai.quoteMessage")} title={t("ai.quoteMessage") + " · Shift+Enter"}
            tabIndex={selected === i ? 0 : -1} onPointerMove={event => pointAt(event, row.id)}
            onFocus={() => setCurrent(row.id)} onClick={() => pick(i, true)}>
            <Quote aria-hidden="true" />
          </Button>)}
        </div>
        {!matches.length && <div className="command-empty"><p>{t(files ? "ai.noFileMatches" : "ai.noChatMatches")}</p></div>}
      </div>
      {fileSearch.dialog}
    </Modal>
  </>;
}
