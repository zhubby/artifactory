/**
 * [INPUT]: 依赖受权过程事件、构建快照与共享状态。
 * [OUTPUT]: 汇总阶段进度和阻塞原因，展示本代源码准备证据与诊断。
 * [POS]: 构建详情的默认观察页，使用与时间线相同的活动快照。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { ArrowRight } from "lucide-react";
import { useUI } from "@/components/providers";
import { Status } from "@/components/common";
import { Button } from "@/components/ui/button";
import { buildStages, sourcePreparation, sourceSteps, type BuildActivity } from "@/lib/build-activity";
import { isBuildTerminal } from "@/lib/build-state";
import type { Build } from "@/lib/types";
export function BuildProcess({ build, activity, navigate }: {
  build: Build;
  activity?: BuildActivity;
  navigate: (tab: string) => void;
}) {
  const { t, date } = useUI();
  const terminal = isBuildTerminal(build.status);
  const stages = buildStages(build, activity);
  const sourceFailed = stages[0].state === "failed";
  const preparation = sourcePreparation(build, activity);
  const version = build.source_preparation_version ?? activity?.source?.protocol_version ?? 1;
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
  const blocked = build.jobs?.filter(job => job.blocked_reason) ?? [];
  return <section className="build-process" role="region" aria-label={t("process.title")}>
    <div className="panel build-process-overview">
      <header className="build-process-summary">
        <div className="build-process-summary-icon" aria-hidden="true"><Status appearance="icon" value={failed ? "failed" : build.status} /></div>
        <div className="build-process-summary-copy">
          <h2>{t(`process.summary.${summary}`)}</h2>
          {diagnostic && <p>{t("process.failedAction")} · {t(`process.actions.source_${diagnostic.stage}`)}</p>}
          {diagnostic ? <p>{t(`process.diagnostics.${diagnostic.code}`)}</p>
            : build.status === "succeeded" ? <p>{t("process.outputCount", { count: outputCount })} {t("process.releaseHint")}</p>
            : (version < 2 || summary !== "preparingSource") && <p>{t(`process.hints.${summary}`)}</p>}
          {historyMissing && <p>{t("process.historyMissing")}</p>}
        </div>
      </header>
      <ol className="build-process-stages" aria-label={t("process.stageNavigation")} role="list">
        {stages.map(stage => <li key={stage.key} aria-current={current?.key === stage.key ? "step" : undefined} className={`build-process-stage stage-${stage.state}`}>
          <div className="build-process-stage-copy">
            <strong>{t(`process.stages.${stage.key}`)}</strong>
            <Status small appearance="text" value={stage.state} label={t(`process.states.${stage.state}`)} />
          </div>
        </li>)}
      </ol>
      {!!blocked.length && <div role="status"><ul className="build-process-blocked" role="list">
        {blocked.map(job => <li key={job.id}><code>{job.target}</code><span>{job.blocked_reason}</span></li>)}
      </ul></div>}
      <div className="build-process-detail-links">
        <Button variant="ghost" size="sm" onClick={() => navigate("plan")}>{t("process.viewPlan")}<ArrowRight size={13} /></Button>
        <Button variant="ghost" size="sm" onClick={() => navigate("execution")}>{t("process.viewLogs")}<ArrowRight size={13} /></Button>
        <Button variant="ghost" size="sm" onClick={() => navigate("artifacts")}>{t("process.viewArtifacts")}<ArrowRight size={13} /></Button>
      </div>
    </div>
    {version >= 2 && <section className="build-process-preparation" aria-label={t("process.preparation.title")}>
      <header><div><h3>{t("process.preparation.title")}</h3><p>{t("process.preparation.hint")}</p></div>
        {preparation?.generation && <span>{t("process.preparation.generation", { count: preparation.generation })}</span>}
      </header>
      {build.commit_sha && !preparation?.ready_at && <p>{t("process.preparation.pinOnly")}</p>}
      <ol>{sourceSteps(build, activity).map(step => <li key={step.key} className={`stage-${step.state}`}>
        <span>{t(`process.preparation.steps.${step.key}`)}</span>
        <Status small appearance="text" value={step.state} label={t(step.state === "not_started" ? "process.preparation.noRecord" : `process.states.${step.state}`)} />
      </li>)}</ol>
      {(preparation?.pod_name || preparation?.ready_at || preparation?.started_at) && <dl className="build-process-source-evidence">
        {preparation?.pod_name && <div><dt>{t("process.actor")}</dt><dd><code>{preparation.pod_name}</code></dd></div>}
        {preparation?.ready_at && <div><dt>{t("process.preparation.readyAt")}</dt><dd><time dateTime={preparation.ready_at}>{date(preparation.ready_at)}</time></dd></div>}
        {preparation?.started_at && <div><dt>{t("process.preparation.startedAt")}</dt><dd><time dateTime={preparation.started_at}>{date(preparation.started_at)}</time></dd></div>}
      </dl>}
      {!preparation?.started_at && !terminal && <p>{t(preparation?.ready_at ? "process.preparation.modelQueued" : "process.preparation.modelWaiting")}</p>}
      {!preparation?.generation && <p>{t("process.preparation.unconfirmed")}</p>}
    </section>}
  </section>;
}
