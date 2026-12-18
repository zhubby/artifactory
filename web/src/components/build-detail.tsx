/**
 * [INPUT]: 依赖 Release 归属、构建快照、规划工作台、对话阅读位置、当前尝试和日志事件。
 * [OUTPUT]: 在 Agent 页头并列版本链接与构建信息入口。Agent 默认显示六项摘要，与其他标签分别保留收放状态。按构建保留标签、草稿与回执。露出选中标签和目标。仅从对话进度跳转时提供原位返回。回执先到时限次补读构建快照。
 * [POS]: Release 内的构建详情；首次展示过程，轮询保留用户选择。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { buildTargetSummary } from "@/lib/build-targets";
import { subscribeBuild } from "@/lib/events";
import { captureChat, type ChatOrigin } from "@/lib/agent-reading";

import { useUI } from "@/components/providers";

import { Link } from "@/lib/workspace";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  CalendarDays,
  Box,
  ChevronDown,
  Clock3,
  FileWarning,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  Package,
  Pause,
  Play,
  RefreshCw,
  Server,
  Square,
  Target,
  Terminal,
} from "lucide-react";
import {
  ArtifactTable,
  CopyButton,
  Empty,
  ErrorBox,
  SectionTitle,
  Status,
  TargetPlatformLabel,
} from "@/components/common";
import { BuildDetailSkeleton } from "@/components/workspace-skeletons";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { Tabs } from "@/components/ui/tabs";
import { ImageBuilds } from "@/components/image-builds";
import { BuildPlanning } from "@/components/build-planning";
import { useAgentReply } from "@/components/agent-reply";
import { AgentProgress, type AgentDestination } from "@/components/agent-progress";
import { PlanningConversations } from "@/components/planning-conversations";
import { BuildProcess } from "@/components/build-process";
import { BuildTimeline } from "@/components/build-timeline";
import { BuildArtifactVerification } from "@/components/build-artifact-verification";
import { BuildLogHistory } from "@/components/build-log-history";
import { isBuildTerminal, type BuildLog } from "@/lib/build-state";
import { awaitingArtifactVerification, buildOutputs, currentAttempt, latestPlanningRun, type BuildActivity } from "@/lib/build-activity";
import { mutation, useRemote } from "@/lib/api";
import { asError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import type { Build, BuildTarget, Release, User } from "@/lib/types";
import { releasePath } from "@/lib/routes";
import { cn, elapsed, short } from "@/lib/utils";

export function BuildDetail({
  projectSlug,
  number,
  user,
  readOnly = false,
  releaseId,
}: {
  projectSlug: string;
  number: number;
  user: User;
  readOnly?: boolean;
  releaseId?: string;
}) {
  const { t, date } = useUI();
  const remote = useRemote<Build>(
    `/projects/by-slug/${encodeURIComponent(projectSlug)}/builds/${number}`,
    data => isBuildTerminal(data?.status) && data?.publish_status === "pending" ? 3000 : false,
  );
  const build = remote.data;
  const id = build?.id;
  const terminalBuild = isBuildTerminal(build?.status);
  const release = useRemote<Release>(build?.release_id ? `/releases/${build.release_id}` : null);
  const activity = useRemote<BuildActivity>(id ? `/builds/${id}/activity` : null, data => {
    if (!terminalBuild) return 3000;
    if (data?.artifact_verifications?.some(item => ["queued", "leased", "running"].includes(item.state))) return 3000;
    return release.data?.status === "draft" && awaitingArtifactVerification(build, data) ? 3000 : false;
  });
  const previousActivity = useRef({ id, terminalBuild });
  useEffect(() => {
    if (previousActivity.current.id === id && terminalBuild && !previousActivity.current.terminalBuild) {
      void activity.reload({ progress: "background" });
    }
    previousActivity.current = { id, terminalBuild };
  }, [id, terminalBuild, activity.reload]);
  const canMutate = !readOnly && release.data?.status === "draft";
  const role =
    user.role === "admin"
      ? "admin"
      : user.project_roles?.[build?.project_id || ""] || "viewer";
  const [logs, setLogs] = useState<BuildLog[]>([]);
  const [selected, setSelected] = useState<string>();
  const [filter, setFilter] = useState<string>();
  const [follow, setFollow] = useState(true);
  const [connected, setConnected] = useState(false);
  const [watching, setWatching] = useState<string>();
  const live = !!id && (!isBuildTerminal(build?.status) || watching === id);
  const [error, setError] = useState<Error>();
  const [errorBuildId, setErrorBuildId] = useState<string>();
  const metadataId = useId();
  const [expandedBuildId, setExpandedBuildId] = useState<string>();
  const [collapsedAgentBuildId, setCollapsedAgentBuildId] = useState<string>();
  const [tabSelection, setTabSelection] = useState<{ buildId: string; value: string; origin?: ChatOrigin }>();
  const [planChoice, setPlanChoice] = useState<{ buildId: string; planId: string }>();
  const tabs = useRef<HTMLDivElement>(null);
  const fromChat = useRef(false);
  const [readingMode, setReadingMode] = useState<{ buildId: string; chat: boolean }>();
  const { reply, chatReply, supplement, receipt, receiptStatus, awaitingSnapshot, onQuote } = useAgentReply(
    build, activity.data, canMutate && role !== "viewer", async () => {
      await Promise.all([remote.reload(), activity.reload(), release.reload()]);
    },
  );
  useEffect(() => {
    if (!awaitingSnapshot) return;
    // 事件流重连期间只补读构建快照。活动已有轮询，提交请求不重放。
    const retries = [3000, 6000, 12000].map(delay =>
      setTimeout(() => void remote.reload({ progress: "background" }), delay));
    return () => retries.forEach(clearTimeout);
  }, [awaitingSnapshot, receipt, remote.reload]);
  const tab = tabSelection && tabSelection.buildId === id ? tabSelection.value : "process";
  const activeTab = useRef(tab);
  activeTab.current = tab;
  const origin = tabSelection?.buildId === id ? tabSelection?.origin : undefined;
  function setTab(value: string, origin?: ChatOrigin) {
    if (id) setTabSelection({ buildId: id, value, origin });
  }
  function openProgress(destination: AgentDestination, source: HTMLButtonElement, jobId?: string) {
    if (destination === "error") {
      setErrorBuildId(id);
      return;
    }
    if (destination === "plan") setPlanChoice(undefined);
    if (destination === "execution") {
      setSelected(jobId);
      setFilter(undefined);
    }
    fromChat.current = true;
    setTab(destination, captureChat(source));
  }
  useLayoutEffect(() => {
    if (tab !== "execution") return;
    const target = tabs.current?.querySelector<HTMLElement>(".build-targets .target-button.selected");
    const list = target?.parentElement;
    if (!target || !list) return;
    // 只滚动目标列表。保留标签栏、步骤和日志的页面位置。
    const reveal = () => {
      const bounds = list.getBoundingClientRect();
      const row = target.getBoundingClientRect();
      if (row.top < bounds.top || row.bottom > bounds.bottom) list.scrollTop += row.top - bounds.top - (bounds.height - row.height) / 2;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [id, tab, selected]);
  useLayoutEffect(() => {
    const list = tabs.current?.querySelector<HTMLElement>(':scope > [role="tablist"]');
    const selected = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !selected) return;
    if (fromChat.current) {
      fromChat.current = false;
      selected.focus({ preventScroll: true });
      tabs.current?.scrollIntoView({ block: "start", behavior: "instant" });
    }
    // 快捷入口和旋转屏幕都能改变选中项的位置。只横移标签栏，保留正文的阅读位置。
    const reveal = () => {
      if (list.scrollWidth <= list.clientWidth) return;
      const bounds = list.getBoundingClientRect();
      const item = selected.getBoundingClientRect();
      if (item.left < bounds.left || item.right > bounds.right) {
        list.scrollLeft += item.left - bounds.left - (bounds.width - item.width) / 2;
      }
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    observer.observe(selected);
    return () => observer.disconnect();
  }, [id, tab]);
  const [clipped, setClipped] = useState(false);
  const terminal = useRef<HTMLDivElement>(null);
  const pendingFollow = useRef(false);
  useEffect(() => {
    setLogs([]);
    setSelected(undefined);
    setFilter(undefined);
    setClipped(false);
  }, [id]);
  useEffect(() => {
    if (!id || !live) return;
    setWatching(id);
    setConnected(false);
    const controller = new AbortController();
    void subscribeBuild(
      id,
      controller.signal,
      (kind, data) => {
        if (kind === "snapshot" || kind === "complete") {
          remote.setData(JSON.parse(data));
          setConnected(true);
        }
        if (kind === "complete") {
          setWatching(undefined);
          setConnected(false);
        }
        if (kind === "log") {
          const log: BuildLog = JSON.parse(data);
          setLogs((previous) => {
            if (previous.some((entry) => entry.id === log.id)) return previous;
            if (previous.length >= 3000) setClipped(true);
            return [...previous, log].slice(-3000);
          });
        }
      },
      () => setConnected(false),
    );
    return () => controller.abort();
  }, [id, live, remote.setData]);
  useEffect(() => {
    pendingFollow.current = follow;
    if (activeTab.current === "execution" && follow && terminal.current) {
      terminal.current.scrollTop = terminal.current.scrollHeight;
      pendingFollow.current = false;
    }
  }, [logs, follow, filter, selected]);
  useEffect(() => {
    if (tab === "execution" && follow && pendingFollow.current && terminal.current) {
      terminal.current.scrollTop = terminal.current.scrollHeight;
      pendingFollow.current = false;
    }
  }, [tab, follow]);
  async function action(path: string, body: unknown = {}) {
    setError(undefined);
    try {
      await mutation(path, body);
      notify.success(t("common.operationSucceeded"));
      await remote.reload();
    } catch (error) {
      setError(asError(error));
    }
  }
  if (!build || !id)
    return (
      <>
        <ErrorBox key="build-feedback" message={remote.error} />
        {!remote.error && <BuildDetailSkeleton />}
      </>
    );
  if (releaseId && releaseId !== build.release_id)
    return <><ErrorBox key="build-feedback" message={t("common.notFound")} /></>;
  const job = build.jobs?.find((job) => job.id === selected) || build.jobs?.[0];
  function returnToChat(destination: Exclude<AgentDestination, "error">) {
    if (!origin || tab !== destination) return;
    return <Button type="button" className="build-chat-return" variant="ghost" size="sm"
      onClick={() => setTab("audit", origin)}>
      <ArrowLeft aria-hidden="true" />{t("ai.returnToChat")}
    </Button>;
  }
  const attempt = job && currentAttempt(job);
  const imageJob = job?.target_config.executor === "buildkit";
  const imageExecutions = build.image_executions?.filter(execution => execution.job_id === job?.id && execution.operation === "build") || [];
  const { images: imageOutputs } = buildOutputs(build);
  const displayed = logs.filter(
    (log) =>
      attempt && log.attempt_id === attempt.id &&
      (!filter || log.step === filter),
  );
  const active = [
    "resolving",
    "planning",
    "replanning",
    "needs_input",
    "queued",
    "running",
    "canceling",
  ].includes(build.status);
  const canRetry = !!job && ["failed", "lost", "canceled"].includes(job.status)
    && !["planning", "replanning", "needs_input"].includes(build.status)
    && canMutate && role !== "viewer";
  const noJobsDetail = t(build.status === "failed" ? "builds.configFailed"
    : build.status === "needs_input" ? "redesign.needsInput"
    : active ? "builds.readingConfig" : "builds.noJobsDetail");
  const targetSummary = buildTargetSummary(build);
  const commit = build.commit_sha ? short(build.commit_sha)
    : t(terminalBuild ? "process.commitNotPinned" : "builds.resolving");
  const agent = tab === "audit" && !!build.goal;
  const metadataExpanded = agent ? collapsedAgentBuildId !== id : expandedBuildId === id;
  const releaseLabel = t("releaseFlow.returnRelease", { version: build.release_version });
  const back = (
    <Link href={releasePath(projectSlug, build.release_id)} className="build-detail-back"
      aria-label={releaseLabel} title={agent ? releaseLabel : undefined}>
      <ArrowLeft size={13} aria-hidden="true" />
      {agent ? <span className="record-line">{build.release_version}</span> : releaseLabel}
    </Link>
  );
  return (
    <div className="build-detail">
      {!agent && back}
      <header className="build-detail-header" data-agent={agent ? "" : undefined}>
        <div className="build-detail-heading">
          <h1>{t("buildDetail.title", {number: build.number})}</h1>
          <Status value={build.status} />
          {build.error && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="max-sm:size-11 max-sm:p-0"
              aria-haspopup="dialog"
              aria-label={t("buildDetail.errorDetails")}
              title={t("buildDetail.errorDetails")}
              onClick={() => setErrorBuildId(id)}
            >
              <FileWarning aria-hidden="true" />
              <span className="hidden sm:inline">{t("buildDetail.errorDetails")}</span>
            </Button>
          )}
        </div>
        <div className="build-detail-source">
          {agent && back}
          <button className="build-detail-info" type="button" aria-expanded={metadataExpanded} aria-controls={metadataId}
            onClick={() => {
              if (agent) setCollapsedAgentBuildId(metadataExpanded ? id : undefined);
              else setExpandedBuildId(metadataExpanded ? undefined : id);
            }}>
            <GitBranch size={15} aria-hidden="true" />
            <span className="record-line" title={build.requested_ref}>{build.requested_ref}</span>
            <code className="record-line">{commit}</code>
            <span>{t("buildDetail.metadata")}</span>
            <ChevronDown size={15} aria-hidden="true" />
          </button>
        </div>
        {!readOnly && role !== "viewer" && active && (
          <Button
            variant="ghost"
            size="sm"
            className="build-detail-cancel text-destructive"
            onClick={() => void action(`/builds/${id}/cancel`)}
          >
            <Square aria-hidden="true" />
            {t("builds.cancel")}
          </Button>
        )}
      </header>
      <ErrorBox key="build-feedback" message={error || remote.error || release.error} />
      <ErrorBox message={activity.error} />
      {build.error && errorBuildId === id && (
        <Modal
          open
          onOpenChange={(open) => { if (!open) setErrorBuildId(undefined); }}
          title={t("buildDetail.errorDetails")}
          description={t("buildDetail.errorDescription", { number: build.number })}
        >
          <pre
            tabIndex={0}
            className="max-h-[50dvh] min-w-0 overflow-auto rounded-lg border border-border bg-secondary/60 p-4 font-mono text-code whitespace-pre-wrap [overflow-wrap:anywhere]"
          >{build.error}</pre>
          <div className="mt-3 flex justify-end"><CopyButton value={build.error} /></div>
        </Modal>
      )}
      <dl id={metadataId} className="build-detail-meta">
        <div>
          <dt><FolderGit2 aria-hidden="true" />{t("buildDetail.project")}</dt>
          <dd><span className="record-line" title={build.project_name}>{build.project_name}</span></dd>
        </div>
        <div>
          <dt><GitBranch aria-hidden="true" />{t("releaseFlow.source")}</dt>
          <dd><span className="record-line" title={build.requested_ref}>{build.requested_ref}</span></dd>
        </div>
        <div>
          <dt><GitCommitHorizontal aria-hidden="true" />{t("buildDetail.commit")}</dt>
          <dd>
            <code className="record-line" title={build.commit_sha || undefined}>
              {commit}
            </code>
            {build.commit_sha && <CopyButton value={build.commit_sha} />}
          </dd>
        </div>
        <div>
          <dt><Clock3 aria-hidden="true" />{t("buildDetail.duration")}</dt>
          <dd><span className="record-line">{elapsed(build.created_at, build.finished_at)}</span></dd>
        </div>
        <div>
          <dt><Target aria-hidden="true" />{t("buildDetail.targetsTab")}</dt>
          <dd><span className="record-line" title={targetSummary}>{targetSummary || "—"}</span></dd>
        </div>
        <div>
          <dt><CalendarDays aria-hidden="true" />{t("buildDetail.created")}</dt>
          <dd><time className="record-line" dateTime={build.created_at}>{date(build.created_at)}</time></dd>
        </div>
      </dl>
      <div ref={tabs} className="build-detail-tabs-wrap">
      <Tabs value={tab} onChange={setTab} label={t("redesign.buildTabs")} items={[
        { value: "process", label: t("process.tab") },
        { value: "timeline", label: t("timeline.tab") },
        { value: "execution", label: t("redesign.execution") },
        { value: "plan", label: t("redesign.plan") },
        { value: "targets", label: t("buildDetail.targetsTab") },
        { value: "audit", label: t(build.goal ? "ai.tab" : "audit.tab") },
        { value: "artifacts", label: t("redesign.output") },
      ]}>{activeTab => <>
        <div hidden={activeTab !== "process"}>
          {activity.error && <Button variant="secondary" size="sm" onClick={() => void activity.reload()}>{t("common.retry")}</Button>}
          <BuildProcess build={build} activity={activity.data} reply={activeTab === "process" && reply}
            returnToChat={returnToChat("process")}
            openConversation={() => { setReadingMode({ buildId: build.id, chat: true }); setTab("audit"); }} />
        </div>
        <div hidden={activeTab !== "timeline"}>
          <BuildTimeline key={id} build={build} activity={activity.data} failed={!!activity.error} retry={() => void activity.reload()} />
        </div>
        <div hidden={activeTab !== "execution"}>
          {!job ? <section className="panel">{returnToChat("execution")}<Empty title={t("builds.noJobs")} detail={noJobsDetail} /></section> :
          <div className="build-layout">
            <aside className="panel build-execution-sidebar">
          <SectionTitle title={t("builds.targets") + ((build.jobs?.length ?? 0) > 3 ? ` (${build.jobs?.length})` : "")}>
            {returnToChat("execution")}
          </SectionTitle>
          <div className="build-targets">
              {build.jobs?.map((target) => (
                <button
                  key={target.id}
                  type="button"
                  aria-pressed={job?.id === target.id}
                  className={cn(
                    "target-button",
                    job?.id === target.id && "selected",
                  )}
                  onClick={() => {
                    setSelected(target.id);
                    setFilter(undefined);
                  }}
                >
                  {target.target_config.executor === "buildkit" ? <Box size={15} aria-hidden="true" /> : <Package size={15} aria-hidden="true" />}
                  <div className="min-w-0 flex-1">
                    <div className="record-line font-mono text-code" title={target.target}>{target.target}</div>
                  </div>
                  <Status small value={target.status} />
                </button>
              ))}
          </div>
          {!imageJob && !!job.target_config.steps.length && <section className="build-execution-steps">
            <h2>{t("builds.steps")}</h2>
            {job.target_config.steps.map((step, index) => {
              const state = attempt?.steps.find(entry => entry.step_index === index
                && entry.name === step.name && entry.phase === step.phase);
              const phaseKey = `buildDetail.phases.${step.phase}`;
              return (
                <button
                  key={index}
                  type="button"
                  aria-pressed={filter === step.name}
                  className="build-execution-step"
                  onClick={() =>
                    setFilter(filter === step.name ? undefined : step.name)
                  }
                >
                  <span className="build-execution-step-name">{step.name}</span>
                  <span className="build-execution-step-meta">
                    <Status small value={state?.status || "not_started"} label={state ? undefined : t("process.states.not_started")} />
                    <span>{t.has(phaseKey) ? t(phaseKey) : step.phase}</span>
                    {state && <span className="ml-auto font-mono">{elapsed(state.started_at, state.finished_at)}</span>}
                    {state?.exit_code != null && <span>{t("buildDetail.exitCode")} <code>{state.exit_code}</code></span>}
                  </span>
                </button>
              );
            })}
          </section>}
          </aside>
          <div className="build-execution-main">
            {(!imageJob || canRetry || job.blocked_reason) && <div className="build-execution-context">
              <div className="build-execution-context-summary">
                {!imageJob && (attempt ? <span className="build-execution-node"><Server size={15} aria-hidden="true" />{attempt.node_name}</span>
                  : <span>{t(["queued", "leased", "running"].includes(job.status) ? "builds.matching" : "builds.noAttempts")}</span>)}
                {!imageJob && <span className="text-muted-foreground"><TargetPlatformLabel target={job.target_config} /></span>}
                {canRetry && <Button size="sm" variant="secondary" className="ms-auto max-sm:min-h-11" onClick={() => void action(`/jobs/${job.id}/retry`)}>
                  <RefreshCw />{t("builds.retry")}
                </Button>}
              </div>
              {job.blocked_reason && <p role="status" className="build-execution-error">{job.blocked_reason}</p>}
              {!imageJob && attempt?.error && <p role="status" className="build-execution-error">{attempt.error}</p>}
              {!imageJob && (attempt || job.placement) && <details className="build-detail-contract">
                <summary>{t("buildDetail.executionDetails")}</summary>
                {attempt && <dl className="build-execution-facts">
                  <div><dt>{t("buildDetail.attempt")}</dt><dd><code>{attempt.id}</code></dd></div>
                  <div><dt>{t("builds.lease")}</dt><dd>{date(attempt.lease_expires_at)}</dd></div>
                </dl>}
                {job.placement && <div className="build-execution-placement">
                  <p>{t("builds.placement")} · {job.placement.selected_reason || job.placement.reason || t("builds.placementQueued")}</p>
                  <ul>{job.placement.placement.candidates.map(candidate => <li key={candidate.node_id}><code>{candidate.node_id}</code> · {candidate.reason}</li>)}</ul>
                </div>}
              </details>}
            </div>}
          {imageJob ? <section className="panel"><SectionTitle title={t("images.build")} />
            {imageExecutions.length ? <ImageBuilds mode="execution" executions={imageExecutions} /> : <p className="p-5 text-sm text-muted-foreground">{t("images.noExecution")}</p>}
          </section> : !live ? <BuildLogHistory key={`${id}/${attempt?.id || ""}/${filter || ""}`}
            active={activeTab === "execution"} buildId={id} attemptId={attempt?.id} step={filter} /> : <section className="panel">
            <SectionTitle
              live
              title={
                filter
                  ? t("builds.filteredLogs", { step: filter })
                  : t("builds.logs")
              }
              detail={
                connected ? t("builds.connected") : t("builds.reconnecting")
              }
            >
              <div className="flex items-center gap-1">
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={
                    follow ? t("builds.pauseFollow") : t("builds.follow")
                  }
                  onClick={() => setFollow(!follow)}
                >
                  {follow ? <Pause /> : <Play />}
                </Button>
                <CopyButton value={displayed.map((log) => log.text).join("")} />
              </div>
            </SectionTitle>
            {clipped && (
              <div className="border-b border-border px-5 py-2 text-xs text-primary">
                {t("builds.clipped")}
              </div>
            )}
            <div
              className="log-console"
              ref={terminal}
              role="log"
              aria-label={t("builds.logLabel")}
              aria-live="off"
            >
              {displayed.length ? (
                displayed.map((log) => (
                  <span key={log.id}>
                    {!filter && (
                      <span className="mr-3 select-none text-log-muted">
                        [{log.step}]
                      </span>
                    )}
                    {log.text}
                  </span>
                ))
              ) : (
                <span className="flex items-center gap-2 text-muted-foreground">
                  <Terminal size={13} />
                  {active ? t("builds.waitingLogs") : t("builds.noLogs")}
                </span>
              )}
            </div>
          </section>}
          </div>
          </div>}
        </div>
        <div hidden={activeTab !== "plan"}>
          {build.goal ? <BuildPlanning key={build.id} build={build} reply={activeTab === "plan" && reply}
            returnToChat={returnToChat("plan")}
            explicitId={planChoice?.buildId === build.id ? planChoice.planId : null}
            selectPlan={planId => setPlanChoice(planId ? { buildId: build.id, planId } : undefined)} />
            : <Empty title={t("redesign.plan")} detail={t("builds.noConfig")} />}
      {(build.config_yaml || build.config_snapshot) && <details className="build-detail-contract build-config-snapshot">
        <summary>
          {t("builds.snapshot")}
        </summary>
        <pre className="log-console min-h-0">
          {build.config_yaml || JSON.stringify(build.config_snapshot, null, 2)}
        </pre>
      </details>}
        </div>
        <div hidden={activeTab !== "targets"}>
          <BuildRequestedTargets targets={build.target_requirements} version={build.release_version} />
        </div>
        <div hidden={activeTab !== "audit"}>
          <PlanningConversations build={build} active={activeTab === "audit"}
            resume={activeTab === "audit" ? origin : undefined}
            receipt={receipt}
            run={!receipt && activity.data?.build_id === build.id ? latestPlanningRun(activity.data) : undefined}
            conversation={readingMode && readingMode.buildId === id ? readingMode.chat : !!build.goal}
            onConversationChange={chat => {
              setReadingMode({ buildId: build.id, chat });
              if (origin) setTab("audit");
            }}
            reply={activeTab === "audit" ? chatReply : undefined} onQuote={activeTab === "audit" ? onQuote : undefined}
            progress={(responding, waiting) => (activeTab === "audit" || !!origin) && (receiptStatus ??
              <AgentProgress build={build} activity={activity.data} responding={responding} waiting={waiting}
                supplement={activeTab === "audit" ? supplement : undefined} open={openProgress} />)} />
        </div>
      <div className="build-detail-output" hidden={activeTab !== "artifacts"}>
        {build.artifacts?.length ? (
          <section className="panel">
            <SectionTitle title={t("releaseFlow.native")}>{returnToChat("artifacts")}</SectionTitle>
            <ArtifactTable artifacts={build.artifacts} />
          </section>
        ) : !imageOutputs.length ? (
          <section className="panel">
            {returnToChat("artifacts")}
            <Empty title={t("builds.noArtifacts")} detail={t("builds.noArtifactsDetail")} />
          </section>
        ) : null}
        {!!imageOutputs.length && <section className="panel">
          <SectionTitle title={t("releaseFlow.image")}>{!build.artifacts?.length && returnToChat("artifacts")}</SectionTitle>
          <ImageBuilds mode="output" executions={imageOutputs} registry={build.image_registry} />
        </section>}
        <BuildArtifactVerification
          key={id}
          build={build}
          activity={activity.data}
          waiting={release.data?.status === "draft" && awaitingArtifactVerification(build, activity.data)}
          retryAllowed={canMutate && role !== "viewer"}
          refresh={() => activity.reload({ progress: "background" })}
        />
      </div>
      </>}</Tabs>
      </div>
    </div>
  );
}

function BuildRequestedTargets({ targets, version }: { targets: BuildTarget[]; version: string }) {
  const { t } = useUI();
  if (!targets.length) return <section className="panel"><Empty title={t("buildDetail.targetsTab")} detail={t("buildDetail.noTargets")} /></section>;
  return <ul className="build-requested-targets" role="list" aria-label={t("buildDetail.target")}>
    {targets.map(target => {
      const image = target.kind === "image";
      const Icon = image ? Box : Package;
      return <li className="panel build-requested-target" key={target.key}>
        <header>
          <span className="build-target-kind-icon"><Icon size={18} aria-hidden="true" /></span>
          <div className="min-w-0">
            <h2 className="record-line font-mono" title={target.key}>{target.key}</h2>
            <span>{t(image ? "releaseFlow.image" : "releaseFlow.native")}</span>
          </div>
        </header>
        <dl>
          <div>
            <dt>{t("releaseFlow.platforms")}</dt>
            <dd>{image ? target.platforms.join(" · ")
              : <>{target.application_platform || t("builds.nonApplication")} · <code>{target.os}/{target.arch}</code></>}</dd>
          </div>
          <div>
            <dt>{t("releaseFlow.deliveryName")}</dt>
            <dd>{image ? <code>{version}</code>
              : <><code>{target.artifact_key || target.key}</code> · {target.format_suffix || t("releaseFlow.detectSuffix")}</>}</dd>
          </div>
        </dl>
      </li>;
    })}
  </ul>;
}
