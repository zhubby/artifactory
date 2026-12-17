/**
 * [INPUT]: 依赖受权过程事件、构建快照、对话返回入口和 build-activity 核对的步骤与产出。
 * [OUTPUT]: 汇总阶段进度和阻塞原因。对话入口与返回按钮共用一个位置。待回答时优先展示提问者和回答框。
 * [POS]: 构建详情的默认观察页，使用与时间线相同的活动快照。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import type { ReactNode } from "react";
import { Bot, MessagesSquare } from "lucide-react";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Status } from "@/components/common";
import { buildOutputs, buildProgress, jobProgress, latestPlanningRun, sourcePreparation, sourceSteps, type BuildActivity } from "@/lib/build-activity";
import { isBuildTerminal } from "@/lib/build-state";
import type { Build } from "@/lib/types";
import { bytes } from "@/lib/utils";
export function BuildProcess({ build, activity, reply, openConversation, returnToChat }: {
  build: Build;
  activity?: BuildActivity;
  reply: ReactNode;
  openConversation: () => void;
  returnToChat?: ReactNode;
}) {
  const { t, date, number } = useUI();
  const terminal = isBuildTerminal(build.status) || build.status === "lost";
  const { stages, failed, current, detailStage, summary } = buildProgress(build, activity);
  const preparation = sourcePreparation(build, activity);
  const version = build.source_preparation_version ?? activity?.source?.protocol_version ?? 1;
  const diagnostic = detailStage === "source" ? preparation?.diagnostic ?? activity?.source?.diagnostic : undefined;
  const historyMissing = activity?.source && !activity.source.history_available && terminal && !build.commit_sha;
  const jobs = build.jobs ?? [];
  const blocked = detailStage === "dispatch" || detailStage === "execution" ? jobs.filter(job => job.status === "queued" && job.blocked_reason) : [];
  const run = latestPlanningRun(activity);
  const runtime = run && ["queued", "leased"].includes(run.state) ? run.runtime : undefined;
  const { artifacts, images, outputCount } = buildOutputs(build);
  const verification = activity?.artifact_verifications ?? [];
  const asking = summary === "needsInput" && !!reply;
  return <section className="build-process" role="region" aria-label={t("process.title")}>
    <div className={asking ? "build-process-question" : "panel build-process-overview"}>
      <header className="build-process-summary">
        {!asking && <div className="build-process-summary-icon" aria-hidden="true"><Status appearance="icon" value={failed ? "failed" : build.status} /></div>}
        <div className="build-process-summary-copy">
          <h2>{asking ? <><Bot size={18} aria-hidden="true" />{t("ai.agent")}</> : t(`process.summary.${summary}`)}</h2>
          {diagnostic && <p>{t("process.failedAction")} · {t(`process.actions.source_${diagnostic.stage}`)}</p>}
          {diagnostic ? <p>{t(`process.diagnostics.${diagnostic.code}`)}</p>
            : summary === "complete" ? <p>{t("process.outputCount", { count: outputCount })} {t("process.releaseHint")}</p>
            : !reply && (version < 2 || summary !== "preparingSource") && <p>{t(`process.hints.${summary}`)}</p>}
          {historyMissing && <p>{t("process.historyMissing")}</p>}
        </div>
        {returnToChat ?? ((build.goal || reply) && <Button variant="ghost" size="sm" onClick={openConversation}>
          <MessagesSquare aria-hidden="true" />{t("ai.conversation")}
        </Button>)}
      </header>
      {reply}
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
    </div>
    {detailStage === "source" && version >= 2 && <section className="build-process-preparation" aria-label={t("process.preparation.title")}>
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
    {detailStage === "planning" && <section className="build-process-preparation" aria-label={t("process.stages.planning")}>
      <header><h3>{t("process.stages.planning")}</h3>{run && <Status small value={runtime?.status === "provisioning" ? "preparing" : runtime?.status ?? run.state} />}</header>
      {run && <dl className="build-process-source-evidence">
        <div><dt>{t(run.runtime_unavailable ? "ai.confirmedCallCount" : "ai.callCount", { count: number(runtime?.calls ?? run.calls) })}</dt><dd>{t("ai.tokens", { count: number((runtime?.usage ?? run.usage).totalTokens ?? 0) })}</dd></div>
        {preparation?.started_at && <div><dt>{t("process.preparation.startedAt")}</dt><dd>{date(preparation.started_at)}</dd></div>}
      </dl>}
      {run?.error && <p>{run.error}</p>}
      {!run && <p>{t("process.states.unknown")}</p>}
    </section>}
    {(detailStage === "dispatch" || detailStage === "execution") && <section className="build-process-preparation" aria-label={t(`process.stages.${detailStage}`)}>
      <header><h3>{t(`process.stages.${detailStage}`)}</h3></header>
      {jobs.length > 0 ? <ul className="build-process-targets" role="list">{jobs.map(job => {
        const { attempt, step } = jobProgress(job);
        const active = job.status !== "queued";
        const image = active && build.image_executions?.findLast(image => image.job_id === job.id && image.operation === "build");
        return <li key={job.id}>
          <div className="build-process-target-copy"><strong>{job.target}</strong>
            {active && attempt && <p>{attempt.node_name}{step ? ` · ${step.name}` : ""}</p>}
            {image && <p>{t("timeline.imageBuild")} · {image.spec.name}</p>}
          </div>
          <Status small value={job.status} />
        </li>;
      })}</ul> : <p>{t("builds.noJobs")}</p>}
    </section>}
    {detailStage === "artifacts" && <section className="build-process-preparation" aria-label={t("process.stages.artifacts")}>
      <header><h3>{t("process.stages.artifacts")}</h3><span>{t("process.outputCount", { count: outputCount })}</span></header>
      {outputCount === 0 && <p>{t("builds.noArtifacts")}</p>}
      <ul className="build-process-targets" role="list">
        {artifacts.map(artifact => <li key={artifact.id}><div className="build-process-target-copy"><strong>{artifact.delivery_filename || artifact.path}</strong><p>{artifact.target} · {bytes(artifact.size)}</p></div><Status small value={verification.findLast(item => item.artifact_id === artifact.id && item.target === artifact.target && item.sha256 === artifact.sha256 && item.rule === activity?.artifact_verification_rule)?.state ?? (activity?.artifact_verification_rule ? "unknown" : "succeeded")} /></li>)}
        {images.map(image => <li key={image.id}><div className="build-process-target-copy"><strong>{image.spec.name}</strong><p>{image.spec.platforms.join(" · ")}</p></div><Status small value={image.status} /></li>)}
      </ul>
      {build.publish_error && <p>{build.publish_error}</p>}
    </section>}
  </section>;
}
