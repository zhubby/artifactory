/**
 * [INPUT]: 依赖构建审计会话、各会话的增量消息接口和标签激活状态。
 * [OUTPUT]: 提供连续动作记录、后续分页与失败请求重试。
 * [POS]: 保留各会话的消息边界，再按记录时间合并展示。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import { asError } from "@/lib/errors";
import { auditEntries, type AuditEntry } from "@/lib/planning-audit";
import type { ConversationMessage, ConversationPage, PlanningConversation } from "@/lib/types";

const sessionKey = (session: PlanningConversation) => `${session.run_id}/${session.generation}`;
const concurrentReads = 4;

interface HistoryPage {
  messages: ConversationMessage[];
  next: number | null;
  read: boolean;
  settled: boolean;
  failedAfter?: number;
  error?: Error;
}

const emptyPage: HistoryPage = { messages: [], next: null, read: false, settled: false };

export interface AuditAction extends AuditEntry {
  session: PlanningConversation;
}

export function usePlanningAuditHistory(buildId: string, sessions: PlanningConversation[], active: boolean) {
  const [pages, setPages] = useState<Record<string, HistoryPage>>({});
  const [busy, setBusy] = useState(0);
  const pending = useRef(new Map<string, AbortController>());

  useEffect(() => {
    const requests = pending.current;
    return () => {
      for (const request of requests.values()) request.abort();
      requests.clear();
    };
  }, [active]);

  const load = useCallback(async (session: PlanningConversation, after: number, background = false) => {
    const key = sessionKey(session);
    if (!active || pending.current.has(key) || pending.current.size >= concurrentReads) return;
    const controller = new AbortController();
    pending.current.set(key, controller);
    setBusy(pending.current.size);
    try {
      const page = await api<ConversationPage>(
        `/builds/${buildId}/planning/conversations/${key}/messages?after=${after}&limit=50`,
        { signal: controller.signal, progress: background ? "background" : "foreground" },
      );
      if (controller.signal.aborted) return;
      setPages(previous => {
        const current = previous[key];
        const settled = session.status !== "running";
        if (current?.read && !current.error && !page.messages.length
          && current.next === page.next_cursor && current.settled === settled) return previous;
        const messages = new Map(current?.messages.map(message => [message.sequence, message]));
        for (const message of page.messages) messages.set(message.sequence, message);
        return { ...previous, [key]: {
          messages: [...messages.values()].sort((a, b) => a.sequence - b.sequence),
          next: page.next_cursor, read: true, settled,
        } };
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      setPages(previous => ({
        ...previous, [key]: { ...(previous[key] ?? emptyPage), error: asError(error), failedAfter: after },
      }));
    } finally {
      if (pending.current.get(key) === controller) {
        pending.current.delete(key);
        setBusy(pending.current.size);
      }
    }
  }, [active, buildId]);

  const ordered = useMemo(() => [...sessions].sort((a, b) =>
    Date.parse(a.started_at) - Date.parse(b.started_at)
      || a.run_id.localeCompare(b.run_id)
      || a.generation - b.generation,
  ), [sessions]);

  useEffect(() => {
    if (!active) {
      setBusy(0);
      return;
    }
    for (const session of ordered) {
      const page = pages[sessionKey(session)];
      if (page?.error) continue;
      if (!page?.read) void load(session, 0);
      else if (!page.settled && page.next === null && session.status !== "running") {
        void load(session, page.messages.at(-1)?.sequence ?? 0, true);
      }
    }
  }, [active, busy, ordered, pages, load]);

  const poll = useEffectEvent(() => {
    for (const session of ordered) {
      const page = pages[sessionKey(session)];
      if (session.status === "running" && page?.read && page.next === null && !page.error) {
        void load(session, page.messages.at(-1)?.sequence ?? 0, true);
      }
    }
  });
  const hasRunningSession = ordered.some(session => session.status === "running");
  useEffect(() => {
    if (!active || !hasRunningSession) return;
    const timer = setInterval(() => poll(), 3000);
    return () => clearInterval(timer);
  }, [active, hasRunningSession]);

  const { entries, messageCount } = useMemo(() => {
    let messageCount = 0;
    const entries = ordered.flatMap(session => {
      const key = sessionKey(session);
      const messages = pages[key]?.messages ?? [];
      messageCount += messages.length;
      return auditEntries(messages).map(entry => ({ ...entry, id: `${key}/${entry.id}`, session }));
    });
    // 同一时间的动作按会话顺序和消息序号排列。
    entries.sort((a, b) => Date.parse(a.records[0].created_at) - Date.parse(b.records[0].created_at));
    return { entries, messageCount };
  }, [ordered, pages]);

  const failed = ordered.find(session => pages[sessionKey(session)]?.error);
  const more = ordered.find(session => pages[sessionKey(session)]?.next != null);
  const retryPage = failed && pages[sessionKey(failed)];
  return {
    entries,
    messageCount,
    busy: busy > 0,
    loaded: ordered.every(session => pages[sessionKey(session)]?.read),
    error: retryPage?.error,
    retry: failed && retryPage ? () => load(failed, retryPage.failedAfter ?? 0) : undefined,
    loadMore: more ? () => load(more, pages[sessionKey(more)].next ?? 0) : undefined,
  };
}
