/**
 * [INPUT]: 依赖项目接收记录、重试 API 和版本构建路由。
 * [OUTPUT]: 展示事件、规则结果和关联版本构建。
 * [POS]: 构建触发设置的历史区域。后台轮询保留编辑状态。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useState } from "react";
import { RotateCw } from "lucide-react";
import { Empty, ErrorBox, Loading, Status } from "@/components/common";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { api, mutation, useRemote } from "@/lib/api";
import { useBuildTriggerCopy, type TriggerCopyKey } from "@/lib/build-trigger-copy";
import type { WebhookEvent } from "@/lib/build-trigger-types";
import { asError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import { buildPath, releasePath } from "@/lib/routes";
import { Link, useRouter } from "@/lib/workspace";
import type { Build, Project } from "@/lib/types";

const statusKeys: Record<string, TriggerCopyKey> = {
  received: "received", queued: "pending", pending: "pending", processing: "processing",
  completed: "completed", succeeded: "succeeded", triggered: "triggered", matched: "matched",
  skipped: "skipped", unmatched: "unmatched", failed: "failed", duplicate: "duplicate",
  blocked: "blocked", canceled: "canceled", waiting_admission: "waiting_admission",
  event_mismatch: "event_mismatch", action_mismatch: "action_mismatch", rule_disabled: "rule_disabled",
  rule_invalid: "rule_invalid", condition_mismatch: "condition_mismatch", condition_unknown: "condition_unknown",
  version_invalid: "version_invalid", source_unavailable: "source_unavailable", project_inactive: "project_inactive",
  endpoint_changed: "endpoint_changed", authorization_changed: "authorization_changed", authorization_revoked: "authorization_revoked",
  endpoint_disabled: "endpoint_disabled", project_unavailable: "project_unavailable", project_repository_mismatch: "project_repository_mismatch",
  repository_mismatch: "repository_mismatch", source_binding_missing: "source_binding_missing", source_credential_mismatch: "source_credential_mismatch",
  rule_changed: "rule_changed", binding_changed: "binding_changed", release_sealed: "release_sealed", build_rejected: "build_rejected",
  ping: "ping", edited: "edited", created: "created", updated: "updated", deleted: "deleted",
  opened: "opened", reopened: "reopened", synchronize: "synchronize", ready_for_review: "ready_for_review",
  merged: "actionMerged", published: "published", prereleased: "prereleased",
  push: "push", pr: "pr", tag: "tag", release: "release",
};
const statusAppearance: Record<string, string> = {
  received: "accepted", processing: "running", triggered: "succeeded", matched: "completed",
  unmatched: "skipped", duplicate: "skipped", blocked: "rejected", waiting_admission: "waiting",
};

export function WebhookEvents({ project, readOnly }: { project: Project; readOnly: boolean }) {
  const c = useBuildTriggerCopy();
  const { date } = useUI();
  const router = useRouter();
  const remote = useRemote<WebhookEvent[]>(`/projects/${project.id}/events`, 10000);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<Error>();
  async function retry(id: string) {
    if (busy || readOnly) return;
    setBusy(id);
    setError(undefined);
    try {
      await mutation(`/projects/${project.id}/events/${id}/retry`, {});
      notify.success(c("retried"));
      await remote.reload({ progress: "background" });
    } catch (error) {
      setError(asError(error));
    } finally {
      setBusy(undefined);
    }
  }
  async function openBuild(run: WebhookEvent["runs"][number]) {
    if (!run.release_id || !run.build_id || busy) return;
    setBusy(run.id);
    setError(undefined);
    try {
      const builds = await api<Pick<Build, "id" | "number">[]>(`/releases/${run.release_id}/builds`);
      const build = builds.find(build => build.id === run.build_id);
      if (build) router.push(buildPath(project.slug, build.number, run.release_id));
      else throw new Error(c("openBuild"));
    } catch (error) {
      setError(asError(error));
    } finally {
      setBusy(undefined);
    }
  }
  function status(value: string) {
    return <Status value={statusAppearance[value] ?? value} label={statusKeys[value] ? c(statusKeys[value]) : value} small />;
  }
  function label(value: string) {
    return statusKeys[value] ? c(statusKeys[value]) : value;
  }
  return <section className="panel management-section">
    <div className="settings-editor-heading"><h2>{c("history")}</h2>
      <Button variant="secondary" disabled={!!busy} onClick={() => void remote.reload()}><RotateCw />{c("refresh")}</Button>
    </div>
    <ErrorBox message={remote.error || error} />
    {!remote.data && !remote.error && <Loading variant="list" />}
    {remote.data?.length === 0 && <Empty title={c("noEvents")} detail={c("noEventsHint")} />}
    <div className="grid min-w-0 divide-y divide-border">
      {remote.data?.map(event => <article key={event.id} className="min-w-0 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0"><h3 className="break-words text-sm font-medium">{label(event.event)} · {label(event.action)}</h3>
            <p className="mt-1 break-all text-xs text-muted-foreground"><time dateTime={event.received_at}>{date(event.received_at)}</time> · {event.id}</p>
          </div>
          <div className="flex items-center gap-3">{status(event.status)}
            {!readOnly && ["completed", "failed"].includes(event.status) && <Button variant="secondary" size="sm" disabled={!!busy} onClick={() => void retry(event.id)}>{c("retry")}</Button>}
          </div>
        </div>
        {event.reason && <p className="mt-3 break-words text-sm text-muted-foreground">{label(event.reason)}</p>}
        {!!event.runs.length && <details className="mt-3">
          <summary className="cursor-pointer text-sm font-medium">{c("details")} ({event.runs.length})</summary>
          <ul className="mt-3 grid gap-3">
            {event.runs.map((run, index) => <li key={run.id ?? `${run.rule_id}-${index}`} className="min-w-0 rounded-md border border-border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2"><span className="break-words text-sm font-medium">{run.rule_name}</span>{status(run.status)}</div>
              {run.reason && <p className="mt-2 break-words text-xs leading-5 text-muted-foreground">{label(run.reason)}</p>}
              <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
                {run.release_id && <Link className="break-all underline underline-offset-4" href={releasePath(project.slug, run.release_id)}>{run.version || c("openVersion")}</Link>}
                {!run.release_id && run.version && <span className="font-mono text-xs">{run.version}</span>}
                {run.build_id && run.release_id && <Button variant="link" size="sm" disabled={!!busy} onClick={() => void openBuild(run)}>{c("openBuild")}</Button>}
              </div>
            </li>)}
          </ul>
        </details>}
      </article>)}
    </div>
  </section>;

}
