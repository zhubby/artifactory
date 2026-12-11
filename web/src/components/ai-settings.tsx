/**
 * [INPUT]: 依赖共享 Select、本地供应商品牌标志、工作空间模型配置和表单。
 * [OUTPUT]: 在模型名称及弹窗接口选项前显示对应的 API 品牌标志。
 * [POS]: 兼容字段独立于模型名称；Worker 由 Operator 调度。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { Select } from "@/components/ui/select";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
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

const modelProviderLogoPaths = {
  openai: "M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z",
  anthropic: "M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z",
};

type ModelProvider = keyof typeof modelProviderLogoPaths;

const modelApiOptions: Record<string, { label: string; provider: ModelProvider }> = {
  "openai-completions": { label: "OpenAI Chat Completions", provider: "openai" },
  "openai-responses": { label: "OpenAI Responses", provider: "openai" },
  "anthropic-messages": { label: "Anthropic Messages", provider: "anthropic" },
};

function ModelProviderLogo({ provider }: { provider: ModelProvider }) {
  return <svg
    width={16}
    height={16}
    viewBox="0 0 24 24"
    fill="currentColor"
    className="shrink-0 text-muted-foreground"
    aria-hidden="true"
    data-provider-logo={provider}
  >
    <path d={modelProviderLogoPaths[provider]} />
  </svg>;
}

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
        {models.data ? <tbody>{models.data.map((profile) => {
          const provider = modelApiOptions[profile.api]?.provider;
          const name = <span className="flex min-w-0 items-center gap-2" title={profile.name}>
            {provider && <ModelProviderLogo provider={provider} />}
            <span className="record-line">{profile.name}</span>
          </span>;
          return <tr key={profile.id}>
            <td>{readOnly ? name :
              <button type="button" aria-haspopup="dialog" className="settings-model-name" onClick={() => setEditing(profile)}>{name}</button>}</td>
            <td><span className="settings-model-id record-line" title={profile.model}>{profile.model}</span></td>
            <td><span className="settings-model-id record-line" title={profile.api}>{profile.api}</span></td>
            <td>{!readOnly && <Button variant="ghost" size="icon" aria-label={t("ai.deleteModel", {name: profile.name})} onClick={() => void action(`/model-profiles/${profile.id}`, {}, "DELETE")}><Trash2 /></Button>}</td>
          </tr>;
        })}</tbody> : <TableSkeleton columns={["text", "text", "text", "icon"]} />}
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
        leadingIcon={<ModelProviderLogo provider={modelApiOptions[api]?.provider ?? "openai"} />}
        renderOption={(value, label) => (
          <span className="flex min-w-0 items-center gap-2">
            <ModelProviderLogo provider={modelApiOptions[value].provider} />
            <span className="truncate">{label}</span>
          </span>
        )}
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
