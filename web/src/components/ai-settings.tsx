/**
 * [INPUT]: 依赖共享 Select、Lucide 图标、租户模型配置和表单。
 * [OUTPUT]: 展示模型目录，在弹窗修改接口、模型与运行参数。
 * [POS]: 兼容字段独立于模型名称；Worker 由 Operator 调度。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { Select } from "@/components/ui/select";

import { useState } from "react";
import { FileOutput, MessageCircleMore, MessagesSquare, Plus, Trash2, type LucideIcon } from "lucide-react";
import { useUI } from "@/components/providers";
import { Empty, ErrorBox, Field, SectionTitle, TableSkeleton } from "@/components/common";
import { SubmitForm } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/dialog";
import { mutation, useRemote } from "@/lib/api";
import { asError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import type { ModelProfile } from "@/lib/types";

const modelApiOptions: Record<string, { label: string; icon: LucideIcon }> = {
  "openai-completions": { label: "OpenAI Chat Completions", icon: MessageCircleMore },
  "openai-responses": { label: "OpenAI Responses", icon: FileOutput },
  "anthropic-messages": { label: "Anthropic Messages", icon: MessagesSquare },
};

export function AISettings({ readOnly }: { readOnly: boolean }) {
  const { t } = useUI();
  const models = useRemote<ModelProfile[]>("/model-profiles");
  const [editing, setEditing] = useState<ModelProfile | "new">();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Error>();
  async function action(path: string, body: unknown, method = "POST") {
    setError(undefined);
    try { await mutation(path, body, method); notify.success(t("common.operationSucceeded")); await models.reload(); }
    catch (error) { setError(asError(error)); }
  }
  return <div className="settings-models">
    <ErrorBox message={error || models.error} />
    <p className="settings-description">{t("ai.settingsDescription")}</p>
    <section className="panel">
      <SectionTitle title={t("ai.models")} detail={models.data ? t("common.recordCount", { count: models.data.length }) : undefined} live>{!readOnly && <Button size="sm" aria-haspopup="dialog" onClick={() => setEditing("new")}><Plus />{t("ai.addModel")}</Button>}</SectionTitle>
      {!models.data && models.error ? <div className="settings-retry"><Button variant="secondary" onClick={() => void models.reload()}>{t("common.retry")}</Button></div> : models.data?.length === 0 ? <Empty title={t("ai.noModels")} detail={t("ai.noModelsHint")} /> : <div className="table-scroll record-table settings-model-table" tabIndex={0} role="region" aria-label={t("ai.models")}><table>
        <thead><tr><th>{t("common.name")}</th><th>{t("ai.model")}</th><th>{t("ai.modelApi")}</th><th /></tr></thead>
        {models.data ? <tbody>{models.data.map((profile) => <tr key={profile.id}>
          <td>{readOnly ? <span className="record-line" title={profile.name}>{profile.name}</span> :
            <button type="button" aria-haspopup="dialog" className="settings-model-name record-line" title={profile.name} onClick={() => setEditing(profile)}>{profile.name}</button>}</td>
          <td><span className="settings-model-id record-line" title={profile.model}>{profile.model}</span></td>
          <td><span className="settings-model-id record-line" title={profile.api}>{profile.api}</span></td>
          <td>{!readOnly && <Button variant="ghost" size="icon" aria-label={t("ai.deleteModel", {name: profile.name})} onClick={() => void action(`/model-profiles/${profile.id}`, {}, "DELETE")}><Trash2 /></Button>}</td>
        </tr>)}</tbody> : <TableSkeleton columns={["text", "text", "text", "icon"]} />}
      </table></div>}
    </section>
    <Modal open={!!editing && !readOnly} dismissible={!saving}
      onOpenChange={(open) => {if (!open) setEditing(undefined);}} title={editing === "new" ? t("ai.addModel") : t("ai.editModel")} description={t("ai.modelSecretHint")}>
      {editing && <ModelForm profile={editing === "new" ? undefined : editing}
        defaultModel={!models.data?.some((profile) => profile.is_default)} saving={saving} setSaving={setSaving}
        done={() => {setEditing(undefined); void models.reload();}} />}
    </Modal>
  </div>;
}

function ModelForm({ profile, defaultModel, saving, setSaving, done }: {
  profile?: ModelProfile;
  defaultModel: boolean;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  done: () => void;
}) {
  const { t } = useUI();
  const [api, setApi] = useState(profile?.api || "openai-completions");
  const [endpoint, setEndpoint] = useState(profile?.base_url || "https://api.openai.com/v1");
  const SelectedApiIcon = modelApiOptions[api]?.icon ?? MessageCircleMore;
  const [compat, setCompat] = useState<Required<NonNullable<ModelProfile["parameters"]["compat"]>>>({
    system_role: profile?.parameters.compat?.system_role ?? "system",
    thinking_format: profile?.parameters.compat?.thinking_format ?? "none",
    max_tokens_field: profile?.parameters.compat?.max_tokens_field ?? "max_tokens",
  });
  return <SubmitForm modalCancel disabled={saving} onSubmit={async (form, markSaved) => {
    const value = (name: string) => String(form.get(name) || "");
    setSaving(true);
    try {
      await mutation(profile ? `/model-profiles/${profile.id}` : "/model-profiles", {
        name: value("name"), api, base_url: endpoint, model: value("model"), api_key: value("api_key"),
        enabled: form.has("enabled"), is_default: form.has("is_default"),
        max_calls: Number(value("max_calls")), timeout_seconds: Number(value("timeout_seconds")),
        parameters: {
          context_window: Number(value("context_window")),
          max_tokens: Number(value("max_tokens")),
          thinking_level: value("thinking_level"),
          ...(profile?.parameters.temperature === undefined ? {} : { temperature: profile.parameters.temperature }),
          ...(value("requests_per_minute") ? { requests_per_minute: Number(value("requests_per_minute")) } : {}),
          ...(api === "openai-completions" ? { compat } : {}),
        },
      }, profile ? "PATCH" : "POST");
      markSaved();
      done();
    } finally {
      setSaving(false);
    }
  }}>
    <fieldset className="settings-form-group"><legend>{t("ai.models")}</legend>
    <Field label={t("common.name")}><Input name="name" required maxLength={100} defaultValue={profile?.name} /></Field>
    <Field label={t("ai.api")}>
      <Select
        value={api}
        leadingIcon={<SelectedApiIcon size={16} />}
        renderOption={(value, label) => {
          const Icon = modelApiOptions[value].icon;
          return <span className="flex min-w-0 items-center gap-2">
            <Icon size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="truncate">{label}</span>
          </span>;
        }}
        onChange={(event) => {
          const nextApi = event.target.value;
          setApi(nextApi);
          if (!profile) setEndpoint(nextApi === "anthropic-messages" ? "https://api.anthropic.com" : "https://api.openai.com/v1");
        }}
      >
        {Object.entries(modelApiOptions).map(([value, { label }]) => (
          <option key={value} value={value}>{label}</option>
        ))}
      </Select>
    </Field>
    <Field label={t("ai.endpoint")}><Input value={endpoint} onChange={(event) => setEndpoint(event.target.value)} required type="url" /></Field>
    <Field label={t("ai.model")}><Input name="model" required maxLength={200} defaultValue={profile?.model} /></Field>
    <Field label="API Key" hint={t("ai.keyHint")}><Input name="api_key" type="password" autoComplete="new-password" required={!profile} /></Field>
    </fieldset>
    <fieldset className="settings-form-group"><legend>{t("ai.budget")}</legend>
    <div className="settings-model-fields">
      <Field label={t("ai.maxCalls")}><Input name="max_calls" type="number" required min={1} max={100} defaultValue={profile?.max_calls || 20} /></Field>
      <Field label={t("ai.timeout")}><Input name="timeout_seconds" type="number" required min={30} max={3600} defaultValue={profile?.timeout_seconds || 600} /></Field>
      <Field label={t("ai.contextWindow")}><Input name="context_window" type="number" required min={1024} defaultValue={profile?.parameters.context_window || 128000} /></Field>
      <Field label={t("ai.maxTokens")}><Input name="max_tokens" type="number" required min={256} defaultValue={profile?.parameters.max_tokens || 8192} /></Field>
      <Field label={t("ai.rpm")} hint={t("ai.rpmHint")}><Input name="requests_per_minute" type="number" min={1} max={600} defaultValue={profile?.parameters.requests_per_minute} /></Field>
    </div>
    <Field label={t("ai.thinking")}><Select className="input" name="thinking_level" defaultValue={profile?.parameters.thinking_level || "off"}>{["off", "minimal", "low", "medium", "high", "xhigh", "max"].map((level) => <option key={level} value={level}>{level}</option>)}</Select></Field>
    </fieldset>
    {api === "openai-completions" && <details className="wizard-advanced settings-compatibility">
      <summary>{t("ai.compatibility")}</summary>
      <p className="mt-3 text-xs text-muted-foreground">{t("ai.compatibilityHint")}</p>
      <div className="mt-3 grid gap-3">
        <Field label={t("ai.systemRole")}><Select name="compat_system_role" value={compat.system_role} onChange={(event) => setCompat({...compat, system_role: event.target.value as typeof compat.system_role})}><option value="system">system</option><option value="developer">developer</option></Select></Field>
        <Field label={t("ai.thinkingFormat")}><Select name="compat_thinking_format" value={compat.thinking_format} onChange={(event) => setCompat({...compat, thinking_format: event.target.value as typeof compat.thinking_format})}><option value="none">{t("ai.noThinkingParameter")}</option><option value="reasoning_effort">reasoning_effort</option><option value="enable_thinking">enable_thinking</option><option value="thinking">thinking</option></Select></Field>
        <Field label={t("ai.maxTokensField")}><Select name="compat_max_tokens_field" value={compat.max_tokens_field} onChange={(event) => setCompat({...compat, max_tokens_field: event.target.value as typeof compat.max_tokens_field})}><option value="max_tokens">max_tokens</option><option value="max_completion_tokens">max_completion_tokens</option></Select></Field>
      </div>
    </details>}
    <fieldset className="settings-choice-group"><legend>{t("common.status")}</legend>
    <div className="settings-model-options">
      <label><input type="checkbox" name="enabled" defaultChecked={profile?.enabled ?? true} />{t("ai.enabled")}</label>
      <label><input type="checkbox" name="is_default" defaultChecked={profile?.is_default ?? defaultModel} />{t("ai.makeDefault")}</label>
    </div>
    </fieldset>
  </SubmitForm>;
}
