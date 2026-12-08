/**
 * [INPUT]: 依赖计划身份、规划历史、实时摘要、澄清接口和 Markdown 正文组件。
 * [OUTPUT]: 展示计划摘要、目标方案、折叠参考资料和澄清草稿。
 * [POS]: 构建详情的计划标签。版本选择与主体规划统计位于同一栏。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, ChevronRight, FileText } from "lucide-react";
import { useUI } from "@/components/providers";
import { ErrorBox, Field, Loading, SkeletonBlock, Status } from "@/components/common";
import { BuildPlanTarget, PlanCode } from "@/components/build-plan-target";
import { SubmitForm } from "@/components/forms";
import { Textarea } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { MarkdownBody } from "@/components/ui/markdown-body";
import { mutation, useRemote } from "@/lib/api";
import { isBuildTerminal } from "@/lib/build-state";
import type { Build, PlanRevision, PlanningHistory, User } from "@/lib/types";

function PlanSummary({ summary }: { summary: string }) {
  const { t } = useUI();
  const id = useId();
  const text = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const element = text.current;
    const body = element?.firstElementChild;
    if (!element || !body || expanded) return;
    const measure = () => setOverflow(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(body);
    return () => observer.disconnect();
  }, [summary, expanded]);
  return (
    <section className="build-plan-summary" aria-labelledby={`${id}-title`}>
      <header className="build-plan-summary-header">
        <h3 id={`${id}-title`}><FileText size={16} aria-hidden="true" />{t("buildDetail.summary")}</h3>
        {(overflow || expanded) && (
          <Button type="button" variant="ghost" size="sm" aria-expanded={expanded} aria-controls={id}
            onClick={() => setExpanded(value => !value)}>
            {t(expanded ? "buildDetail.collapseSummary" : "buildDetail.expandSummary")}
            <ChevronDown aria-hidden="true" />
          </Button>
        )}
      </header>
      <div id={id} ref={text} className="build-plan-summary-text" data-expanded={expanded}
        data-overflow={overflow} onFocusCapture={() => { if (overflow) setExpanded(true); }}>
        <MarkdownBody source={summary} />
      </div>
    </section>
  );
}

function PlanContents({ plan, build, plans, currentView, selectedTarget, selectTarget }: {
  plan: PlanRevision; build: Build; plans: PlanRevision[]; currentView: boolean;
  selectedTarget: string | null; selectTarget: (target: string) => void;
}) {
  const { t } = useUI();
  const targets = Object.entries(plan.contents.recipe.targets);
  const hasTargetChoice = targets.length > 1;
  const active = targets.some(([name]) => name === selectedTarget) ? selectedTarget : targets[0]?.[0];
  return <>
    <PlanSummary summary={plan.contents.summary} />
    <div className={hasTargetChoice ? "build-plan-workspace" : undefined} role="region" aria-label={t("buildDetail.scheme")}>
      {hasTargetChoice && <>
        <nav className="build-plan-nav" aria-label={t("buildDetail.target")}>
          <h3 className="build-plan-nav-label">{t("buildDetail.targets", { count: targets.length })}</h3>
          {targets.map(([name]) => (
            <button type="button" className="build-plan-nav-item" aria-pressed={active === name} key={name} onClick={() => selectTarget(name)}>
              <span className="record-line build-plan-nav-name" title={name}>{name}</span>
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          ))}
        </nav>
        <div className="build-plan-mobile-target">
          <span className="text-xs text-muted-foreground">{t("buildDetail.target")}</span>
          <Select aria-label={t("buildDetail.target")} value={active || ""} onChange={event => selectTarget(event.target.value)}>
            {targets.map(([name]) => <option key={name} value={name}>{name}</option>)}
          </Select>
        </div>
      </>}
      <div className="build-plan-targets">{targets.map(([name, target]) => <section key={name} hidden={active !== name} data-target={name} aria-label={name}>
        <BuildPlanTarget name={name} target={target} plan={plan} build={build} plans={plans} currentView={currentView} />
      </section>)}</div>
    </div>
  </>;
}

function PlanReferences({ plan, goal, sourceManifest }: { plan?: PlanRevision; goal?: string | null; sourceManifest?: string | null }) {
  const { t } = useUI();
  const evidence = plan?.contents.evidence;
  if (!plan && !goal && !sourceManifest) return null;
  return <div className="build-plan-secondary">
    {goal && <details className="build-plan-fold">
      <summary><ChevronRight size={16} aria-hidden="true" />{t("buildDetail.originalGoal")}</summary>
      <p>{goal}</p>
    </details>}
    {(sourceManifest || !!evidence?.length) && <details className="build-plan-fold">
      <summary><ChevronRight size={16} aria-hidden="true" />{evidence?.length
        ? t("buildDetail.evidence", { count: evidence.length })
        : t("buildDetail.sourceDetails")}</summary>
      {sourceManifest && <p>{t("ai.sourceManifest")} <code>{sourceManifest}</code></p>}
      {!!evidence?.length && <ul>{evidence.map((item, index) => (
        <li key={`${item.path}/${index}`}><code className="text-foreground">{item.path}</code><p>{item.reason}</p></li>
      ))}</ul>}
    </details>}
    {!!plan?.contents.scripts.length && <details className="build-plan-fold">
      <summary><ChevronRight size={16} aria-hidden="true" />{t("buildDetail.scripts", { count: plan.contents.scripts.length })}</summary>
      <div className="space-y-3">{plan.contents.scripts.map(script => <PlanCode key={script.name} value={script.content} label={script.name} />)}</div>
    </details>}
    {plan && (
      <details className="build-plan-fold">
        <summary><ChevronRight size={16} aria-hidden="true" />{t("buildDetail.rawPlan")}</summary>
        <PlanCode value={JSON.stringify(plan.contents, null, 2)} label={t("buildDetail.rawPlan")} />
      </details>
    )}
  </div>;
}

function mergePlans(previous: PlanRevision[], incoming: PlanRevision[]) {
  return [...new Map([...previous, ...incoming].map(plan => [plan.id, plan])).values()].sort((a, b) => b.revision - a.revision);
}

export function BuildPlanning({ build, user, refresh }: { build: Build; user: User; refresh: () => Promise<void> }) {
  const { t, number, date } = useUI();
  const terminal = isBuildTerminal(build.status);
  const history = useRemote<PlanningHistory>(`/builds/${build.id}/plans`, data => {
    const synchronized = !build.current_plan_id || data?.plans.some(plan => plan.id === build.current_plan_id);
    return terminal && synchronized ? false : 3000;
  });
  const previous = useRef({ id: build.id, terminal });
  const [known, setKnown] = useState<{ buildId: string; plans: PlanRevision[] }>({ buildId: build.id, plans: [] });
  const [choice, setChoice] = useState<{ buildId: string; id: string | null }>({ buildId: build.id, id: null });
  const [retained, setRetained] = useState<{ buildId: string; plan?: PlanRevision }>({ buildId: build.id });
  const [selectedTarget, setSelectedTarget] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");
  const explicitId = choice.buildId === build.id ? choice.id : null;
  const plans = mergePlans(known.buildId === build.id ? known.plans : [], history.data?.plans || []);
  const selectedId = explicitId ?? build.current_plan_id;
  const selected = plans.find(plan => plan.id === selectedId);
  const plan = selected ?? (retained.buildId === build.id ? retained.plan : undefined) ?? plans[0];
  const current = plans.find(entry => entry.id === build.current_plan_id);
  const syncing = Boolean(history.data && (
    (build.current_plan_id && !history.data.plans.some(entry => entry.id === build.current_plan_id))
    || (!build.current_plan_id && history.data.plans.length > 0)
    || (current && history.data.plans.some(entry => entry.revision > current.revision))
  ));
  useEffect(() => {
    if (history.data) setKnown(value => ({ buildId: build.id, plans: mergePlans(value.buildId === build.id ? value.plans : [], history.data!.plans) }));
  }, [build.id, history.data]);
  useEffect(() => {
    if (selected) setRetained({ buildId: build.id, plan: selected });
  }, [build.id, selected]);
  useEffect(() => {
    if (terminal && previous.current.id === build.id && !previous.current.terminal) void history.reload({ progress: "background" });
    previous.current = { id: build.id, terminal };
  }, [build.id, terminal, history.reload]);

  const run = history.data?.runs.findLast(run => !["placement", "artifact_verification"].includes(run.purpose));
  const activeRun = run && !terminal && !["canceling", "needs_input"].includes(build.status) && ["queued", "leased"].includes(run.state);
  const runtime = activeRun ? run.runtime : undefined;
  const runtimeUnavailable = activeRun && !runtime && run.runtime_unavailable;
  const state = runtime?.status === "provisioning" ? "preparing" : runtime?.status || run?.state;
  const emptyHint = build.status === "needs_input" ? "ai.clarificationHint"
    : build.status === "failed" ? "ai.noPlanFailed"
    : build.status === "canceled" ? "ai.noPlanCanceled"
    : terminal ? "ai.noPlan" : "ai.planningHint";
  const revisionLabel = (entry: PlanRevision) => `${t("ai.version", { version: entry.revision })} · ${date(entry.created_at)}${entry.id === build.current_plan_id ? ` · ${t("buildDetail.currentRevision")}` : ""}`;
  const currentOption = build.current_plan_id || "current";
  return <section className="panel mb-6 min-w-0 build-plan">
    <header className="build-plan-header">
      <div className="build-plan-heading">
        <h2>{t("ai.plan")}</h2>
        {state && <Status value={state} small />}
        {run && <div className="build-plan-stats">
          <span>{t(runtimeUnavailable ? "ai.confirmedCallCount" : "ai.callCount", { count: runtime?.calls ?? run.calls })}</span>
          <span>{t("ai.tokens", { count: number((runtime?.usage ?? run.usage)?.totalTokens || 0) })}</span>
        </div>}
      </div>
      {!!plans.length && <div className="build-plan-revision">
        <Select aria-label={t("buildDetail.planRevision")} value={explicitId ?? currentOption} onChange={event => setChoice({ buildId: build.id, id: event.target.value === currentOption ? null : event.target.value })}>
          {!current && <option value={currentOption}>{t("buildDetail.currentRevision")} · {t("buildDetail.syncing")}</option>}
          {plans.map(entry => <option key={entry.id} value={entry.id}>{revisionLabel(entry)}</option>)}
        </Select>
      </div>}
    </header>
    <div className="build-plan-body">
      <ErrorBox message={history.error} />
      {build.status === "needs_input" && build.clarification && <div className="build-plan-clarification">
        <div><h3>{t("buildDetail.clarification")}</h3><p className="whitespace-pre-wrap">{build.clarification.question}</p></div>
        {user.role !== "viewer" && <SubmitForm label={t("ai.continue")} onSubmit={async form => {
          await mutation(`/builds/${build.id}/clarifications`, { answer: String(form.get("answer") || "") });
          setAnswer("");
          await refresh();
          await history.reload();
        }}><Field label={t("ai.answer")}><Textarea name="answer" required maxLength={8000} value={answer} onChange={event => setAnswer(event.target.value)} /></Field></SubmitForm>}
      </div>}
      {runtimeUnavailable && <p className="text-xs text-muted-foreground" role="status">{t("ai.runtimeUnavailable")}</p>}
      {run?.error && <p className="text-sm text-muted-foreground">{run.error}</p>}
      {syncing && <p className="build-plan-sync" role="status"><span>{t("buildDetail.syncing")}</span>{plan && plan.id !== build.current_plan_id && <span className="ml-2">{t("buildDetail.displayedRevision", { revision: plan.revision })}</span>}</p>}
      {explicitId && <p className="build-plan-historical">{t("buildDetail.historicalRevision")}</p>}
      {plan ? <PlanContents key={plan.id} plan={plan} build={build} plans={plans} currentView={!explicitId && plan.id === build.current_plan_id} selectedTarget={selectedTarget} selectTarget={setSelectedTarget} /> : !history.data ? !history.error && <Loading>
        <div className="build-plan-summary space-y-3">
          <SkeletonBlock className="w-24" /><SkeletonBlock className="w-4/5" /><SkeletonBlock className="w-3/5" />
        </div>
        <div className="build-plan-workspace">
          <div className="build-plan-nav space-y-3"><SkeletonBlock className="w-16" /><SkeletonBlock className="h-12 w-full" /></div>
          <div className="build-plan-mobile-target"><SkeletonBlock className="h-10 w-full" /></div>
          <div className="build-plan-targets space-y-3">
            <SkeletonBlock className="h-4 w-32" /><SkeletonBlock className="h-9 w-full" /><SkeletonBlock className="h-9 w-full" />
          </div>
        </div>
      </Loading> : <p className="build-plan-empty">{t(emptyHint)}</p>}
      <PlanReferences plan={plan} goal={build.goal} sourceManifest={build.source_manifest_id} />
    </div>
  </section>;
}
