/**
 * [INPUT]: 依赖构建审计会话、当前规划运行、增量消息接口和阅读模式。
 * [OUTPUT]: 提供会话代次标识。定位本代预览和同批待回执动作。按调用身份和分页进度区分未读、等待与缺失。
 * [POS]: 保留各会话的消息边界，再按记录时间合并展示。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { api, APIError } from "@/lib/api";
import { asError } from "@/lib/errors";
import { auditEntries, type AuditEntry } from "@/lib/planning-audit";
import type { ConversationMessage, ConversationPage, PlanningConversation, PlanningHistory } from "@/lib/types";

export const sessionKey = (session: PlanningConversation) => `${session.run_id}/${session.generation}`;
const concurrentReads = 4;

interface HistoryPage {
  messages: ConversationMessage[];
  next: number | null;
  read: boolean;
  settled: boolean;
  followNext?: boolean;
  failedAfter?: number;
  error?: Error;
}

const emptyPage: HistoryPage = { messages: [], next: null, read: false, settled: false };

export interface AuditAction extends AuditEntry {
  session: PlanningConversation;
  historyEnd: "unread" | "running" | "settled";
}

export function auditIssue(entry: AuditAction) {
  if (entry.outcome === "failed" || entry.outcome === "rejected") return "failure";
  // 旧记录没有调用 ID。后续分页也无法为这次调用关联结果。
  if (entry.kind === "tool" && !entry.outcome && !entry.callId && entry.session.status !== "running") return "unlinked";
  if (entry.historyEnd !== "settled") return;
  if (entry.kind === "partial" || (!entry.outcome && (entry.kind === "tool" || entry.kind === "proposal"))) return "incomplete";
}

export function usePlanningAuditHistory(buildId: string, sessions: PlanningConversation[], active: boolean, conversation: boolean,
  run?: PlanningHistory["runs"][number]) {
  const [pages, setPages] = useState<Record<string, HistoryPage>>({});
  const [snapshot, setSnapshot] = useState<ConversationPage["preview"] & { key: string }>();
  const missed = useRef<string | undefined>(undefined);
  const [busy, setBusy] = useState(0);
  const pending = useRef(new Map<string, AbortController>());
  const received = useRef(new Map<string, number>());
  const ordered = useMemo(() => [...sessions].sort((a, b) =>
    Date.parse(a.started_at) - Date.parse(b.started_at)
      || a.run_id.localeCompare(b.run_id)
      || a.generation - b.generation,
  ), [sessions]);
  const latest = run && ordered.findLast(session => session.run_id === run.id);
  const liveKey = active && conversation && latest?.status === "running" &&
    (!run?.runtime || run.runtime.generation === latest.generation) ? sessionKey(latest) : undefined;
  const preview = liveKey && snapshot?.key === liveKey ? snapshot : undefined;

  useEffect(() => {
    const requests = pending.current;
    return () => {
      for (const request of requests.values()) request.abort();
      requests.clear();
    };
  }, [active]);

  useEffect(() => {
    const requests = pending.current;
    setSnapshot(undefined);
    missed.current = undefined;
    setBusy(requests.size);
    return () => {
      if (!liveKey) return;
      requests.get(liveKey)?.abort();
      requests.delete(liveKey);
    };
  }, [liveKey]);

  useEffect(() => {
    if (!preview) return;
    const timer = setTimeout(() => setSnapshot(undefined), 10_000);
    return () => clearTimeout(timer);
  }, [preview]);

  const load = useCallback(async (session: PlanningConversation, after: number, background = false) => {
    const key = sessionKey(session);
    if (!active || pending.current.has(key) || pending.current.size >= concurrentReads || after < (received.current.get(key) ?? 0)) return;
    const controller = new AbortController();
    pending.current.set(key, controller);
    const live = key === liveKey;
    if (!background || !live) setBusy(pending.current.size);
    try {
      const page = await api<ConversationPage>(
        `/builds/${buildId}/planning/conversations/${key}/messages?after=${after}&limit=50${live ? "&preview=true" : ""}`,
        { signal: controller.signal, progress: background ? "background" : "foreground" },
      );
      if (controller.signal.aborted) return;
      if (live) {
        missed.current = undefined;
        const next = page.next_cursor === null ? page.preview : undefined;
        setSnapshot(previous => {
          if (!next) return undefined;
          if (previous?.key === key && previous.revision >= next.revision) return previous;
          return { ...next, key };
        });
      }
      // 终态通知和轮询能在同一次渲染前抵达。先登记已收到的序号，避免重复读取上一页。
      received.current.set(key, page.next_cursor ?? page.messages.at(-1)?.sequence ?? after);
      setPages(previous => {
        const current = previous[key];
        const settled = session.status !== "running";
        // 追读从活动会话开始。终态补读仍有下一页时继续，首次打开历史会话保留手动分页。
        const followNext = page.next_cursor !== null && page.next_cursor > after &&
          (!settled || !!current?.followNext || (!!current?.read && !current.settled));
        if (current?.read && !current.error && !page.messages.length
          && current.next === page.next_cursor && current.settled === settled && current.followNext === followNext) return previous;
        const messages = new Map(current?.messages.map(message => [message.sequence, message]));
        for (const message of page.messages) messages.set(message.sequence, message);
        return { ...previous, [key]: {
          messages: [...messages.values()].sort((a, b) => a.sequence - b.sequence),
          next: page.next_cursor, read: true, settled, followNext,
        } };
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (live) {
        setSnapshot(undefined);
        // 短暂断线后按原游标再读一次。权限拒绝和持续失败保留显式重试。
        if (background && missed.current !== key && !(error instanceof APIError && error.status < 500)) {
          missed.current = key;
          return;
        }
      }
      setPages(previous => ({
        ...previous, [key]: { ...(previous[key] ?? emptyPage), error: asError(error), failedAfter: after },
      }));
    } finally {
      if (pending.current.get(key) === controller) {
        pending.current.delete(key);
        setBusy(pending.current.size);
      }
    }
  }, [active, buildId, liveKey]);

  useEffect(() => {
    if (!active) {
      setBusy(0);
      return;
    }
    for (const session of ordered) {
      const page = pages[sessionKey(session)];
      if (page?.error) continue;
      if (!page?.read) void load(session, 0);
      else if (!page.settled && session.status !== "running") {
        void load(session, page.next ?? page.messages.at(-1)?.sequence ?? 0, true);
      }
    }
  }, [active, busy, ordered, pages, load]);

  const poll = useEffectEvent((liveOnly: boolean) => {
    for (const session of ordered) {
      const key = sessionKey(session);
      const page = pages[key];
      if (!page?.read || page.error) continue;
      const live = key === liveKey && page.next === null && !document.hidden;
      if (live !== liveOnly) continue;
      if (conversation && page.followNext && page.next !== null) {
        void load(session, page.next, true);
      } else if (session.status === "running" && page.next === null) {
        void load(session, page.messages.at(-1)?.sequence ?? 0, true);
      }
    }
  });
  const needsPoll = ordered.some(session => {
    const page = pages[sessionKey(session)];
    return !page?.error && (session.status === "running" || (conversation && page?.followNext));
  });
  useEffect(() => {
    if (!active || !needsPoll) return;
    const timer = setInterval(() => poll(false), 3000);
    return () => clearInterval(timer);
  }, [active, needsPoll]);
  const delay = preview ? 500 : 1000;
  useEffect(() => {
    if (!liveKey) return;
    const timer = setInterval(() => poll(true), delay);
    return () => clearInterval(timer);
  }, [liveKey, delay]);

  const { entries, messageCount } = useMemo(() => {
    let messageCount = 0;
    const entries = ordered.flatMap(session => {
      const key = sessionKey(session);
      const page = pages[key] ?? emptyPage;
      const historyEnd: AuditAction["historyEnd"] = page.next !== null || page.error ? "unread"
        : session.status === "running" ? "running" : page.settled ? "settled" : "unread";
      messageCount += page.messages.length;
      return auditEntries(page.messages).map(entry => ({ ...entry, id: `${key}/${entry.id}`, session, historyEnd }));
    });
    // 同一时间的动作按会话顺序和消息序号排列。
    entries.sort((a, b) => Date.parse(a.records[0].created_at) - Date.parse(b.records[0].created_at));
    return { entries, messageCount };
  }, [ordered, pages]);

  const failed = ordered.find(session => pages[sessionKey(session)]?.error);
  const more = ordered.find(session => pages[sessionKey(session)]?.next != null);
  const retryPage = failed && pages[sessionKey(failed)];
  const tail = liveKey && !preview && !pages[liveKey]?.error && pages[liveKey]?.next === null
    ? entries.findLast(entry => entry.session === latest && !["runtime", "system"].includes(entry.kind))
    : undefined;
  // 同一条消息可请求多个工具。回执乱序时，只在该消息内查找仍在等待的调用。
  const pendingAction = tail && (tail.kind === "tool" || tail.kind === "proposal")
    ? entries.findLast(entry => entry.session === latest && entry.sequence === tail.sequence
      && !entry.outcome && (entry.kind === "tool" || entry.kind === "proposal"))
    : undefined;
  return {
    entries,
    pendingAction,
    preview,
    messageCount,
    busy: busy > 0,
    loaded: ordered.every(session => pages[sessionKey(session)]?.read),
    error: retryPage?.error,
    retry: failed && retryPage ? () => load(failed, retryPage.failedAfter ?? 0) : undefined,
    loadMore: more ? () => load(more, pages[sessionKey(more)].next ?? 0) : undefined,
  };
}
