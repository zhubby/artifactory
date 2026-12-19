/**
 * [INPUT]: 依赖镜像执行快照、内容骨架和前后台日志请求。
 * [OUTPUT]: 提供镜像引用、构建模式、真实平台与单份多平台日志、持久日志读取和失败详情。
 * [POS]: 构建执行、版本交付与镜像构建器共用日志阅读器。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useEffect, useRef, useState } from "react";
import { useUI } from "@/components/providers";
import { CopyButton, ErrorBox, Loading, Status } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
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
      {execution.operation === "build" && <p className="text-xs text-muted-foreground">{t("imageBuilders.buildMode")} · {t(`imageBuilders.buildModes.${execution.spec.build_mode ?? "distributed"}`)}</p>}
      {execution.error && <p className="whitespace-pre-wrap break-words text-sm text-destructive" role="status" aria-atomic="true">{execution.error}</p>}
      {mode !== "output" && <ImageLogs execution={execution} />}
    </article>;
  })}</div>;
}
export function ImageLogs({ execution }: { execution: Pick<ImageExecution, "id" | "status"> }) {
  const { t } = useUI();
  const [open, setOpen] = useState(false);
  const [logs, setLogs] = useState<{ id: number; platform: string; text: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<Error>();
  const [platform, setPlatform] = useState("");
  const [retry, setRetry] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const cursor = useRef(0);
  const chunksRead = useRef(0);
  const previous = useRef({ id: execution.id, open: false });
  useEffect(() => {
    const changed = previous.current.id !== execution.id;
    const foreground = changed || !previous.current.open;
    previous.current = { id: execution.id, open };
    if (changed) {
      cursor.current = 0;
      chunksRead.current = 0;
      setLogs([]);
      setLoaded(false);
      setPlatform("");
      setTruncated(false);
    }
    if (!open) return;
    setError(undefined);
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
    async function load(progress: "foreground" | "background") {
      setLoading(true);
      try {
        const page = await api<{ id: number; platform: string; text: string }[]>(`/image-executions/${execution.id}/logs?after=${cursor.current}`, { signal: controller.signal, progress });
        if (controller.signal.aborted) return;
        setLoaded(true); setError(undefined);
        if (page.length) {
          cursor.current = page.at(-1)!.id;
          chunksRead.current += page.length;
          if (chunksRead.current > 2000) setTruncated(true);
          setLogs(previous => [...previous, ...page].slice(-2000));
        }
        if (page.length === 100 || ["preparing", "running"].includes(execution.status)) timer = setTimeout(() => void load("background"), page.length === 100 ? 50 : 3000);
      } catch (error) { if (!controller.signal.aborted) setError(asError(error)); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    }
    void load(foreground ? "foreground" : "background");
    return () => { controller.abort(); if (timer) clearTimeout(timer); };
  }, [open, execution.id, execution.status, retry]);
  const platforms = [...new Set(logs.map(log => log.platform))].sort();
  const selected = platforms.includes(platform) ? platform : "";
  const displayed = selected ? logs.filter(log => log.platform === selected) : logs;
  const platformLabel = (value: string) => value === "multi" ? t("imageBuilders.multiPlatform") : value === "publish" ? t("images.publication") : value;
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer text-sm">{t("images.logs")}</summary>
    {open && <div className="mt-2 space-y-2">
      {platforms.length > 1 && <Select value={selected} onChange={event => setPlatform(event.target.value)}
        aria-label={t("imageBuilders.platform")}>
        <option value="">{t("images.allLogPlatforms")}</option>
        {platforms.map(value => <option key={value} value={value}>{platformLabel(value)}</option>)}
      </Select>}
      <ErrorBox message={error} />
      {error && <Button variant="secondary" onClick={() => setRetry(value => value + 1)}>{t("common.retry")}</Button>}
      {truncated && <p className="text-sm text-muted-foreground">{t("images.logWindow")}</p>}
      <div className="log-console max-h-96 overflow-auto" role="log" aria-label={t("images.logs")} aria-busy={loading} tabIndex={0}>
        {!loaded && !error ? <Loading variant="log" /> : displayed.length ? displayed.map(log => `[${log.platform === "multi" ? platformLabel(log.platform) : log.platform}] ${log.text}`).join("")
          : loaded && !error && t("images.noLogs")}
      </div>
    </div>}
  </details>;
}
