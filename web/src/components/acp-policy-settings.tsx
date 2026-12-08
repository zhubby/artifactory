/**
 * [INPUT]: 依赖当前作用域、ACP 策略接口、双语文案和设置表单。
 * [OUTPUT]: 展示工作空间模型来源和项目 ACP 策略，并在弹窗编辑。
 * [POS]: 保留 ACP 设置草稿，使用读取时的策略作为写入条件。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useState } from "react";
import { Pencil } from "lucide-react";
import { ErrorBox, Field, Loading } from "@/components/common";
import { SubmitForm } from "@/components/forms";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/input";
import { mutation, useRemote } from "@/lib/api";
import { LocalizedError } from "@/lib/errors";

type Policy =
  | { model_origins: string[] }
  | { adapter_priority: string[]; artifact_verification_rule?: "identity-v1" | "native-smoke-v1" };

export function AcpPolicySettings({ projectId, readOnly }: {
  projectId?: string;
  readOnly: boolean;
}) {
  const { t } = useUI();
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  const [conflicted, setConflicted] = useState(false);
  const path = projectId ? `/projects/${projectId}/acp-policy` : "/tenant/acp-policy";
  const { data, error, reload, setData } = useRemote<Policy>(path, false);
  const project = Boolean(projectId);

  const form = data ? (
    <SubmitForm
      disabled={readOnly || saving}
      modalCancel
      onSubmit={async (form, markSaved) => {
        const list = String(form.get("values") ?? "").split(/\r?\n/).map(value => value.trim()).filter(Boolean);
        const policy = project
          ? {
            adapter_priority: list,
            artifact_verification_rule: form.has("verify_artifacts")
              ? form.has("verify_native") ? "native-smoke-v1" : "identity-v1"
              : undefined,
          }
          : { model_origins: list };
        setSaving(true);
        try {
          const saved = await mutation<Policy>(path, { expected: data, policy }, "PATCH");
          markSaved();
          setData(saved);
          setConflicted(false);
          setOpen(false);
        } catch (failure) {
          if (failure instanceof Error) {
            if (failure.message === "ACP policy changed; reload before saving") {
              setConflicted(true);
              throw new LocalizedError("acp.projectConflict");
            }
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
  ) : null;
  const loading = !data && (
    error ? <Button variant="secondary" onClick={() => void reload()}>{t("common.retry")}</Button>
      : <Loading variant="form" />
  );
  const editTitle = t(project ? "acp.editProjectPolicy" : "acp.editWorkspacePolicy");
  return (
    <section className="panel management-section">
      <div className="settings-editor-heading">
        <h2>{t(project ? "acp.projectTitle" : "acp.workspaceTitle")}</h2>
        {!readOnly && data && (
          <Button type="button" variant="secondary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
            <Pencil aria-hidden="true" />{editTitle}
          </Button>
        )}
      </div>
      {!project && <p className="management-description">{t("acp.workspaceDescription")}</p>}
      <ErrorBox message={error} />
      {loading}
      {data && "adapter_priority" in data && (
        <dl className="settings-readout">
          <div>
            <dt>{t("acp.priority")}</dt>
            <dd>{data.adapter_priority.length ? (
              <ol aria-label={t("acp.priority")} className="list-decimal pl-5">
                {data.adapter_priority.map(adapter => <li className="font-mono" key={adapter}>{adapter}</li>)}
              </ol>
            ) : t("acp.priorityAutomatic")}</dd>
          </div>
          <div>
            <dt>{t("acp.verificationRule")}</dt>
            <dd>{t(data.artifact_verification_rule === "native-smoke-v1"
              ? "acp.verificationNative"
              : data.artifact_verification_rule === "identity-v1" ? "acp.verificationIdentity" : "common.none")}</dd>
          </div>
        </dl>
      )}
      {data && "model_origins" in data && (
        <dl className="settings-readout">
          <div>
            <dt>{t("acp.origins")}</dt>
            <dd>{data.model_origins.length ? (
              <ul className="space-y-1">
                {data.model_origins.map(origin => <li className="font-mono" key={origin}>{origin}</li>)}
              </ul>
            ) : t("common.none")}</dd>
          </div>
        </dl>
      )}
      <Modal open={open && !readOnly} onOpenChange={next => {
        setOpen(next);
        if (!next && conflicted) {
          setConflicted(false);
          setData(undefined);
          void reload();
        }
      }} title={editTitle} description={t(project ? "acp.priorityHint" : "acp.workspaceDescription")} size="wizard" dismissible={!saving}>
        {open && form}
      </Modal>
    </section>
  );
}

function PolicyFields({ data }: { data: Policy }) {
  const { t } = useUI();
  const project = "adapter_priority" in data;
  const values = project ? data.adapter_priority : data.model_origins;
  const [verify, setVerify] = useState(project && Boolean(data.artifact_verification_rule));
  const [native, setNative] = useState(project && data.artifact_verification_rule === "native-smoke-v1");
  return <>
    <Field label={t(project ? "acp.priority" : "acp.origins")} hint={project ? undefined : t("acp.originsHint")}>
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
        <input type="checkbox" name="verify_artifacts" checked={verify}
          aria-describedby="artifact-verification-hint" className="size-4"
          onChange={event => setVerify(event.target.checked)} />
        {t("acp.verifyArtifacts")}
      </label>
      <p id="artifact-verification-hint" className="text-xs text-muted-foreground">{t("acp.verifyArtifactsHint")}</p>
      <label className="flex min-h-11 items-center gap-3 text-sm font-medium">
        <input type="checkbox" name="verify_native" checked={verify && native}
          disabled={!verify} aria-describedby="artifact-native-hint" className="size-4"
          onChange={event => setNative(event.target.checked)} />
        {t("acp.verifyNative")}
      </label>
      <p id="artifact-native-hint" className="text-xs text-muted-foreground">{t("acp.verifyNativeHint")}</p>
    </div>}
  </>;
}
