/**
 * [INPUT]: 依赖触发规则合同、项目授权平台和构建目标编辑器。
 * [OUTPUT]: 编辑事件条件、版本策略与完整构建模板。
 * [POS]: 构建触发弹窗的规则字段。事件与版本策略分别保留草稿。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { Field } from "@/components/common";
import { BuildTargetPicker, defaultTargetChoice, targetsForChoice, type TargetChoice } from "@/components/build-target-picker";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import type { BuildPlatform } from "@/lib/build-platforms";
import { useBuildTriggerCopy } from "@/lib/build-trigger-copy";
import type { TriggerConditions, TriggerEvent, TriggerProvider, TriggerRule } from "@/lib/build-trigger-types";
import type { Project } from "@/lib/types";

export type TriggerRuleDraft = { rule: TriggerRule; parameters: string };
const events = ["push", "pr", "tag", "release"] as const;
const defaults: Record<TriggerEvent, string[]> = {
  push: ["updated"], pr: ["opened", "reopened", "synchronize"], tag: ["created"], release: ["published"],
};
const actions: Record<TriggerEvent, string[]> = {
  push: ["created", "updated", "deleted"],
  pr: ["opened", "reopened", "synchronize", "ready_for_review", "closed", "merged", "edited", "converted_to_draft", "labeled", "unlabeled", "assigned", "unassigned", "review_requested", "review_request_removed", "locked", "unlocked", "milestoned", "demilestoned", "auto_merge_enabled", "auto_merge_disabled", "enqueued", "dequeued", "stacked", "approved", "unapproved", "approval", "unapproval"],
  tag: ["created", "updated", "deleted"],
  release: ["created", "published", "edited", "deleted", "prereleased", "released", "unpublished"],
};
const patternFields = {
  push: ["branches", "exclude_branches", "paths", "exclude_paths"],
  pr: ["source_branches", "target_branches", "source_repositories", "paths", "exclude_paths", "labels_any", "labels_all", "exclude_labels"],
  tag: ["tags", "exclude_tags"],
  release: ["tags", "exclude_tags"],
} as const;
const stateFields = { push: [], pr: ["draft", "merged"], tag: [], release: ["prerelease"] } as const;

function defaultActions(event: TriggerEvent, provider: TriggerProvider) {
  return event === "release" && provider !== "github" ? ["created"] : defaults[event];
}

function choiceForRule(rule: TriggerRule): TargetChoice {
  const targets = rule.build.target_requirements;
  return {
    enabled: { native: targets.some(target => target.kind === "native"), image: targets.some(target => target.kind === "image") },
    nativeTargets: targets.filter(target => target.kind === "native"),
    imagePlatforms: targets.flatMap(target => target.kind === "image" ? target.platforms : []),
  };
}

export function BuildTriggerRule({ draft, onChange, onRemove, project, platforms, provider }: {
  draft: TriggerRuleDraft;
  onChange: (value: TriggerRuleDraft) => void;
  onRemove: () => void;
  project: Project;
  platforms?: BuildPlatform[];
  provider: TriggerProvider;
}) {
  const c = useBuildTriggerCopy();
  const { t } = useUI();
  const { rule } = draft;
  const [choice, setChoice] = useState(() => choiceForRule(rule));
  const eventDrafts = useRef<Partial<Record<TriggerEvent, Pick<TriggerRule, "actions" | "conditions">>>>({});
  const versionDrafts = useRef<Partial<Record<TriggerRule["version"]["mode"], TriggerRule["version"]>>>({});
  const update = (value: Partial<TriggerRule>) => onChange({ ...draft, rule: { ...rule, ...value } });
  function changeEvent(event: TriggerEvent) {
    eventDrafts.current[rule.event] = { actions: rule.actions, conditions: rule.conditions };
    const fields = eventDrafts.current[event] ?? { actions: defaultActions(event, provider), conditions: {} };
    update({ event, ...fields });
  }
  function changeVersionMode(mode: TriggerRule["version"]["mode"]) {
    versionDrafts.current[rule.version.mode] = rule.version;
    const values = { fixed: "", event: rule.event === "push" || rule.event === "pr" ? "branch" : "tag", template: "{tag_version}" };
    update({ version: versionDrafts.current[mode] ?? { ...rule.version, mode, value: values[mode] } });
  }
  function condition<K extends keyof TriggerConditions>(key: K, value: TriggerConditions[K]) {
    const conditions = { ...rule.conditions, [key]: value };
    if (value === undefined) delete conditions[key];
    update({ conditions });
  }
  return <section className="min-w-0 rounded-lg border border-border p-4 sm:p-5" aria-label={rule.name || c("ruleName")}>
    <div className="mb-5 flex items-center justify-between gap-3">
      <label className="flex min-h-11 items-center gap-3 text-sm font-medium">
        <input type="checkbox" className="size-4" checked={rule.enabled} onChange={event => update({ enabled: event.target.checked })} />
        {c("enableRule")}
      </label>
      <Button type="button" size="icon" variant="ghost" aria-label={c("removeRule")} onClick={onRemove}><Trash2 /></Button>
    </div>
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label={c("ruleName")}><Input required maxLength={100} value={rule.name} onChange={event => update({ name: event.target.value })} /></Field>
      <Field label={c("event")}>
        <Select value={rule.event} onChange={event => changeEvent(event.target.value as TriggerEvent)}>
          {events.map(value => <option key={value} value={value}>{c(value)}</option>)}
        </Select>
      </Field>
      <fieldset className="sm:col-span-2"><legend className="text-sm font-medium">{c("actions")}</legend>
        <div className="mt-2 grid gap-x-4 sm:grid-cols-2">
          {actions[rule.event].map(action => <label key={action} className="flex min-h-10 items-center gap-3 text-sm">
            <input type="checkbox" className="size-4" checked={rule.actions.includes(action)} onChange={event => update({ actions: event.target.checked ? [...rule.actions, action] : rule.actions.filter(value => value !== action) })} />
            <code>{action}</code>
          </label>)}
        </div>
      </fieldset>
    </div>
    <details className="mt-5 border-t border-border pt-4">
      <summary className="cursor-pointer text-sm font-medium">{c("conditions")}</summary>
      <p className="mt-3 text-xs leading-5 text-muted-foreground">{c("conditionsHint")}</p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        {patternFields[rule.event].map(key => <TextList key={`${rule.event}-${key}`} label={c(key)} value={rule.conditions[key] ?? []}
          onChange={values => condition(key, values.length ? values : undefined)} />)}
        {stateFields[rule.event].map(key => <Field key={key} label={c(key)}>
          <Select value={rule.conditions[key] === undefined ? "any" : String(rule.conditions[key])}
            onChange={event => condition(key, event.target.value === "any" ? undefined : event.target.value === "true")}>
            <option value="any">{c("any")}</option><option value="true">{c("yes")}</option><option value="false">{c("no")}</option>
          </Select>
        </Field>)}
      </div>
    </details>
    <section className="mt-5 border-t border-border pt-4" aria-label={c("version")}>
      <h3 className="text-sm font-medium">{c("version")}</h3>
      <p className="mt-2 text-xs leading-5 text-muted-foreground">{c("versionHint")}</p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Field label={c("mode")}>
          <Select value={rule.version.mode} onChange={event => changeVersionMode(event.target.value as TriggerRule["version"]["mode"])}>
            <option value="fixed">{c("fixed")}</option><option value="event">{c("eventVersion")}</option><option value="template">{c("template")}</option>
          </Select>
        </Field>
        <Field label={c(rule.version.mode === "event" ? "versionField" : "versionValue")} hint={rule.version.mode === "template" ? c("templateHint") : undefined}>
          {rule.version.mode === "event" ? <Select required value={rule.version.value}
            onChange={event => update({ version: { ...rule.version, value: event.target.value } })}>
            <option value="tag">tag</option><option value="branch">branch</option>
          </Select> : <Input required value={rule.version.value}
            placeholder={rule.version.mode === "template" ? "{tag_version}" : "1.2.3"} spellCheck={false}
            onChange={event => update({ version: { ...rule.version, value: event.target.value } })} />}
        </Field>
        {rule.version.mode !== "fixed" && <Field label={c("prefix")}>
          <Input value={rule.version.prefix ?? ""} placeholder="v" onChange={event => update({ version: { ...rule.version, prefix: event.target.value } })} />
        </Field>}
      </div>
    </section>
    <details className="mt-5 border-t border-border pt-4" open>
      <summary className="cursor-pointer text-sm font-medium">{c("build")}</summary>
      <div className="mt-4 grid gap-4">
        <Field label={c("source")} hint={c("sourceHint")}>
          <Input value={rule.build.ref} spellCheck={false} onChange={event => update({ build: { ...rule.build, ref: event.target.value } })} />
        </Field>
        <BuildTargetPicker choice={choice} platforms={platforms} managedMacSigning={!!project.signing_defaults?.macos}
          onChange={next => {
            setChoice(next);
            const targets = targetsForChoice(next);
            update({ build: { ...rule.build, target_requirements: targets, targets: targets.map(target => target.key) } });
          }}
          platformNotice={!platforms && <p className="text-xs text-muted-foreground">{t("buildGuide.devicesLoading")}</p>} />
        <Field label={c("goal")}>
          <Textarea required rows={3} maxLength={16000} value={rule.build.goal} onChange={event => update({ build: { ...rule.build, goal: event.target.value } })} />
        </Field>
        <Field label={c("parameters")}>
          <Textarea className="font-mono text-xs" rows={3} spellCheck={false} value={draft.parameters}
            onChange={event => onChange({ ...draft, parameters: event.target.value })} />
        </Field>
      </div>
    </details>
  </section>;
}

function TextList({ label, hint, value, onChange, required }: {
  label: string;
  hint?: string;
  value: string[];
  onChange: (values: string[]) => void;
  required?: boolean;
}) {
  const [text, setText] = useState(value.join("\n"));
  return <Field label={label} hint={hint}>
    <Textarea rows={2} className="min-h-20 font-mono text-xs" value={text} required={required} spellCheck={false}
      onChange={event => {
        setText(event.target.value);
        onChange(event.target.value.split(/\r?\n/).map(item => item.trim()).filter(Boolean));
      }} />
  </Field>;
}

export function newTriggerRule(id: string, name: string, goal: string, provider: TriggerProvider): TriggerRuleDraft {
  const targets = targetsForChoice(defaultTargetChoice());
  return {
    rule: {
      id, name, enabled: true, event: "release", actions: defaultActions("release", provider), conditions: {},
      version: { mode: "event", value: "tag", prefix: "v" },
      build: { ref: "", goal, target_requirements: targets, targets: targets.map(target => target.key), parameters: {} },
    },
    parameters: "{}",
  };
}
