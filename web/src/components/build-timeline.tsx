/**
 * [INPUT]: 依赖构建活动快照、配对区间和共享状态标签。
 * [OUTPUT]: 按开始时间列出事件，就地展开证据。比例图展示耗时和并发。
 * [POS]: 构建详情的时间线标签，共用选中事件并保留比例图缩放。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Activity, BrainCircuit, ChartGantt, ChevronDown, FolderGit2, Hammer, List, Maximize, Minus, MousePointer2, PackageCheck, Plus, Workflow } from "lucide-react";
import { Loading, SkeletonBlock, Status } from "@/components/common";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import type { BuildActivity } from "@/lib/build-activity";
import { buildTimeline, type TimelineItem } from "@/lib/build-timeline";
import type { Build } from "@/lib/types";
import { bytes } from "@/lib/utils";

const stages = ["build", "source", "planning", "dispatch", "execution", "artifacts"] as const;
const stageIcons = {
  build: Activity, source: FolderGit2, planning: BrainCircuit,
  dispatch: Workflow, execution: Hammer, artifacts: PackageCheck,
};
const zoomLevels = [1, 2, 4, 8];
const eventSize = 44;
const trackHeight = 48;

function duration(ms: number) {
  if (ms === 0) return "0 s";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${ms / 1000} s`;
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return [hours && `${hours}h`, minutes % 60 && `${minutes % 60}m`, seconds % 60 && `${seconds % 60}s`].filter(Boolean).join(" ");
}

function tickStep(span: number, divisions: number) {
  const unit = Math.max(1, 10 ** Math.floor(Math.log10(span / divisions)));
  const multiple = [1, 2, 2.5, 5].find(value => value * unit * divisions >= span) ?? 10;
  return Math.ceil(multiple * unit);
}

function trackPositions(items: TimelineItem[], origin: number, pixelsPerMs: number) {
  const boxes = items.map(item => {
    const rangeWidth = ((item.end ?? item.start) - item.start) * pixelsPerMs;
    const width = Math.max(eventSize, rangeWidth);
    const inset = (width - rangeWidth) / 2;
    const left = (item.start - origin) * pixelsPerMs - inset;
    return { item, left, width, rangeWidth, inset };
  });

  const available: number[] = [];
  return boxes.map(box => {
    const free = available.findIndex(end => end <= box.left);
    const track = free === -1 ? available.length : free;
    available[track] = box.left + box.width + 2;
    return { ...box, track };
  });
}

export function BuildTimeline({ build, activity, failed, retry }: {
  build: Build;
  activity?: BuildActivity;
  failed: boolean;
  retry: () => void;
}) {
  const { t, locale } = useUI();
  const detailId = useId();
  const [view, setView] = useState<"list" | "chart">("list");
  const [level, setLevel] = useState(0);
  const [selected, setSelected] = useState<string>();
  const [viewportWidth, setViewportWidth] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  const zoomAnchor = useRef<number | null>(null);
  const timeline = useMemo(() => activity && buildTimeline(build, activity), [build, activity]);
  const hasEvents = !!timeline?.items.length;
  const showChart = hasEvents && view === "chart";
  useEffect(() => {
    const element = scroll.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth) setViewportWidth(element.clientWidth);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [showChart]);
  const clock = useMemo(() => new Intl.DateTimeFormat(locale, {
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }), [locale]);

  const zoom = zoomLevels[level];
  const naturalWidth = viewportWidth || 744;
  const compact = naturalWidth < 520;
  const labelWidth = compact ? 98 : 144;
  const inset = compact ? 24 : 36;
  const windowWidth = naturalWidth - labelWidth;
  const plotWidth = Math.max(1, windowWidth * zoom - 2 * inset);
  useLayoutEffect(() => {
    if (scroll.current && zoomAnchor.current !== null) {
      scroll.current.scrollLeft = Math.max(0, inset + zoomAnchor.current * plotWidth - windowWidth / 2);
      zoomAnchor.current = null;
    }
  }, [inset, plotWidth, windowWidth]);

  if (!timeline || !activity) return failed ? <Button variant="secondary" onClick={retry}>{t("common.retry")}</Button> : (
    <Loading>
      <div className="build-timeline panel">
        <div className="build-timeline-toolbar">
          <SkeletonBlock className="h-8 w-40" />
        </div>
        {[0, 1, 2].map(row => <div className="build-timeline-list-skeleton" key={row}>
          <SkeletonBlock className="w-16" />
          <SkeletonBlock className="h-4 w-2/5" />
        </div>)}
      </div>
    </Loading>
  );
  if (!hasEvents) return <p className="notice">{t("timeline.empty")}</p>;

  const elapsed = Math.max(0, timeline.end - timeline.start);
  const span = Math.max(1, elapsed);
  const step = tickStep(span, Math.max(2, Math.floor(plotWidth / (compact ? 70 : 108))));
  const ticks = Array.from({ length: Math.floor(span / step) + 1 }, (_, i) => i * step);
  const position = (offset: number) => `${offset / span * 100}%`;
  const active = timeline.items.find(item => item.id === selected);
  const selection = active ? position(active.start - timeline.start) : undefined;
  const chartStyle = {
    width: labelWidth + windowWidth * zoom,
    "--timeline-axis-inset": `${inset}px`,
    "--timeline-major": position(step),
    "--timeline-minor": position(step / 5),
    "--timeline-selection": selection,
  } as CSSProperties;
  function label(item: TimelineItem) {
    if (item.event.details.step) return item.event.details.step;
    const action = item.event.action;
    if (item.end !== undefined) {
      if (action === "planning_finished") return t("process.stages.planning");
      if (action === "acp_diagnostic_finished") return t("timeline.acpDiagnostic");
      if (action === "acp_preflight_finished") return t("timeline.acpPreflight");
      if (action === "acp_source_trial_finished") return t("timeline.acpSourceTrial");
      if (action === "acp_maintenance_finished") return t("timeline.acpMaintenance");
      if (action === "acp_artifact_smoke_finished") return t("acp.verifyNative");
      if (action === "artifact_verification_finished") return t("artifactVerification.title");
      if (action === "execution_finished") return t("process.stages.execution");
      if (action === "image_finished") return t("timeline.imageBuild");
    }
    const key = `process.actions.${action}`;
    return t.has(key) ? t(key) : action;
  }

  function stageLabel(stage: TimelineItem["stage"]) {
    return stage === "build" ? t("timeline.lifecycle") : t(`process.stages.${stage}`);
  }

  function changeZoom(next: number) {
    if (scroll.current) {
      zoomAnchor.current = next === 0 ? 0 : Math.max(0, Math.min(1,
        (scroll.current.scrollLeft + windowWidth / 2 - inset) / plotWidth,
      ));
    }
    setLevel(next);
  }

  return (
    <section className="build-timeline panel" aria-label={t("timeline.tab")}>
      <header className="build-timeline-toolbar">
        <div className="build-timeline-views" role="group" aria-label={t("timeline.views")}>
          <Button type="button" size="sm" variant="ghost" aria-pressed={view === "list"} onClick={() => setView("list")}>
            <List aria-hidden="true" />{t("timeline.listView")}
          </Button>
          <Button type="button" size="sm" variant="ghost" aria-pressed={view === "chart"} onClick={() => setView("chart")}>
            <ChartGantt aria-hidden="true" />{t("timeline.chartView")}
          </Button>
        </div>
        {showChart && <div className="build-timeline-controls" role="group" aria-label={t("timeline.zoom")}>
          <Button size="icon" variant="ghost" aria-label={t("timeline.zoomOut")} title={t("timeline.zoomOut")} disabled={level === 0} onClick={() => changeZoom(level - 1)}><Minus aria-hidden="true" /></Button>
          <span className="build-timeline-zoom" aria-live="polite">{zoom}×</span>
          <Button size="icon" variant="ghost" aria-label={t("timeline.zoomIn")} title={t("timeline.zoomIn")} disabled={level === zoomLevels.length - 1} onClick={() => changeZoom(level + 1)}><Plus aria-hidden="true" /></Button>
          <Button size="icon" variant="ghost" aria-label={t("timeline.fit")} title={t("timeline.fit")} disabled={level === 0} onClick={() => changeZoom(0)}><Maximize aria-hidden="true" /></Button>
        </div>}
      </header>
      {activity.truncated && <p className="build-timeline-notice">{t("timeline.truncated")}</p>}
      {failed && <div className="build-timeline-notice"><Button variant="secondary" size="sm" onClick={retry}>{t("common.retry")}</Button></div>}
      {showChart ? <>
        <div className="build-timeline-scroll" ref={scroll} tabIndex={0} role="region" aria-label={t("timeline.chart")}
          style={{ "--timeline-label-width": `${labelWidth}px` } as CSSProperties}>
          <div className="build-timeline-chart" style={chartStyle} data-selected={!!active}>
            <div className="build-timeline-row build-timeline-ruler">
              <span className="build-timeline-name">{t("timeline.elapsed")}</span>
              <div className="build-timeline-track" aria-hidden="true">
                <div className="build-timeline-axis">
                  {ticks.map(tick => <span key={tick} style={{ left: position(tick) }}>{duration(tick)}</span>)}
                </div>
              </div>
            </div>
            {stages.map(stage => {
              const positions = trackPositions(timeline.items.filter(item => item.stage === stage), timeline.start, plotWidth / span);
              if (!positions.length) return null;
              const stackSize = Math.max(...positions.map(({ track }) => track + 1));
              const heading = stageLabel(stage);
              const Icon = stageIcons[stage];
              return (
                <div className="build-timeline-row" key={stage} data-stage={stage} data-active={active?.stage === stage}>
                  <div className="build-timeline-name">
                    <Icon size={15} aria-hidden="true" /><span title={heading}>{heading}</span>
                  </div>
                  <div className="build-timeline-track" style={{ minHeight: stackSize * trackHeight }}>
                    <div className="build-timeline-axis">
                      {positions.map(({ item, track, left, width, rangeWidth, inset }) => {
                        const interval = item.end === undefined ? 0 : item.end - item.start;
                        const name = label(item);
                        const offset = duration(item.start - timeline.start);
                        const caption = `${name} · +${offset}${interval ? ` · ${duration(interval)}` : ""}`;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            className="build-timeline-event"
                            data-kind={interval ? "range" : "point"}
                            data-state={item.event.status}
                            aria-label={caption}
                            aria-pressed={selected === item.id}
                            title={caption}
                            style={{ top: (trackHeight - eventSize) / 2 + track * trackHeight, left, width }}
                            onFocus={event => {
                              if (event.currentTarget.matches(":focus-visible")) {
                                event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
                              }
                            }}
                            onClick={() => setSelected(item.id)}
                          >
                            {interval > 0 && (
                              <span className="build-timeline-bar" style={{ left: inset, width: rangeWidth }}>
                                {rangeWidth >= 44 && <span>{name}</span>}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        <div aria-live="polite">
          {active ? <TimelineEvidence item={active} clock={clock} name={label(active)} /> :
            <p className="build-timeline-detail build-timeline-detail-hint"><MousePointer2 size={16} aria-hidden="true" />{t("timeline.selectEvent")}</p>}
        </div>
      </> : (
        <ol className="build-timeline-list" role="list" aria-label={t("timeline.listView")}>
          {timeline.items.map((item, index) => {
            const startsStage = timeline.items[index - 1]?.stage !== item.stage;
            const expanded = item.id === selected;
            const Icon = stageIcons[item.stage];
            const name = label(item);
            const target = item.event.details.target;
            const offset = `+${duration(item.start - timeline.start)}`;
            const elapsed = item.end === undefined ? undefined : duration(item.end - item.start);
            return (
              <li key={item.id}>
                {startsStage && (
                  <h3 className="build-timeline-list-stage"><Icon size={15} aria-hidden="true" />{stageLabel(item.stage)}</h3>
                )}
                <button
                  type="button"
                  className="build-timeline-list-event"
                  aria-expanded={expanded}
                  aria-controls={expanded ? detailId : undefined}
                  onClick={() => setSelected(expanded ? undefined : item.id)}
                >
                  <time className="build-timeline-list-offset" dateTime={new Date(item.start).toISOString()}>{offset}</time>
                  <span className="build-timeline-list-copy">
                    <span className="build-timeline-list-title" title={name}>{name}</span>
                    {target && <span className="build-timeline-list-target" title={target}>{target}</span>}
                  </span>
                  <span className="build-timeline-list-meta">
                    <Status small value={item.event.status} />
                    {elapsed && <span className="build-timeline-list-duration">{t("timeline.interval", { duration: elapsed })}</span>}
                  </span>
                  <ChevronDown className="build-timeline-list-chevron" size={15} aria-hidden="true" />
                </button>
                {expanded && <div id={detailId}><TimelineEvidence item={item} clock={clock} /></div>}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function TimelineEvidence({ item: active, clock, name }: { item: TimelineItem; clock: Intl.DateTimeFormat; name?: string }) {
  const { t } = useUI();
  const probes = Object.entries(active.event.details.preflight_observation ?? {});
  const trial = active.event.details.source_trial_observation;
  const maintenance = active.event.details.maintenance_observation;
  return (
    <div className="build-timeline-detail">
      {name && <div className="build-timeline-detail-heading"><h3>{name}</h3><Status small value={active.event.status} /></div>}
      <dl>
        <div><dt>{t(active.end === undefined ? "timeline.time" : "timeline.start")}</dt><dd>{clock.format(active.start)}</dd></div>
        {active.end !== undefined && <>
          <div><dt>{t("timeline.end")}</dt><dd>{clock.format(active.end)}</dd></div>
          <div><dt>{t("buildDetail.duration")}</dt><dd>{duration(active.end - active.start)}</dd></div>
        </>}
        {active.event.details.target && <div><dt>{t("buildDetail.targetsTab")}</dt><dd>{active.event.details.target}</dd></div>}
        {active.event.details.actor && <div><dt>{t("process.actor")}</dt><dd>{active.event.details.actor}</dd></div>}
        {active.event.details.node_id && <div><dt>{t("nodes.nodeId")}</dt><dd>{active.event.details.node_id}</dd></div>}
        {active.event.details.adapter_id && <div><dt>{t("timeline.acpAdapter")}</dt><dd>{active.event.details.adapter_id}</dd></div>}
        {!!active.event.details.evidence_ids?.length && <div><dt>{t("timeline.acpEvidence")}</dt><dd>{active.event.details.evidence_ids.join(", ")}</dd></div>}
        {active.event.details.source_trial_recipe && <div><dt>{t("timeline.trialRecipe")}</dt><dd>{active.event.details.source_trial_recipe}</dd></div>}
        {trial && <>
          <div><dt>{t("buildDetail.exitCode")}</dt><dd>{trial.exit_code ?? t("timeline.noExitCode")}</dd></div>
          <div><dt>{t("audit.sourceDigest")}</dt><dd className="font-mono">{trial.source_digest}</dd></div>
        </>}
        {maintenance?.kind === "reclaim_cache" && <>
          <div><dt>{t("timeline.reclaimedCache")}</dt><dd>{maintenance.id}</dd></div>
          <div><dt>{t("timeline.freeSpaceBefore")}</dt><dd>{bytes(maintenance.before_bytes)}</dd></div>
          <div><dt>{t("timeline.freeSpaceAfter")}</dt><dd>{bytes(maintenance.after_bytes)}</dd></div>
        </>}
        {maintenance?.kind === "prepare_dependency" && <>
          <div><dt>{t("timeline.preparedDependency")}</dt><dd>{maintenance.id} · {maintenance.version}</dd></div>
          <div><dt>{t("artifactVerification.digest")}</dt><dd className="font-mono">{maintenance.sha256}</dd></div>
          <div><dt>{t("artifactVerification.size")}</dt><dd>{bytes(maintenance.size_bytes)}</dd></div>
        </>}
        {active.event.details.artifact_id && <div><dt>{t("artifactVerification.artifact")}</dt><dd>{active.event.details.artifact_id}</dd></div>}
        {active.event.details.verification_rule && <div><dt>{t("artifactVerification.rule")}</dt><dd>{active.event.details.verification_rule}</dd></div>}
        {active.event.details.sha256 && active.event.details.artifact_id && <div><dt>{t("artifactVerification.digest")}</dt><dd className="font-mono">{active.event.details.sha256}</dd></div>}
        {active.event.details.artifact_size != null && <div><dt>{t("artifactVerification.size")}</dt><dd>{bytes(active.event.details.artifact_size)}</dd></div>}
      </dl>
      {active.event.details.summary && <p className="mt-3 whitespace-pre-wrap wrap-anywhere text-foreground">{active.event.details.summary}</p>}
      {probes.length > 0 && (
        <div className="build-timeline-probes">
          <h4>{t("timeline.preflightProbes")}</h4>
          <dl>
            {probes.map(([id, probe]) => (
              <div key={id}>
                <dt>{id}</dt>
                <dd>
                  {t(`nodeActions.probes.${probe.status}`)}
                  {probe.version && ` · ${probe.version}`}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}
