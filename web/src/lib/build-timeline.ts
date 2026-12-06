/**
 * [INPUT]: 依赖构建时间、有界活动记录和制品核验记录。
 * [OUTPUT]: 将成对的事件映射为区间，将独立事件映射为标记。
 * [POS]: 时间线的数据边界，按运行代次、尝试、步骤和 ACP 工单配对。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ActivityEvent, BuildActivity } from "@/lib/build-activity";
import type { Build } from "@/lib/types";

export type TimelineItem = {
  id: string;
  event: ActivityEvent;
  start: number;
  end?: number;
  stage: ActivityEvent["stage"];
};

const pairs: Record<string, readonly [string, "start" | "end"]> = {
  planning_started: ["planning", "start"],
  planning_finished: ["planning", "end"],
  acp_diagnostic_started: ["acp", "start"],
  acp_diagnostic_finished: ["acp", "end"],
  acp_preflight_started: ["acp", "start"],
  acp_preflight_finished: ["acp", "end"],
  acp_source_trial_started: ["acp", "start"],
  acp_source_trial_finished: ["acp", "end"],
  acp_artifact_smoke_started: ["acp", "start"],
  acp_artifact_smoke_finished: ["acp", "end"],
  acp_maintenance_started: ["acp", "start"],
  acp_maintenance_finished: ["acp", "end"],
  artifact_verification_queued: ["artifact_verification", "start"],
  artifact_verification_finished: ["artifact_verification", "end"],
  execution_started: ["execution", "start"],
  execution_finished: ["execution", "end"],
  step_started: ["step", "start"],
  step_finished: ["step", "end"],
  image_preparing: ["image", "start"],
  image_finished: ["image", "end"],
};

function pairing(event: ActivityEvent): readonly [string, "start" | "end"] | undefined {
  const { action, details, id, status } = event;
  if (action.startsWith("source_") && details.sequence != null) {
    const execution = id.slice(0, id.lastIndexOf("/"));
    if (execution && ["running", "succeeded"].includes(status)) {
      return [`${execution}/${action}`, status === "running" ? "start" : "end"];
    }
  }
  const pair = Object.hasOwn(pairs, action) ? pairs[action] : undefined;
  if (!pair) return;
  const [kind, edge] = pair;
  const identity = kind === "planning" || kind === "artifact_verification" ? details.run_id
    : kind === "acp" ? details.task_id
    : kind === "image" ? details.execution_id
    : kind === "execution" ? details.attempt_id
    : id.startsWith("step/") && details.attempt_id ? id.slice(0, id.lastIndexOf("/")) : undefined;
  if (identity) return [`${kind}/${identity}`, edge];
}

export function buildTimeline(build: Build, activity: BuildActivity) {
  const verificationEvents = (activity.artifact_verifications ?? []).flatMap(item => {
    const event: ActivityEvent = {
      id: `artifact-verification/${item.run_id}`,
      stage: "artifacts",
      action: "artifact_verification_queued",
      status: item.finished_at ? "queued" : item.state,
      created_at: item.created_at,
      details: {
        run_id: item.run_id, artifact_id: item.artifact_id, target: item.target,
        sha256: item.sha256, verification_rule: item.rule, artifact_size: item.evidence?.size,
        summary: item.error ?? undefined,
      },
    };
    if (!item.finished_at) return [event];
    return [event, {
      ...event, id: `${event.id}/finished`, action: "artifact_verification_finished",
      status: item.state, created_at: item.finished_at,
    }];
  });
  const events = [...activity.events, ...verificationEvents]
    .map(event => ({ id: event.id, event, start: Date.parse(event.created_at), stage: event.stage }))
    .filter(item => Number.isFinite(item.start))
    .sort((left, right) => left.start - right.start);
  const items: TimelineItem[] = [];
  const pending = new Map<string, TimelineItem>();
  for (const item of events) {
    const match = pairing(item.event);
    if (!match) {
      items.push(item.event.action === "created" ? { ...item, stage: "build" } : item);
      continue;
    }
    const [key, edge] = match;
    const started = pending.get(key);
    if (edge === "start") {
      if (started) items.push(started);
      pending.set(key, item);
    } else {
      if (started) {
        items.push({ ...item, id: started.id, start: started.start, end: item.start });
        pending.delete(key);
      } else {
        items.push(item);
      }
    }
  }
  items.push(...pending.values());
  items.sort((left, right) => left.start - right.start);
  const created = Date.parse(build.created_at);
  const first = events[0]?.start ?? 0;
  const start = Number.isFinite(created) ? Math.min(created, events[0]?.start ?? created) : first;
  const last = events.at(-1)?.start ?? start;
  const boundary = Date.parse(build.finished_at ?? activity.generated_at);
  const end = Math.max(last, Number.isFinite(boundary) ? boundary : last);
  return { start, end, items };
}
