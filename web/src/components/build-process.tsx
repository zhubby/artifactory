/**
 * [INPUT]: 依赖受权过程事件、构建快照与共享状态。
 * [OUTPUT]: 汇总阶段进度和阻塞原因，按当前阶段展示证据、执行进度和交付结果。
 * [POS]: 构建详情的默认观察页，使用与时间线相同的活动快照。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useUI } from "@/components/providers";
import { Status } from "@/components/common";
import { buildStages, sourcePreparation, sourceSteps, type BuildActivity } from "@/lib/build-activity";
import { isBuildTerminal } from "@/lib/build-state";
import type { Build } from "@/lib/types";
import { bytes } from "@/lib/utils";
export function BuildProcess({ build, activity }: {
  build: Build;
  activity?: BuildActivity;
}) {
  const { t, date, number } = useUI();
  const terminal = isBuildTerminal(build.status) || build.status === "lost";
  const stages = buildStages(build, activity);
  const sourceFailed = stages[0].state === "failed";
  const preparation = sourcePreparation(build, activity);
  const version = build.source_preparation_version ?? activity?.source?.protocol_version ?? 1;
  const failed = stages.find(stage => stage.state === "failed");
  const current = failed || stages.find(stage => ["running", "needs_input", "queued", "canceled"].includes(stage.state));
  const detailStage = current?.key ?? (build.status === "succeeded" ? "artifacts" : undefined);
  const summary = sourceFailed ? "sourceFailed" : build.status === "succeeded" && !current ? "complete"
    : build.status === "canceled" ? "canceled" : build.status === "canceling" ? "canceling"
    : build.status === "needs_input" ? "needsInput" : failed || build.status === "failed" || build.status === "lost" ? "failed"
    : current?.key === "source" ? "preparingSource" : current?.key === "planning" ? build.status === "replanning" ? "replanning" : "planning"
    : current?.key === "dispatch" ? "waiting" : current?.key === "artifacts" ? "archiving" : "executing";
  const diagnostic = detailStage === "source" ? preparation?.diagnostic ?? activity?.source?.diagnostic : undefined;
  const historyMissing = activity?.source && !activity.source.history_available && terminal && !build.commit_sha;
  const jobs = build.jobs ?? [];
  const blocked = detailStage === "dispatch" || detailStage === "execution" ? jobs.filter(job => job.status === "queued" && job.blocked_reason) : [];
  const run = activity?.planning.runs.findLast(run => !["placement", "artifact_verification"].includes(run.purpose));
  const runtime = run && ["queued", "leased"].includes(run.state) ? run.runtime : undefined;
  const artifacts = build.artifacts?.filter(artifact => !artifact.attempt_status || artifact.attempt_status === "succeeded") ?? [];
  const images = build.image_executions?.filter(image => image.operation === "build" && image.status === "succeeded" && image.root_digest) ?? [];
  const outputCount = artifacts.length + images.length;
  const verification = activity?.artifact_verifications ?? [];
  return <section className="build-process" role="region" aria-label={t("process.title")}>
    <div className="panel build-process-overview">
      <header className="build-process-summary">
        <div className="build-process-summary-icon" aria-hidden="true"><Status appearance="icon" value={failed ? "failed" : build.status} /></div>
        <div className="build-process-summary-copy">
          <h2>{t(`process.summary.${summary}`)}</h2>
          {diagnostic && <p>{t("process.failedAction")} · {t(`process.actions.source_${diagnostic.stage}`)}</p>}
          {diagnostic ? <p>{t(`process.diagnostics.${diagnostic.code}`)}</p>
            : summary === "complete" ? <p>{t("process.outputCount", { count: outputCount })} {t("process.releaseHint")}</p>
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
      {build.status === "needs_input" && build.clarification && <div className="build-process-stage-note"><strong>{t("buildDetail.clarification")}</strong><p>{build.clarification.question}</p></div>}
      {run?.error && <p>{run.error}</p>}
      {!run && <p>{t("process.states.unknown")}</p>}
    </section>}
    {(detailStage === "dispatch" || detailStage === "execution") && <section className="build-process-preparation" aria-label={t(`process.stages.${detailStage}`)}>
      <header><h3>{t(`process.stages.${detailStage}`)}</h3></header>
      {jobs.length > 0 ? <ul className="build-process-targets" role="list">{jobs.map(job => {
        const attempt = job.attempts.findLast(attempt => !job.plan_revision_id || attempt.plan_revision_id === job.plan_revision_id);
        const active = job.status !== "queued";
        const step = active && attempt?.steps.findLast(step => step.status === "running" || step.status === "failed");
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
