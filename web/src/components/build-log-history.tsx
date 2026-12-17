/**
 * [INPUT]: 依赖执行标签激活状态、当前尝试、日志分页接口和目标步骤筛选。
 * [OUTPUT]: 首次打开执行页时按尝试读取历史日志。缺少尝试时显示无日志。
 * [POS]: 终态日志阅读器。切换标签保留内容，向前加载保留阅读锚点。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useUI } from "@/components/providers";
import { CopyButton, ErrorBox, Loading, SectionTitle } from "@/components/common";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { asError } from "@/lib/errors";
import type { BuildLog } from "@/lib/build-state";

interface LogPage { logs: BuildLog[]; next_before: number | null }

export function BuildLogHistory({ active, buildId, attemptId, step }: {
  active: boolean; buildId: string; attemptId?: string; step?: string;
}) {
  const { t } = useUI();
  const [logs, setLogs] = useState<BuildLog[]>([]);
  const [before, setBefore] = useState<number | null>(null);
  const [loading, setLoading] = useState(!!attemptId);
  const [activated, setActivated] = useState(active);
  const [error, setError] = useState<Error>();
  const terminal = useRef<HTMLDivElement>(null);
  const request = useRef<AbortController | null>(null);
  const anchor = useRef<{ line: Element; top: number } | null>(null);
  const query = new URLSearchParams();
  if (attemptId) query.set("attempt_id", attemptId);
  if (step) query.set("step", step);
  const path = attemptId && (active || activated) ? `/builds/${buildId}/logs?${query}` : null;

  const load = useCallback(async (cursor: number | null, controller: AbortController) => {
    if (!path) return;
    setLoading(true);
    setError(undefined);
    try {
      const page = await api<LogPage>(path + (cursor === null ? "" : `&before=${cursor}`), { signal: controller.signal });
      if (controller.signal.aborted) return;
      const line = cursor !== null && terminal.current?.querySelector("[data-log-id]");
      anchor.current = line ? { line, top: line.getBoundingClientRect().top } : null;
      setLogs(previous => cursor === null ? page.logs : [...page.logs, ...previous]);
      setBefore(page.next_before);
    } catch (error) {
      if (!controller.signal.aborted) setError(asError(error));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [path]);
  useEffect(() => {
    if (!path) return;
    setActivated(true);
    const controller = new AbortController();
    request.current = controller;
    setLogs([]);
    setBefore(null);
    void load(null, controller);
    return () => controller.abort();
  }, [load, path]);
  useLayoutEffect(() => {
    const node = terminal.current;
    if (!node) return;
    // 用原首条日志的实际位移补偿换行和分页按钮高度，避免两次取整。
    if (anchor.current) node.scrollTop += anchor.current.line.getBoundingClientRect().top - anchor.current.top;
    else node.scrollTop = node.scrollHeight;
    anchor.current = null;
  }, [logs]);
  return <section className="panel min-w-0">
    <SectionTitle live title={step ? t("builds.filteredLogs", { step }) : t("builds.logs")} detail={t("builds.history")}>
      <CopyButton value={logs.map(log => log.text).join("")} />
    </SectionTitle>
    <ErrorBox message={active ? error : undefined} />
    {(before !== null || error) && <div className="border-b border-border px-5 py-2">
      <Button size="sm" variant="secondary" disabled={loading} onClick={() => { if (request.current) void load(before, request.current); }}>
        {error ? t("common.retry") : t("builds.olderLogs")}
      </Button>
    </div>}
    <div className="log-console" ref={terminal} role="log" aria-label={t("builds.logLabel")} aria-live="off" aria-busy={loading}>
      {logs.length ? logs.map(log => <span key={log.id} data-log-id={log.id}>
        {!step && <span className="mr-3 select-none text-log-muted">[{log.step}]</span>}{log.text}
      </span>) : loading ? <Loading variant="log" /> : !error && <span className="text-muted-foreground">{t("builds.noLogs")}</span>}
    </div>
  </section>;
}
