/**
 * [INPUT]: 依赖项目触发 API、修订合同、规则编辑器、预览和事件记录。
 * [OUTPUT]: 展示并保存项目 Webhook 入口及构建规则。
 * [POS]: 项目设置的触发配置边界。冲突与失败保留草稿。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { CopyButton, ErrorBox, Field, Loading, Status } from "@/components/common";
import { BuildTriggerRule, newTriggerRule, type TriggerRuleDraft } from "@/components/build-trigger-rule";
import { BuildTriggerPreview } from "@/components/build-trigger-preview";
import { SubmitForm } from "@/components/forms";
import { useUI } from "@/components/providers";
import { WebhookEvents } from "@/components/webhook-events";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { mutation, useRemote } from "@/lib/api";
import { useBuildPlatforms } from "@/lib/build-platforms";
import { validBuildTargets } from "@/lib/build-targets";
import { useBuildTriggerCopy } from "@/lib/build-trigger-copy";
import type { BuildTriggerInput, BuildTriggerSettings, TriggerProvider } from "@/lib/build-trigger-types";
import { createIdempotencyKey } from "@/lib/idempotency";
import { isReleaseVersion } from "@/lib/releases";
import type { Project } from "@/lib/types";

export function BuildTriggers({ project, readOnly }: { project: Project; readOnly: boolean }) {
  const c = useBuildTriggerCopy();
  const { t } = useUI();
  const path = `/projects/${project.id}/build-triggers`;
  const remote = useRemote<BuildTriggerSettings>(path, false);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conflicted, setConflicted] = useState(false);
  const settings = remote.data;
  return <>
    <section className="panel management-section">
      <div className="settings-editor-heading">
        <div><h2>{c("endpoint")}</h2><p className="mt-2 text-sm leading-6 text-muted-foreground">{c("description")}</p></div>
        {!readOnly && settings && <div className="flex flex-wrap gap-2">
          {settings.endpoint && settings.rules.length > 0 && <BuildTriggerPreview projectId={project.id} settings={settings} />}
          <Button variant="secondary" aria-haspopup="dialog" onClick={() => setOpen(true)}><Pencil />{c("configure")}</Button>
        </div>}
      </div>
      <ErrorBox message={remote.error} />
      {!settings && (remote.error
        ? <Button variant="secondary" onClick={() => void remote.reload()}>{t("common.retry")}</Button>
        : <Loading variant="form" />)}
      {settings && (settings.endpoint ? <>
        <dl className="settings-readout">
          <div><dt>{c("provider")}</dt><dd>{settings.endpoint.provider === "generic" ? c("generic") : settings.endpoint.provider === "github" ? "GitHub" : "GitLab"}</dd></div>
          <div><dt>{c("repository")}</dt><dd className="break-all font-mono text-xs">{settings.endpoint.repository_url}</dd></div>
          {settings.endpoint.repository_id && <div><dt>{c("repositoryId")}</dt><dd>{settings.endpoint.repository_id}</dd></div>}
          <div><dt>{c("status")}</dt><dd><Status value={settings.endpoint.enabled ? "enabled" : "disabled"} label={c(settings.endpoint.enabled ? "enabledState" : "disabledState")} /></dd></div>
          <div><dt>{c("secret")}</dt><dd>{settings.endpoint.secret_configured ? c("secretConfigured") : "—"}</dd></div>
          <div><dt>{c("callback")}</dt><dd className="flex min-w-0 items-center gap-2"><code className="min-w-0 break-all text-xs">{settings.endpoint.url}</code><CopyButton value={settings.endpoint.url} /></dd></div>
        </dl>
        <p className="mt-3 text-xs leading-5 text-muted-foreground">{c("callbackHint")}</p>
        <h3 className="mt-6 text-sm font-medium">{c("rules")}</h3>
        {settings.rules.length ? <ul className="mt-3 divide-y divide-border">
          {settings.rules.map(rule => <li key={rule.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0"><p className="break-words text-sm font-medium">{rule.name}</p><p className="mt-1 break-all text-xs text-muted-foreground">{c(rule.event)} · {rule.actions.join(", ")} · {rule.version.value}</p></div>
            <Status value={rule.enabled ? "enabled" : "disabled"} label={c(rule.enabled ? "enabledState" : "disabledState")} />
          </li>)}
        </ul> : <p className="mt-3 text-sm text-muted-foreground">{c("noRules")}</p>}
      </> : <p className="text-sm text-muted-foreground">{c("noEndpoint")}</p>)}
    </section>
    <WebhookEvents project={project} readOnly={readOnly} />
    <Modal open={open && !readOnly} onOpenChange={next => {
      setOpen(next);
      if (!next && conflicted) {
        setConflicted(false);
        remote.setData(undefined);
        void remote.reload();
      }
    }} title={c("configure")} description={c("description")} size="wide" dismissible={!saving}>
      {open && settings && <TriggerEditor settings={settings} project={project} disabled={readOnly || saving}
        onSave={async input => {
          setSaving(true);
          try {
            const saved = await mutation<BuildTriggerSettings>(path, input, "PUT");
            remote.setData(saved);
            setConflicted(false);
          } catch (error) {
            if (error instanceof Error && error.message === "trigger configuration changed; reload before saving") {
              setConflicted(true);
              throw new Error(c("conflict"));
            }
            throw error;
          } finally {
            setSaving(false);
          }
        }} onSaved={() => setOpen(false)} />}
    </Modal>
  </>;
}

function TriggerEditor({ settings, project, disabled, onSave, onSaved }: {
  settings: BuildTriggerSettings;
  project: Project;
  disabled: boolean;
  onSave: (input: BuildTriggerInput) => Promise<void>;
  onSaved: () => void;
}) {
  const c = useBuildTriggerCopy();
  const { t } = useUI();
  const platforms = useBuildPlatforms(project.id);
  const [provider, setProvider] = useState<TriggerProvider>(settings.endpoint?.provider ?? "github");
  const [rules, setRules] = useState<TriggerRuleDraft[]>(() => settings.rules.map(rule => ({ rule, parameters: JSON.stringify(rule.build.parameters, null, 2) })));
  const [rulesChanged, setRulesChanged] = useState(false);
  const markChanged = () => setRulesChanged(true);
  return <div data-unsaved={rulesChanged || undefined}>
    <SubmitForm disabled={disabled} modalCancel successMessage={c("saved")} onSubmit={async (form, markSaved) => {
      const secret = String(form.get("secret") || "");
      const secretBytes = new TextEncoder().encode(secret).length;
      if ((!settings.endpoint && !secret) || (secret && (secretBytes < 32 || secretBytes > 1024 || /[\u0000-\u001f\u007f-\u009f]/.test(secret)))) throw new Error(c("invalidSecret"));
      const savedRules = rules.map(({ rule, parameters }) => {
        if (!rule.name.trim() || !rule.actions.length || !rule.version.value.trim() || !rule.build.goal.trim() || !validBuildTargets(rule.build.target_requirements)) throw new Error(c("invalidRule"));
        if (rule.version.mode === "fixed" && !isReleaseVersion(rule.version.value.trim())) throw new Error(c("invalidVersion"));
        let parsed: unknown;
        try { parsed = JSON.parse(parameters); } catch { throw new Error(c("invalidParameters")); }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(c("invalidParameters"));
        return { ...rule, name: rule.name.trim(), version: { ...rule.version, value: rule.version.value.trim() }, build: { ...rule.build, parameters: parsed as Record<string, unknown> } };
      });
      await onSave({
        revision: settings.revision,
        endpoint: {
          provider, repository_url: String(form.get("repository_url") || "").trim(),
          repository_id: String(form.get("repository_id") || "").trim() || undefined,
          enabled: form.has("enabled"), ...(secret ? { secret } : {}),
        },
        rules: savedRules,
      });
      markSaved();
      setRulesChanged(false);
      onSaved();
    }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={c("provider")}>
          <Select name="provider" value={provider} onChange={event => {
            setProvider(event.target.value as TriggerProvider);
            markChanged();
          }}>
            <option value="github">GitHub</option><option value="gitlab">GitLab</option><option value="generic">{c("generic")}</option>
          </Select>
        </Field>
        <Field label={c("repositoryId")} hint={c("repositoryIdHint")}><Input name="repository_id" defaultValue={settings.endpoint?.repository_id ?? ""} maxLength={255} /></Field>
        <div className="sm:col-span-2"><Field label={c("repository")}><Input required name="repository_url" defaultValue={settings.endpoint?.repository_url ?? project.repository_url} spellCheck={false} /></Field></div>
        <div className="sm:col-span-2"><Field label={c("secret")} hint={c("secretHint")}>
          <Input name="secret" type="password" autoComplete="new-password" required={!settings.endpoint} maxLength={1024} />
        </Field></div>
      </div>
      <label className="flex min-h-11 items-center gap-3 text-sm font-medium"><input type="checkbox" name="enabled" className="size-4" defaultChecked={settings.endpoint?.enabled ?? false} />{c("enableEndpoint")}</label>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5">
        <h3 className="font-medium">{c("rules")}</h3>
        <Button type="button" variant="secondary" disabled={rules.length >= 32} onClick={() => {
          setRules(current => [...current, newTriggerRule(createIdempotencyKey(), c("newRule"), t("wizard.goalBuildText"), provider)]);
          setRulesChanged(true);
        }}><Plus />{c("addRule")}</Button>
      </div>
      <ErrorBox message={platforms.error} />
      {platforms.error && <Button type="button" variant="secondary" onClick={platforms.reload}>{t("common.retry")}</Button>}
      <div className="grid min-w-0 gap-5">
        {rules.map((draft, index) => <BuildTriggerRule key={draft.rule.id} draft={draft} project={project} platforms={platforms.data} provider={provider}
          onChange={value => {
            setRules(current => current.map((item, position) => position === index ? value : item));
            setRulesChanged(true);
          }} onRemove={() => {
            setRules(current => current.filter(item => item.rule.id !== draft.rule.id));
            setRulesChanged(true);
          }} />)}
        {!rules.length && <p className="text-sm text-muted-foreground">{c("noRules")}</p>}
      </div>
    </SubmitForm>
  </div>;
}
