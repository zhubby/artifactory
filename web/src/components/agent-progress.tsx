/**
 * [INPUT]: 依赖构建快照、受权活动、正文预览状态、输入法按键判断、待回执动作入口、当前步骤、已归档产出与文件行宽度。
 * [OUTPUT]: 摘要与执行跳转优先定位同一异常目标。目标名、步骤或等待原因分别省略。读屏保留原文。退出码独立显示。标记折叠摘要。来源按钮标明当前动作与目标。展开时并排已成功目标。快照保留行序。单项制品直接展示。多项清单标明同名文件的目标，长文件名可原位展开。制品接替目标时恢复焦点。选词时 Esc 保留进度面板。
 * [POS]: 手机顶栏复用进度行。阶段与调用次数提供短文案。读屏保留完整说明。待回执操作保留完整入口。构建详情负责选择目标、切换标签和打开错误弹窗。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Box, Check, ChevronDown, ChevronRight, FileWarning, Package } from "lucide-react";
import { Status } from "@/components/common";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { buildOutputs, buildProgress, jobProgress, latestPlanningRun, sourcePreparation, type BuildActivity } from "@/lib/build-activity";
import type { Artifact, Build, Job } from "@/lib/types";
import { bytes, isCompositionKey } from "@/lib/utils";

export type AgentDestination = "process" | "execution" | "plan" | "artifacts" | "error";

type InspectTarget = (id: string, source: HTMLButtonElement) => void;

function TargetSummary({ job, showFailure = false }: { job: Job; showFailure?: boolean }) {
  const { t } = useUI();
  const { step } = jobProgress(job);
  const reason = job.status === "lost" ? t("status.lost") : showFailure && t("status.failed");
  const note = job.status === "queued" ? job.blocked_reason : step?.name;
  const exit = job.status === "failed" && step?.exit_code != null && t("ai.stepExit", { code: step.exit_code });
  const suffix = job.target.match(/(?:[-./][a-z0-9_]{1,7})?[-./][a-z0-9_]{1,8}$/i)?.index;
  return <>
    <span title={job.target}>
      {reason && <span>{reason} · </span>}
      <span className="record-line" dir="rtl" aria-hidden={!!suffix}><bdi dir="ltr">
        {suffix ? <><span className="record-line">{job.target.slice(0, suffix)}</span>{job.target.slice(suffix)}</> : job.target}
      </bdi></span>
      {!!suffix && <span className="sr-only">{job.target}</span>}
    </span>
    {note && <span title={note}>
      <span className="agent-target-separator"> · </span>
      <span className="record-line">{note}</span>
      {exit && <span> · {exit}</span>}
    </span>}
  </>;
}

function TargetRow({ job, compact, inspect }: { job: Job; compact: boolean; inspect: InspectTarget }) {
  const { t } = useUI();
  const { attempt, step } = jobProgress(job);
  const note = job.status === "queued" ? job.blocked_reason : [
    attempt?.node_name,
    step && t("ai.currentStep", { index: step.step_index + 1, total: job.target_config.steps.length, name: step.name }),
  ].filter(Boolean).join(" · ");
  return <li data-compact={compact}>
    <button type="button" onClick={event => inspect(job.id, event.currentTarget)} className="agent-target" data-complete={job.status === "succeeded"}>
      {compact && <Status small appearance="icon" value={job.status} />}
      <span className="agent-target-copy">
        <strong>{job.target}</strong>
        {note && <span>{note}{step?.exit_code != null && <> · <span className="whitespace-nowrap">{t("ai.stepExit", { code: step.exit_code })}</span></>}</span>}
      </span>
      {!compact && <>
        <Status small appearance="text" value={job.status} />
        <ChevronRight size={14} aria-hidden="true" />
      </>}
    </button>
  </li>;
}

function targetPriority(job: Job) {
  switch (job.status) {
    case "failed": case "lost": return 0;
    case "running": return 1;
    case "leased": return 2;
    case "queued": return job.blocked_reason ? 3 : 4;
    case "succeeded": return 6;
    default: return 5;
  }
}

function TargetList({ targets, inspect }: { targets: Job[]; inspect: InspectTarget }) {
  const { t } = useUI();
  // 只在展开时合并成功项。阅读期间刚完成的任务留在原行，重试的任务立即显示完整进度。
  const [order] = useState(() => {
    const group = targets.filter(job => job.status === "succeeded").length > 1;
    return new Map([...targets].sort((a, b) => targetPriority(a) - targetPriority(b))
      .map((job, index) => [job.id, { index, compact: group && job.status === "succeeded" }]));
  });
  const rank = (job: Job) => order.get(job.id)?.index ?? order.size;
  const rows = [...targets].sort((a, b) => rank(a) - rank(b));
  return <ul className="agent-targets" aria-label={t("ai.targetList")}>{rows.map(job =>
    <TargetRow key={job.id} job={job} compact={job.status === "succeeded" && !!order.get(job.id)?.compact}
      inspect={inspect} />)}
  </ul>;
}

// 长文件名优先保留扩展名和紧邻的架构标识。两段拼起来仍是原文件名。
function OutputName({ name, single = false }: { name: string; single?: boolean }) {
  const tail = name.match(/(?:[-.][a-z0-9_]{1,9})?(?:\.tar)?\.[a-z0-9]{1,8}$/i);
  if (!tail?.index) return <span className={single ? undefined : "record-line"} title={name}>{name}</span>;
  return <span className="agent-output-name" title={name}>
    <span className="record-line">{name.slice(0, tail.index)}</span>{tail[0]}
  </span>;
}

function fileName(file: Artifact) {
  return file.delivery_filename || file.path;
}

function OutputFile({ file, duplicate }: { file: Artifact; duplicate: boolean }) {
  const name = fileName(file);
  const size = bytes(file.size);
  const row = useRef<HTMLLIElement>(null);
  const [clipped, setClipped] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    const node = row.current;
    if (!node || expanded) return;
    const measure = () => {
      const text = node.querySelector<HTMLElement>(".record-line");
      const overflow = !!text && text.scrollWidth > text.clientWidth + 1;
      if (!overflow && node.contains(document.activeElement)) {
        node.closest<HTMLElement>(".agent-breakdown")?.focus({ preventScroll: true });
      }
      setClipped(overflow);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [expanded, name, size]);
  const content = <>
    {clipped ? <ChevronRight size={15} aria-hidden="true" /> : <Package size={15} aria-hidden="true" />}
    <span>
      {expanded ? name : clipped ? <OutputName name={name} /> : <span className="record-line">{name}</span>}
      {duplicate && <span className="agent-output-target">{file.target}</span>}
    </span>
    <span className="whitespace-nowrap">{size}</span>
  </>;
  return <li ref={row}>{clipped ? <button type="button" aria-expanded={expanded}
    aria-label={[name, duplicate && file.target, size].filter(Boolean).join(" · ")}
    onClick={() => setExpanded(!expanded)}
    onKeyDown={event => {
      if (!expanded || event.key !== "Escape" || isCompositionKey(event.nativeEvent)) return;
      event.stopPropagation();
      event.preventDefault();
      setExpanded(false);
    }}>{content}</button> : content}</li>;
}

function OutputList({ outputs, itemId }: { outputs: ReturnType<typeof buildOutputs>; itemId?: string }) {
  const { t } = useUI();
  const counts = new Map<string, number>();
  for (const file of outputs.artifacts) {
    const name = fileName(file);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return <ul aria-label={t("ai.outputList")} className="agent-outputs">
    {outputs.artifacts.map(file => {
      const name = fileName(file);
      if (!itemId) return <OutputFile key={file.id} file={file} duplicate={(counts.get(name) ?? 0) > 1} />;
      const size = bytes(file.size);
      return <li key={file.id} id={itemId} aria-label={`${name} · ${size}`}>
        <Package size={15} aria-hidden="true" />
        <OutputName name={name} single />
        <span className="whitespace-nowrap">{size}</span>
      </li>;
    })}
    {outputs.images.map(image => {
      const platforms = image.spec.platforms.join(" · ");
      return <li key={image.id} id={itemId}>
        <Box size={15} aria-hidden="true" />
        <span title={image.spec.name}>{image.spec.name}</span>
        <span title={platforms}>{platforms}</span>
      </li>;
    })}
  </ul>;
}

export function AgentProgress({ build, activity, responding, waiting, supplement, open }: {
  build: Build;
  activity?: BuildActivity;
  responding: boolean;
  waiting?: ReactNode;
  supplement: ReactNode;
  open: (destination: AgentDestination, source: HTMLButtonElement, jobId?: string) => void;
}) {
  const { t } = useUI();
  const { summary, failed, detailStage } = buildProgress(build, activity);
  const planning = ["planning", "replanning"].includes(build.status);
  const title = responding && planning ? t("ai.responding") : t(`process.summary.${summary}`);
  const stage = summary === "planning" || summary === "replanning" ? summary : undefined;
  const liveStage = planning && !waiting && (responding || stage !== undefined);
  const shortStage = liveStage && (responding ? t("ai.respondingShort") : stage && t(`status.${stage}`));
  const targets = detailStage === "execution" || detailStage === "dispatch" ? build.jobs ?? [] : [];
  const issue = targets.find(job => job.status === "failed" || job.status === "lost");
  const outputs = summary === "complete" ? buildOutputs(build) : undefined;
  const single = outputs?.outputCount === 1;
  const panel = targets.length ? "targets" : outputs && outputs.outputCount > 1 ? "outputs" : undefined;
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const footer = useRef<HTMLDivElement>(null);
  const progressFocus = useRef<HTMLElement | null>(null);
  if (expanded && !panel) setExpanded(false);
  useLayoutEffect(() => {
    if (expanded) footer.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [expanded]);
  useLayoutEffect(() => {
    // 只有正在操作的进度控件消失时才接回焦点。保留用户在正文中的位置。
    if (!progressFocus.current || progressFocus.current.isConnected || document.activeElement !== document.body) return;
    progressFocus.current = null;
    (toggle.current ?? footer.current?.querySelector<HTMLElement>(".agent-progress"))?.focus({ preventScroll: true });
  }, [panel]);
  let detail: ReactNode;
  let destination: AgentDestination = "process";
  let jobId: string | undefined;

  if (summary === "preparingSource") {
    const preparation = sourcePreparation(build, activity);
    const stage = preparation?.current_stage;
    if (stage && preparation?.current_state === "started" && t.has(`process.preparation.steps.${stage}`)) {
      detail = t(`process.preparation.steps.${stage}`);
    } else if ((build.source_preparation_version ?? activity?.source?.protocol_version ?? 1) >= 2 && !preparation?.generation) {
      detail = t("process.preparation.unconfirmed");
    }
  } else if (stage) {
    const run = latestPlanningRun(activity);
    if (run && ["queued", "leased"].includes(run.state)) {
      const calls = run.runtime?.calls ?? run.calls;
      if (calls > 0) {
        const label = t(run.runtime_unavailable ? "ai.confirmedCallCount" : "ai.callCount", { count: calls });
        detail = liveStage ? <>
          <span className="agent-calls-full">{label}</span>
          <span className="agent-calls-short" aria-hidden="true" title={label}>
            {t(run.runtime_unavailable ? "ai.confirmedCallCountShort" : "ai.callCountShort", { count: calls })}
          </span>
        </> : label;
      }
    }
  } else if (outputs) {
    const { outputCount } = outputs;
    detail = outputCount ? t("process.outputCount", { count: outputCount }) : t("builds.noArtifacts");
    if (outputCount) destination = "artifacts";
  } else if (issue && (summary === "failed" || summary === "executing" || summary === "waiting")) {
    jobId = issue.id;
    destination = "execution";
    detail = <TargetSummary job={issue} showFailure={summary !== "failed"} />;
  } else if (summary === "failed" || summary === "sourceFailed") {
    if (build.error) destination = "error";
    if (failed && summary !== "sourceFailed") detail = t(`process.stages.${failed.key}`);
  } else if (summary === "executing" || summary === "waiting") {
    const job = targets.find(job => job.status === "running") ?? targets.find(job => job.status === "leased")
      ?? targets.find(job => job.status === "queued" && job.blocked_reason);
    if (job) {
      jobId = job.id;
      destination = "execution";
      detail = <TargetSummary job={job} />;
    } else if (build.current_plan_id && build.goal) destination = "plan";
  }

  const icon = failed ? "failed" : summary === "plannerQueued" || summary === "waiting" ? "queued"
    : summary === "archiving" ? "running" : build.status;
  const total = targets.length;
  const completed = targets.filter(job => job.status === "succeeded").length;
  const progress = t("ai.targetProgress", { count: completed, total });
  const compactCount = total > 1 && !expanded && !!detail;
  const shortTitle = summary === "executing" && total > 1 ? t("status.building")
    : summary === "waiting" && jobId ? t("status.waiting") : undefined;
  if (total && (expanded || !detail)) {
    const failures = targets.filter(job => job.status === "failed").length;
    const lost = targets.filter(job => job.status === "lost").length;
    detail = [
      failures && t("ai.targetFailures", { count: failures, total }),
      lost && t("ai.targetLost", { count: lost, total }),
    ].filter(Boolean).join(" · ") || progress;
  }
  const label = <>
    <span aria-hidden="true"><Status value={icon} appearance="icon" /></span>
    <span className="agent-progress-copy">
      {waiting ?? <span>{shortStage ? <>
        <span className="agent-stage-full">{title}</span>
        <span className="agent-stage-short" aria-hidden="true">{shortStage}</span>
      </> : shortTitle ? <>
        <span className={summary === "waiting" ? "max-sm:sr-only" : "max-[380px]:hidden"}>{title}</span>
        <span className={summary === "waiting" ? "sm:hidden" : "min-[380px]:hidden"} aria-hidden={summary === "waiting"}>{shortTitle}</span>
      </> : title}{compactCount && <>
        <span className="agent-target-count" aria-hidden="true" title={progress}>
          {completed > 0 && <Check size={12} />}{completed}/{total}
        </span>
        <span className="sr-only">{progress}</span>
      </>}{panel && <ChevronDown size={14} aria-hidden="true" />}</span>}
      {detail && <span className={single ? "sr-only" : "agent-progress-detail"}>{detail}</span>}
    </span>
  </>;
  return <div ref={footer} className={planning ? "agent-live" : "agent-next"}
    data-target-summary={jobId && !expanded ? (issue ? "issue" : "active") : undefined}
    data-live-stage={liveStage || undefined}
    onFocus={event => { if (panel) progressFocus.current = event.target; }}
    onBlur={() => { progressFocus.current = null; }}
    onKeyDown={event => {
      if (event.key !== "Escape" || !expanded || isCompositionKey(event.nativeEvent)) return;
      event.preventDefault();
      setExpanded(false);
      toggle.current?.focus({ preventScroll: true });
    }}>
    {total > 1 && completed > 0 && <span className="agent-target-line" aria-hidden="true" style={{ width: (completed / total * 100) + "%" }} />}
    <div className="agent-progress" role="status" aria-atomic="true" tabIndex={-1}>
      {panel ? <button ref={toggle} className="agent-progress-label" type="button"
        aria-expanded={expanded} aria-controls={panelId} onClick={event => {
          event.currentTarget.focus({ preventScroll: true });
          setExpanded(!expanded);
        }}>
        {label}
      </button> : <div className="agent-progress-label">{label}</div>}
    </div>
    {planning ? supplement : <Button type="button" variant="ghost" size="sm"
      data-progress-action={jobId ? `${destination}:${jobId}` : destination}
      aria-describedby={single ? panelId : undefined}
      aria-haspopup={destination === "error" ? "dialog" : undefined}
      onClick={event => open(destination, event.currentTarget, jobId)}>
      {t(`ai.open.${destination}`)}
      {destination === "error" ? <FileWarning aria-hidden="true" /> : <ArrowRight aria-hidden="true" />}
    </Button>}
    {single && <OutputList itemId={panelId} outputs={outputs} />}
    {panel && <div key={expanded ? panel : "closed"} className="agent-breakdown" id={panelId} hidden={!expanded}
      tabIndex={expanded && outputs ? 0 : undefined}>
      {expanded && (outputs ? <OutputList outputs={outputs} /> :
        <TargetList targets={targets} inspect={(id, source) => open("execution", source, id)} />)}
    </div>}
  </div>;
}
