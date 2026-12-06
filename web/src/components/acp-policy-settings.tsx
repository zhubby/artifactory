/**
 * [INPUT]: 依赖当前作用域、ACP 策略接口、双语文案和设置表单。
 * [OUTPUT]: 提供委派开关、工作空间模型来源、项目适配器排序和发布前制品核验规则。
 * [POS]: 保留 ACP 设置草稿，使用读取时的策略作为写入条件。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useState } from "react";
import { ErrorBox, Field, Loading } from "@/components/common";
import { SubmitForm } from "@/components/forms";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { mutation, useRemote } from "@/lib/api";
import { LocalizedError } from "@/lib/errors";

type Policy = { enabled: boolean } & (
  { model_origins: string[] } | { adapter_priority: string[]; artifact_verification_rule?: "identity-v1" | "native-smoke-v1" }
);

export function AcpPolicySettings({ projectId, readOnly }: {
  projectId?: string;
  readOnly: boolean;
}) {
  const { t } = useUI();
  const [formVersion, setFormVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  const path = projectId ? `/projects/${projectId}/acp-policy` : "/tenant/acp-policy";
  const { data, error, reload, setData } = useRemote<Policy>(path, false);
  const project = Boolean(projectId);

  return (
    <section className="panel management-section settings-editor">
      <h2>{t(project ? "acp.projectTitle" : "acp.workspaceTitle")}</h2>
      <p className="management-description">{t(project ? "acp.projectDescription" : "acp.workspaceDescription")}</p>
      <ErrorBox message={error} />
      {!data ? (
        error ? <Button variant="secondary" onClick={() => void reload()}>{t("common.retry")}</Button>
          : <Loading variant="form" />
      ) : (
        <SubmitForm
          key={`${JSON.stringify(data)}/${formVersion}`}
          disabled={readOnly || saving}
          onCancel={() => {
            setData(undefined);
            void reload();
          }}
          onSubmit={async (form, markSaved) => {
            const enabled = form.has("enabled");
            const list = String(form.get("values") ?? "").split(/\r?\n/).map(value => value.trim()).filter(Boolean);
            const policy = project
              ? {
                ...data,
                enabled,
                adapter_priority: list,
                artifact_verification_rule: enabled && form.has("verify_artifacts")
                  ? form.has("verify_native") ? "native-smoke-v1" : "identity-v1"
                  : undefined,
              }
              : { enabled, model_origins: list };
            setSaving(true);
            try {
              const saved = await mutation<Policy>(path, { expected: data, policy }, "PATCH");
              markSaved();
              setData(saved);
              setFormVersion(version => version + 1);
            } catch (failure) {
              if (failure instanceof Error) {
                if (failure.message === "ACP policy changed; reload before saving")
                  throw new LocalizedError("acp.conflict");
                if (failure.message === "invalid ACP model origins")
                  throw new LocalizedError("acp.invalidOrigins");
                if (failure.message === "invalid ACP adapter priority")
                  throw new LocalizedError("acp.invalidPriority");
              }
              throw failure;
            } finally {
              setSaving(false);
            }
          }}
        >
          <PolicyFields data={data} />
        </SubmitForm>
      )}
    </section>
  );
}

function PolicyFields({ data }: { data: Policy }) {
  const { t } = useUI();
  const [enabled, setEnabled] = useState(data.enabled);
  const project = "adapter_priority" in data;
  const values = project ? data.adapter_priority : data.model_origins;
  const [verify, setVerify] = useState(project && Boolean(data.artifact_verification_rule));
  const [native, setNative] = useState(project && data.artifact_verification_rule === "native-smoke-v1");
  return <>
    <label className="flex min-h-11 items-center gap-3 text-sm font-medium">
      <input type="checkbox" name="enabled" checked={enabled} className="size-4"
        onChange={event => setEnabled(event.target.checked)} />
      {t("acp.enabled")}
    </label>
    <Field label={t(project ? "acp.priority" : "acp.origins")} hint={t(project ? "acp.priorityHint" : "acp.originsHint")}>
      <Textarea
        name="values"
        defaultValue={values.join("\n")}
        rows={5}
        spellCheck={false}
        autoCapitalize="none"
        placeholder={project ? "codex\nclaude-code\npi" : "https://model.example.com"}
      />
    </Field>
    {project && <div>
      <label className="flex min-h-11 items-center gap-3 text-sm font-medium">
        <input type="checkbox" name="verify_artifacts" checked={enabled && verify} disabled={!enabled}
          aria-describedby="artifact-verification-hint" className="size-4"
          onChange={event => setVerify(event.target.checked)} />
        {t("acp.verifyArtifacts")}
      </label>
      <p id="artifact-verification-hint" className="text-xs text-muted-foreground">{t("acp.verifyArtifactsHint")}</p>
      <label className="flex min-h-11 items-center gap-3 text-sm font-medium">
        <input type="checkbox" name="verify_native" checked={enabled && verify && native}
          disabled={!enabled || !verify} className="size-4"
          onChange={event => setNative(event.target.checked)} />
        {t("acp.verifyNative")}
      </label>
      <p className="text-xs text-muted-foreground">{t("acp.verifyNativeHint")}</p>
    </div>}
  </>;
}
