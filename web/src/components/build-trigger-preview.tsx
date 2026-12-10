/**
 * [INPUT]: 依赖已保存规则与控制平面预览 API。
 * [OUTPUT]: 从归一化事件 JSON 展示匹配原因、版本和源码。
 * [POS]: 项目触发设置的只读计算入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useState } from "react";
import { Field, Status } from "@/components/common";
import { SubmitForm } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/input";
import { mutation } from "@/lib/api";
import { useBuildTriggerCopy, type TriggerCopyKey } from "@/lib/build-trigger-copy";
import type { BuildTriggerSettings, TriggerPreviewOutcome } from "@/lib/build-trigger-types";

const reasonKeys: Record<string, TriggerCopyKey> = {
  matched: "matched", rule_disabled: "rule_disabled", event_mismatch: "event_mismatch",
  action_mismatch: "action_mismatch", rule_invalid: "rule_invalid", condition_mismatch: "condition_mismatch",
  condition_unknown: "condition_unknown", version_invalid: "version_invalid", source_unavailable: "source_unavailable",
  repository_mismatch: "repository_mismatch",
};

export function BuildTriggerPreview({ projectId, settings }: { projectId: string; settings: BuildTriggerSettings }) {
  const c = useBuildTriggerCopy();
  const [open, setOpen] = useState(false);
  return <>
    <Button variant="secondary" aria-haspopup="dialog" onClick={() => setOpen(true)}>{c("preview")}</Button>
    <Modal open={open} onOpenChange={setOpen} title={c("preview")} description={c("previewHint")} size="wide">
      {open && <PreviewForm projectId={projectId} settings={settings} />}
    </Modal>
  </>;
}

function PreviewForm({ projectId, settings }: { projectId: string; settings: BuildTriggerSettings }) {
  const c = useBuildTriggerCopy();
  const [outcomes, setOutcomes] = useState<TriggerPreviewOutcome[]>();
  const [event, setEvent] = useState(() => JSON.stringify({
    provider: settings.endpoint?.provider, repository_url: settings.endpoint?.repository_url,
    repository_id: settings.endpoint?.repository_id,
    event: "release", action: settings.endpoint?.provider === "github" ? "published" : "created",
    reference: "refs/tags/v1.2.3", tag: "v1.2.3", release_id: "preview-release", prerelease: false,
  }, null, 2));
  return <SubmitForm modalCancel label={c("previewRun")} successMessage={false} onSubmit={async (_form, markSaved) => {
    let parsed: unknown;
    try { parsed = JSON.parse(event); } catch { throw new Error(c("invalidEvent")); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(c("invalidEvent"));
    setOutcomes(undefined);
    const result = await mutation<TriggerPreviewOutcome[]>(`/projects/${projectId}/build-triggers/preview`, { event: parsed });
    setOutcomes(result);
    markSaved();
  }}>
    <Field label={c("previewEvent")}><Textarea required className="font-mono text-xs" rows={10} spellCheck={false} value={event} onChange={input => { setEvent(input.target.value); setOutcomes(undefined); }} /></Field>
    {outcomes && <ul className="grid gap-3" aria-label={c("details")}>
      {outcomes.map(outcome => <li className="min-w-0 rounded-md border border-border p-3" key={outcome.rule_id}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="break-words text-sm font-medium">{settings.rules.find(rule => rule.id === outcome.rule_id)?.name ?? outcome.rule_id}</h3>
          <Status value={outcome.matched ? "completed" : "skipped"} label={c(outcome.matched ? "matched" : "unmatched")} small />
        </div>
        <p className="mt-2 break-words text-xs leading-5 text-muted-foreground">{reasonKeys[outcome.reason] ? c(reasonKeys[outcome.reason]) : outcome.reason}</p>
        {outcome.version && <p className="mt-2 break-all text-sm">{c(outcome.version_action === "reuse" ? "reuseVersion" : "createVersion")} <code>{outcome.version}</code></p>}
        {outcome.reference && <p className="mt-1 break-all font-mono text-xs text-muted-foreground">{outcome.reference}</p>}
      </li>)}
    </ul>}
  </SubmitForm>;
}
