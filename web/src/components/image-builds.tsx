/**
 * [INPUT]: 依赖镜像执行快照、内容骨架和前后台日志请求。
 * [OUTPUT]: 提供镜像引用、增量平台日志与持久失败详情。
 * [POS]: 执行标签展示日志，制品标签展示镜像引用，版本交付展示发布证据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useEffect, useRef, useState } from "react";
import { useUI } from "@/components/providers";
import { CopyButton, ErrorBox, Loading, Status } from "@/components/common";
import { api } from "@/lib/api";
import { asError } from "@/lib/errors";
import type { ImageExecution } from "@/lib/types";

export function ImageBuilds({ executions, registry, mode = "publication" }: {
  executions: ImageExecution[];
  registry?: string;
  mode?: "execution" | "output" | "publication";
}) {
  const { t } = useUI();
  return <div className="space-y-4 p-5">{executions.map(execution => {
    const origin = execution.destination_credential ? execution.destination_registry : registry;
    const ref = `${origin ? `${origin.replace(/^https?:\/\//, "").replace(/\/$/, "")}/` : ""}${execution.destination_repository}${execution.root_digest ? `@${execution.root_digest}` : ""}`;
    return <article key={execution.id} className="min-w-0 space-y-2 rounded-md border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="wrap-anywhere">{execution.spec.name}{mode === "publication" && ` · ${t("images.publication")}`}</strong>
        {mode !== "output" && <Status value={execution.status} />}
      </div>
      {mode !== "execution" && <div className="flex min-w-0 items-center gap-2">
        <code className="min-w-0 wrap-anywhere text-xs">{ref}</code>
        {origin && <CopyButton value={ref} />}
      </div>}
      {mode !== "execution" && !!execution.tags.length && <p className="wrap-anywhere font-mono text-code">{execution.tags.join(" · ")}</p>}
      <p className="text-xs text-muted-foreground">{execution.spec.platforms.join(" · ")}</p>
      {execution.error && <p className="whitespace-pre-wrap break-words text-sm text-destructive" role="status" aria-atomic="true">{execution.error}</p>}
      {mode !== "output" && <ImageLogs execution={execution} />}
    </article>;
  })}</div>;
}
function ImageLogs({ execution }: { execution: ImageExecution }) {
  const { t } = useUI();
  const [open, setOpen] = useState(false);
  const [logs, setLogs] = useState<{ id: number; platform: string; text: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<Error>();
  const cursor = useRef(0);
  const previous = useRef({ id: execution.id, open: false });
  useEffect(() => {
    const changed = previous.current.id !== execution.id;
    const foreground = changed || !previous.current.open;
    previous.current = { id: execution.id, open };
    if (changed) { cursor.current = 0; setLogs([]); setLoaded(false); }
    if (!open) return;
    if (foreground) setError(undefined);
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
    async function load(progress: "foreground" | "background") {
      setLoading(true);
      try {
        const page = await api<{ id: number; platform: string; text: string }[]>(`/image-executions/${execution.id}/logs?after=${cursor.current}`, { signal: controller.signal, progress });
        if (controller.signal.aborted) return;
        setLoaded(true); setError(undefined);
        if (page.length) { cursor.current = page.at(-1)!.id; setLogs(previous => [...previous, ...page].slice(-2000)); }
        if (page.length === 100 || ["preparing", "running"].includes(execution.status)) timer = setTimeout(() => void load("background"), page.length === 100 ? 50 : 3000);
      } catch (error) { if (!controller.signal.aborted) setError(asError(error)); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    }
    void load(foreground ? "foreground" : "background");
    return () => { controller.abort(); if (timer) clearTimeout(timer); };
  }, [open, execution.id, execution.status]);
  return <details onToggle={event => setOpen(event.currentTarget.open)}><summary className="cursor-pointer text-sm">{t("images.logs")}</summary><ErrorBox message={error} />{open && <div className="log-console max-h-96 overflow-auto" role="log" aria-label={t("images.logs")} aria-busy={loading}>{!loaded && !error ? <Loading variant="log" /> : logs.map(log => `[${log.platform}] ${log.text}`).join("")}</div>}</details>;
}
