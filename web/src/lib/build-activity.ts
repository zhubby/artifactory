/**
 * [INPUT]: 依赖构建协议版本、本代源码记录和安全规划历史。
 * [OUTPUT]: 提供 ACP 工单回执、制品核验、当前步骤、阶段状态、进度摘要和成功产出。
 * [POS]: 过程页和 Agent 对话共用构建快照。未发生阶段保持未开始。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { NodeProbeReport } from "@/lib/node-operation-types";
import type { Build, Job, PlanningHistory, SourcePreparation } from "@/lib/types";

export type ProcessStage = "source" | "planning" | "dispatch" | "execution" | "artifacts";
export type ProcessState = "unknown" | "not_started" | "queued" | "running" | "succeeded" | "failed" | "canceled" | "needs_input";
type SourceTrialObservation = {
  source_digest: string;
  specification_digest: string;
  exit_code?: number | null;
};
type MaintenanceObservation =
  | { kind: "reclaim_cache"; id: string; before_bytes: number; after_bytes: number }
  | { kind: "prepare_dependency"; id: string; version: string; sha256: string; size_bytes: number };

export interface ActivityEvent {
  id: string;
  stage: ProcessStage | "build";
  action: string;
  status: string;
  created_at: string;
  details: {
    actor?: string | null; target?: string; attempt?: number; sequence?: number;
    model?: string | null; purpose?: string; calls?: number; revision?: number;
    step?: string; phase?: string; exit_code?: number | null; code?: string | null;
    commit_sha?: string | null; path?: string; sha256?: string; digest?: string;
    attempt_id?: string; execution_id?: string; run_id?: string; plan_id?: string | null;
    generation?: number;
    task_id?: string; adapter_id?: string; summary?: string; evidence_ids?: string[];
    node_id?: string; preflight_observation?: Record<string, NodeProbeReport>;
    source_trial_recipe?: string; source_trial_observation?: SourceTrialObservation;
    maintenance_observation?: MaintenanceObservation;
    artifact_id?: string; verification_rule?: string; artifact_size?: number;
  };
}
export interface ArtifactVerification {
  id: string;
  artifact_id: string;
  target: string;
  sha256: string;
  rule: string;
  run_id: string;
  state: string;
  error: string | null;
  evidence: { size: number; native?: { node_id: string; recipe: string; exit_code: number } } | null;
  created_at: string;
  finished_at: string | null;
}
export interface BuildActivity {
  build_id: string;
  generated_at: string;
  truncated: boolean;
  source: {
    status: string; created_at: string; finished_at: string | null;
    attempt: number | null; pod: string | null; history_available: boolean;
    diagnostic: { stage: string; code: string } | null;
    protocol_version?: number;
    preparation?: SourcePreparation | null;
  } | null;
  planning: PlanningHistory;
  events: ActivityEvent[];
  artifact_verification_rule?: string | null;
  artifact_verifications?: ArtifactVerification[];
}

export function awaitingArtifactVerification(build: Build | undefined, activity?: BuildActivity) {
  const rule = activity?.artifact_verification_rule;
  return !!(rule && build?.status === "succeeded" && build.artifacts?.some(artifact =>
    (!artifact.attempt_status || artifact.attempt_status === "succeeded") &&
    !activity.artifact_verifications?.some(item =>
      item.artifact_id === artifact.id && item.target === artifact.target &&
      item.sha256 === artifact.sha256 && item.rule === rule)));
}

export function latestPlanningRun(activity?: BuildActivity) {
  return activity?.planning.runs.findLast(run => ["initial", "revision", "clarification"].includes(run.purpose));
}

export function currentAttempt(job: Job) {
  return job.attempts.findLast(attempt => !job.plan_revision_id || attempt.plan_revision_id === job.plan_revision_id);
}

// 重试排队时上次执行仍在快照中。只展示本次任务状态和步骤定义都能印证的记录。
export function jobProgress(job: Job) {
  const latest = job.status === "queued" ? undefined : currentAttempt(job);
  const attempt = latest?.status === job.status ? latest : undefined;
  const step = attempt && (job.status === "running" || job.status === "failed")
    ? attempt.steps.findLast(entry => {
        const configured = job.target_config.steps?.[entry.step_index];
        return entry.status === job.status && configured?.name === entry.name && configured.phase === entry.phase;
      })
    : undefined;
  return { attempt, step };
}

export function buildOutputs(build: Build) {
  const artifacts = build.artifacts?.filter(artifact => !artifact.attempt_status || artifact.attempt_status === "succeeded") ?? [];
  const images = build.image_executions?.filter(image => image.operation === "build" && image.status === "succeeded" && image.root_digest) ?? [];
  return { artifacts, images, outputCount: artifacts.length + images.length };
}

export function sourcePreparation(build: Build, activity?: BuildActivity): SourcePreparation | undefined {
  if ((build.source_preparation_version ?? activity?.source?.protocol_version ?? 1) < 2) return;
  const run = latestPlanningRun(activity);
  const saved = activity?.source?.preparation;
  if (run && ["queued", "leased"].includes(run.state)) {
    if (!run.runtime) return saved?.run_id === run.id ? { run_id: run.id } : undefined;
    const runtime = run.runtime.preparation;
    if (runtime?.run_id !== run.id || runtime.generation !== run.runtime.generation) return { run_id: run.id, generation: run.runtime.generation };
    const events = saved?.run_id === run.id && saved.generation === runtime.generation && saved.pod_uid === runtime.pod_uid ? saved.events : undefined;
    return { ...runtime, events };
  }
  return saved ?? undefined;
}

export function sourceSteps(build: Build, activity?: BuildActivity): { key: string; state: ProcessState }[] {
  const preparation = sourcePreparation(build, activity);
  const stopped: ProcessState = build.status === "canceled" ? "canceled" : "failed";
  return ["fetch", "submodules", "lfs", "verify", "manifest", "ready"].map(key => {
    const event = preparation?.events?.filter(event => event.progress.stage === key && event.execution.generation === preparation.generation && event.execution.uid === preparation.pod_uid).at(-1);
    const state: ProcessState = preparation?.diagnostic?.stage === key ? stopped
      : key === "ready" && preparation?.ready_at ? "succeeded"
      : event?.progress.state === "completed" ? "succeeded"
      : event || preparation?.current_stage === key ? preparation?.current_stage === key && preparation.current_state === "completed" ? "succeeded" : ["failed", "canceled", "lost"].includes(build.status) ? stopped : "running"
      : "not_started";
    return { key, state };
  });
}

export function buildStages(build: Build, activity?: BuildActivity): { key: ProcessStage; state: ProcessState }[] {
  const terminal = ["failed", "canceled", "lost"].includes(build.status);
  const stopped: ProcessState = build.status === "canceled" ? "canceled" : "failed";
  const latestRun = latestPlanningRun(activity);
  const stoppedDuringPlanning = terminal && !!latestRun && ["failed", "canceled", "lost", "needs_input"].includes(latestRun.state);
  const planningPhase = ["resolving", "planning", "replanning", "needs_input"].includes(build.status)
    || stoppedDuringPlanning
    || (build.status === "canceling" && !!latestRun && ["queued", "leased"].includes(latestRun.state));
  const planned = !!build.current_plan_id || !!build.jobs?.length;
  const downstream = !planningPhase && (planned || ["queued", "running", "succeeded"].includes(build.status));
  const version = build.source_preparation_version ?? activity?.source?.protocol_version ?? 1;
  const preparation = sourcePreparation(build, activity);
  const sourceReady = version >= 2 ? !!preparation?.ready_at || downstream || build.status === "needs_input"
    : !!build.commit_sha || !!build.source_manifest_id || activity?.source?.status === "succeeded" || planned || !!activity?.planning.runs.length;
  const sourceFailed = !downstream && (!!preparation?.diagnostic || activity?.source?.status === "failed" || (version < 2 && terminal && !sourceReady && !planned && !activity?.planning.runs.length));
  const source: ProcessState = sourceReady ? "succeeded" : sourceFailed ? stopped
    : planningPhase && !terminal ? "running" : build.status === "canceled" ? "canceled" : version >= 2 && terminal ? "unknown" : "queued";
  const planningStarted = version < 2 || !!preparation?.started_at || downstream || build.status === "needs_input";
  const planning: ProcessState = build.status === "needs_input" ? "needs_input"
    : version >= 2 && !planningStarted ? sourceReady ? terminal ? stopped : "queued" : "not_started"
    : !sourceReady && !planned ? "not_started"
    : ["planning", "replanning"].includes(build.status) ? "running"
    : downstream ? "succeeded" : terminal ? stopped : "queued";

  const jobs = build.jobs ?? [];
  const attempts = jobs.flatMap(job => job.attempts.filter(attempt => !job.plan_revision_id || attempt.plan_revision_id === job.plan_revision_id));
  const images = build.image_executions?.filter(execution => execution.operation === "build") ?? [];
  const started = attempts.length > 0 || images.length > 0;
  const activeExecution = jobs.some(job => ["leased", "running"].includes(job.status));
  const allSucceeded = jobs.length > 0 && jobs.every(job => job.status === "succeeded");
  const dispatched = activeExecution || allSucceeded || build.status === "succeeded" || (terminal && started);
  const dispatch: ProcessState = planningPhase || !planned && !downstream ? "not_started"
    : dispatched ? "succeeded" : terminal ? stopped : "running";
  const execution: ProcessState = planningPhase || !dispatched ? "not_started"
    : allSucceeded || build.status === "succeeded" ? "succeeded"
    : terminal ? stopped : "running";
  const artifacts: ProcessState = build.publish_status === "failed" ? "failed"
    : build.publish_status === "pending" ? "running"
    : build.status === "succeeded" ? "succeeded"
    : !planningPhase && allSucceeded && !terminal ? "running" : "not_started";
  return [
    { key: "source", state: source }, { key: "planning", state: planning },
    { key: "dispatch", state: dispatch }, { key: "execution", state: execution },
    { key: "artifacts", state: artifacts },
  ];
}

export function buildProgress(build: Build, activity?: BuildActivity) {
  const stages = buildStages(build, activity);
  const failed = stages.find(stage => stage.state === "failed");
  const current = failed || stages.find(stage => ["running", "needs_input", "queued", "canceled"].includes(stage.state));
  const detailStage = current?.key ?? (build.status === "succeeded" ? "artifacts" : undefined);
  const summary = stages[0].state === "failed" ? "sourceFailed" : build.status === "succeeded" && !current ? "complete"
    : build.status === "canceled" ? "canceled" : build.status === "canceling" ? "canceling"
    : build.status === "needs_input" ? "needsInput" : failed || build.status === "failed" || build.status === "lost" ? "failed"
    : current?.key === "source" ? "preparingSource"
    : current?.key === "planning" ? current.state === "queued" ? "plannerQueued" : build.status === "replanning" ? "replanning" : "planning"
    : current?.key === "dispatch" ? "waiting" : current?.key === "artifacts" ? "archiving" : "executing";
  return { stages, failed, current, detailStage, summary };
}
