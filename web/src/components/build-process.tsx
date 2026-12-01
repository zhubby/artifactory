/**
 * [INPUT]: 依赖受权过程事件、构建快照与共享状态。
 * [OUTPUT]: 展示本代源码子步骤、五阶段状态和结构化源码诊断。
 * [POS]: 构建详情的默认观察页。轮询过程状态并在终态补读。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useRef } from "react";
import { ArrowRight, ChevronRight, Clock3 } from "lucide-react";
import { useUI } from "@/components/providers";
import { ErrorBox, Status } from "@/components/common";
import { Button } from "@/components/ui/button";
import { useRemote } from "@/lib/api";
import { buildStages, sourcePreparation, sourceSteps, type BuildActivity } from "@/lib/build-activity";
import { isBuildTerminal } from "@/lib/build-state";
import type { Build } from "@/lib/types";
import { elapsed } from "@/lib/utils";
export function BuildProcess({ build, navigate }: { build: Build; navigate: (tab: string) => void }) {
  const { t, date } = useUI();
  const terminal = isBuildTerminal(build.status);
  const remote = useRemote<BuildActivity>(`/builds/${build.id}/activity`, terminal ? false : 3000);
  const previous = useRef(terminal);
  useEffect(() => {
    if (terminal && !previous.current) void remote.reload({ progress: "background" });
    previous.current = terminal;
  }, [terminal, remote.reload]);
  const activity = remote.data;
  const stages = buildStages(build, activity);
  const sourceFailed = stages[0].state === "failed";
  const preparation = sourcePreparation(build, activity);
  const version = build.source_preparation_version ?? activity?.source?.protocol_version ?? 1;
  const run = activity?.planning.runs.at(-1);
  const calls = run?.runtime?.calls ?? run?.calls ?? 0;
  const failed = stages.find(stage => stage.state === "failed");
  const current = failed || stages.find(stage => ["running", "needs_input", "queued", "canceled"].includes(stage.state));
  const summary = sourceFailed ? "sourceFailed" : build.status === "succeeded" ? "complete"
    : build.status === "canceled" ? "canceled" : build.status === "canceling" ? "canceling"
    : build.status === "needs_input" ? "needsInput" : failed ? "failed"
    : current?.key === "source" ? "preparingSource" : current?.key === "planning" ? build.status === "replanning" ? "replanning" : "planning"
    : current?.key === "dispatch" ? "waiting" : current?.key === "artifacts" ? "archiving" : "executing";
  const diagnostic = preparation?.diagnostic ?? activity?.source?.diagnostic;
  const historyMissing = activity?.source && !activity.source.history_available && terminal && !build.commit_sha;
  const outputCount = (build.artifacts?.length || 0) + (build.image_executions?.filter(image => image.operation === "build" && image.status === "succeeded" && image.root_digest).length || 0);
  return <section className="build-process" role="region" aria-label={t("process.title")}>
    <ErrorBox message={remote.error} />
    {remote.error && <Button variant="secondary" size="sm" onClick={() => void remote.reload()}>{t("common.retry")}</Button>}
    <header className="build-process-summary">
      <div className="build-process-summary-icon"><Status value={failed ? "failed" : build.status} label={t(`process.summary.${summary}`)} /></div>
      <div className="build-process-summary-copy">
        {current && <p className="build-process-eyebrow">{t("process.current")}</p>}
        <h2>{current ? t(`process.stages.${current.key}`) : t("process.current")}</h2>
        {diagnostic && <p>{t("process.failedAction")}: {t(`process.actions.source_${diagnostic.stage}`)}</p>}
        {diagnostic ? <p>{t(`process.diagnostics.${diagnostic.code}`)}</p>
          : build.status === "succeeded" ? <p>{t("process.outputCount", { count: outputCount })} {t("process.releaseHint")}</p>
          : <p>{t(`process.hints.${summary}`)}</p>}
        {sourceFailed && <div className="build-process-downstream">
          <span><Status small value="not_started" label={t("process.aiNotStarted")} />{t("process.stages.planning")}</span>
          <span><Status small value="not_started" label={t("process.deviceNotStarted")} />{t("nodes.device")}</span>
        </div>}
        {build.status === "needs_input" && build.clarification && <p>{build.clarification.question}</p>}
        {!!activity?.planning.runs.length && <p className="build-process-counts">{t(run?.runtime_unavailable ? "ai.confirmedCallCount" : "ai.callCount", { count: calls })} · {t("process.planCount", { count: activity.planning.plans.length })}</p>}
        {build.jobs?.filter(job => job.blocked_reason).map(job => <p key={job.id}>{job.target}: {job.blocked_reason}</p>)}
      </div>
      <span className="build-process-duration"><Clock3 size={13} aria-hidden="true" />{elapsed(build.created_at, build.finished_at)}</span>
    </header>
    <ol className="build-process-stages" aria-label={t("process.stageNavigation")} role="list">
      {stages.map(stage => <li key={stage.key} className={`build-process-stage stage-${stage.state}`}>
        <Status small value={stage.state} label={t(`process.states.${stage.state}`)} />
        <strong>{t(`process.stages.${stage.key}`)}</strong>
        <ChevronRight size={14} aria-hidden="true" />
      </li>)}
    </ol>
    {version >= 2 && <section className="build-process-preparation" aria-label={t("process.preparation.title")}>
      <header><div><h3>{t("process.preparation.title")}</h3><p>{t("process.preparation.hint")}</p></div>
        {preparation?.generation && <span>{t("process.preparation.generation", { count: preparation.generation })}</span>}
      </header>
      {build.commit_sha && <p className="build-process-pinned"><span>{t("process.commit")}</span><code>{build.commit_sha}</code><small>{t("process.preparation.pinOnly")}</small></p>}
      <ol>{sourceSteps(build, activity).map(step => <li key={step.key} className={`stage-${step.state}`}>
        <Status small value={step.state} label={t(step.state === "not_started" ? "process.preparation.noRecord" : `process.states.${step.state}`)} />
        <span>{t(`process.preparation.steps.${step.key}`)}</span>
      </li>)}</ol>
      {preparation?.pod_name && <p>{t("process.actor")}: <code>{preparation.pod_name}</code></p>}
      {preparation?.ready_at && <p>{t("process.preparation.readyAt")}: <time dateTime={preparation.ready_at}>{date(preparation.ready_at)}</time></p>}
      {preparation?.started_at ? <p>{t("process.preparation.startedAt")}: <time dateTime={preparation.started_at}>{date(preparation.started_at)}</time></p>
        : !terminal && <p>{t(preparation?.ready_at ? "process.preparation.modelQueued" : "process.preparation.modelWaiting")}</p>}
      {!preparation?.generation && <p>{t("process.preparation.unconfirmed")}</p>}
    </section>}
    {historyMissing && <p className="build-process-history-note">{t("process.historyMissing")}</p>}
    <div className="build-process-detail-links">
      <Button variant="ghost" size="sm" onClick={() => navigate("plan")}>{t("process.viewPlan")}<ArrowRight size={13} /></Button>
      <Button variant="ghost" size="sm" onClick={() => navigate("execution")}>{t("process.viewLogs")}<ArrowRight size={13} /></Button>
      <Button variant="ghost" size="sm" onClick={() => navigate("artifacts")}>{t("process.viewArtifacts")}<ArrowRight size={13} /></Button>
    </div>
  </section>;
}
