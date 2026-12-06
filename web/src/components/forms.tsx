/**
 * [INPUT]: 依赖共享 Select、MarkdownEditor、租户链接、业务 API、全局通知和 UI 词条。
 * [OUTPUT]: 提供三步项目接入、带协议徽标的 Git 凭据选择、项目设置及密钥查看弹窗。
 * [POS]: 收集业务输入；提交反馈不占用表单布局。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { Select } from "@/components/ui/select";

import { useUI } from "@/components/providers";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Check, GitBranch } from "lucide-react";
import { CopyButton, ErrorBox, Field, Loading } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { MarkdownEditor } from "@/components/ui/markdown-editor";
import { Modal, ModalClose } from "@/components/ui/dialog";
import { mutation, useRemote } from "@/lib/api";
import { asError, LocalizedError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import { Link } from "@/lib/tenant";
import type {
  Credential,
  ModelProfile,
  Node,
  Pool,
  Project,
} from "@/lib/types";

export function SubmitForm({
  children,
  onSubmit,
  label,
  onCancel,
  modalCancel = false,
  disabled,
  successMessage,
}: {
  children: ReactNode;
  onSubmit: (form: FormData, markSaved: () => void) => Promise<void>;
  label?: string;
  onCancel?: () => void;
  modalCancel?: boolean;
  disabled?: boolean;
  successMessage?: string | false;
}) {
  const { t } = useUI();
  const [error, setError] = useState<Error>();
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    if (disabled || element.dataset.submitting === "true") return;
    element.dataset.submitting = "true";
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(undefined);
    try {
      await onSubmit(form, () => {
        element.dataset.dirty = "false";
      });
      element.dataset.dirty = "false";
      if (successMessage !== false)
        notify.success(successMessage ?? t("common.operationSucceeded"));
    } catch (error) {
      setError(
        error instanceof SyntaxError
          ? new LocalizedError("common.invalidJson")
          : asError(error),
      );
    } finally {
      element.dataset.submitting = "false";
      setBusy(false);
    }
  }
  return (
    <form
      onSubmit={submit}
      onChange={(event) => {
        event.currentTarget.dataset.dirty = "true";
      }}
      className="form-stack"
    >
      <ErrorBox message={error} />
      {disabled === undefined ? children : <fieldset className="form-stack" disabled={disabled}>{children}</fieldset>}
      <div className="form-footer">
        {onCancel && (
          <Button variant="secondary" type="button" onClick={onCancel} disabled={busy || disabled}>
            {t("common.cancel")}
          </Button>
        )}
        {modalCancel && !onCancel && (
          <ModalClose asChild>
            <Button variant="secondary" type="button" disabled={busy || disabled}>{t("common.cancel")}</Button>
          </ModalClose>
        )}
        <Button type="submit" disabled={busy || disabled}>
          {busy ? t("common.processing") : (label ?? t("common.save"))}
        </Button>
      </div>
    </form>
  );
}

const string = (form: FormData, name: string) => String(form.get(name) || "");
const csv = (value: string) =>
  value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

function GitCredentialOption({ name, kind, origin }: {
  name: string;
  kind?: string;
  origin?: string | null;
}) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <GitBranch size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <span className="record-line font-medium" title={name}>{name}</span>
        {origin && <span className="record-line text-xs text-muted-foreground" title={origin}>{origin}</span>}
      </span>
      {kind && <span className="tag shrink-0 font-mono">{kind.toUpperCase()}</span>}
    </span>
  );
}

const projectSteps = ["repository", "configuration", "review"] as const;
type ProjectStep = (typeof projectSteps)[number];

function validRepositoryAddress(address: string) {
  if (new TextEncoder().encode(address).length > 2048 || /[\0\r\n]/.test(address)) return false;
  if (/^(https?|ssh):\/\//.test(address)) {
    try {
      const url = new URL(address);
      return !!url.hostname && !url.password && !/[?#]/.test(address)
        && (url.protocol === "ssh:" || !url.username);
    } catch {
      return false;
    }
  }
  const separator = address.indexOf(":");
  if (separator < 0) return false;
  const host = address.slice(0, separator);
  const path = address.slice(separator + 1);
  return /^[a-z\d@._-]+$/i.test(host) && host.includes("@") && !host.startsWith("-")
    && !!path && !path.startsWith("-");
}

export function ProjectForm({
  pools: existingPools,
  credentials: existingCredentials,
  project,
  nodes = [],
  canManageResources = true,
  section = "all",
  disabled,
  onCancel,
  done,
}: {
  pools?: Pool[];
  credentials?: Credential[];
  project?: Project;
  nodes?: Node[];
  canManageResources?: boolean;
  section?: "all" | "general" | "resources" | "credentials";
  disabled?: boolean;
  onCancel?: () => void;
  done: () => void;
}) {
  const { t } = useUI();
  const creating = !project;
  const general = section === "all" || section === "general";
  const resources = section === "all" || section === "resources";
  const sourceCredentials = section === "all" || section === "credentials";
  const grantsEditable = canManageResources && resources;
  const credentialsEditable = canManageResources && sourceCredentials;
  const formId = useId();
  const question = useRef<HTMLHeadingElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const repositoryInput = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const [step, setStep] = useState<ProjectStep>("repository");
  const [nameDraft, setNameDraft] = useState("");
  const [repositoryDraft, setRepositoryDraft] = useState("");
  const [review, setReview] = useState<ReturnType<typeof projectInput>>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Error>();
  const poolOptions = useRemote<Pool[]>(creating ? "/pools" : null, false);
  const credentialOptions = useRemote<Credential[]>(creating ? "/credentials" : null, false);
  const pools = creating ? poolOptions.data ?? [] : existingPools ?? [];
  const credentials = creating ? credentialOptions.data ?? [] : existingCredentials ?? [];
  const ready = !creating || (!!poolOptions.data && !!credentialOptions.data);
  const optionsError = poolOptions.error || credentialOptions.error;
  const models =
    useRemote<Pick<ModelProfile, "id" | "name" | "enabled">[]>(
      general ? "/model-options" : null,
    );
  const [model, setModel] = useState(project?.model_profile_id || "");
  const [accessMode, setAccessMode] = useState<"pools" | "nodes">(
    project?.node_access?.mode || "pools",
  );
  const [grants, setGrants] = useState<{ pools?: string[]; nodes: string[] }>(
    () => ({
      pools: project?.pool_ids,
      nodes:
        project?.node_ids ||
        (project?.node_access?.mode === "nodes" ? project.node_access.ids : []),
    }),
  );
  const defaultPool = pools.find((pool) => pool.is_default);
  const selectedPools = grants.pools ?? (defaultPool ? [defaultPool.id] : []);
  const selectedGrants = accessMode === "pools" ? selectedPools : grants.nodes;
  const [deviceQuery, setDeviceQuery] = useState("");
  const [deviceOffset, setDeviceOffset] = useState(0);
  const devices = useRemote<Node[]>(
    grantsEditable && accessMode === "nodes" && (!creating || step === "configuration")
      ? `/nodes?limit=100&offset=${deviceOffset}&q=${encodeURIComponent(deviceQuery)}`
      : null,
  );
  const [bindings, setBindings] = useState(project?.source_credentials || []);
  useEffect(() => {
    if (!creating || !ready) return;
    question.current?.focus({ preventScroll: true });
    question.current?.closest("[data-modal-scroll]")?.scrollTo({ top: 0 });
  }, [creating, ready, step]);

  function validateName(name: string) {
    if (new TextEncoder().encode(name).length > 100) {
      nameInput.current?.focus();
      throw new LocalizedError("projects.nameTooLong");
    }
  }

  function projectInput(form: FormData) {
    return {
      name: general ? string(form, "name") : project!.name,
      repository_url: general ? string(form, "repository_url") : project!.repository_url,
      credential_id: credentialsEditable ? string(form, "credential_id") || null : project?.credential_id,
      node_access: grantsEditable ? { mode: accessMode, ids: selectedGrants } : undefined,
      signing_profiles: grantsEditable ? csv(string(form, "signing_profiles")) : project?.signing_profiles,
      model_profile_id: general ? model || null : project?.model_profile_id,
      build_context: general ? string(form, "build_context") : project?.build_context || "",
      source_credentials: credentialsEditable ? bindings : project?.source_credentials,
    };
  }

  async function advance(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const element = event.currentTarget;
    const form = new FormData(element);
    setError(undefined);
    if (step === "repository") {
      const address = string(form, "repository_url").trim();
      if (!validRepositoryAddress(address)) {
        repositoryInput.current?.focus();
        setError(new LocalizedError("projects.connection.invalidRepository"));
        return;
      }
      setStep("configuration");
      return;
    }
    if (step === "configuration") {
      if (!string(form, "name").trim()) return;
      try {
        validateName(string(form, "name"));
      } catch (error) {
        setError(asError(error));
        return;
      }
      const input = projectInput(form);
      setReview({ ...input, repository_url: input.repository_url.trim() });
      setStep("review");
      return;
    }
    if (!review) return;
    submitting.current = true;
    setPending(true);
    try {
      await mutation("/projects", review);
      element.dataset.dirty = "false";
      notify.success(t("common.operationSucceeded"));
      done();
    } catch (error) {
      setError(asError(error));
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  const nameField = (
    <Field label={t("projects.name")}>
      <Input
        ref={nameInput}
        name="name"
        defaultValue={project?.name}
        onChange={creating ? (event) => setNameDraft(event.target.value) : undefined}
        required
        maxLength={100}
        placeholder={t("projects.namePlaceholder")}
      />
    </Field>
  );
  const repositoryField = (
    <Field
      label={t("projects.repository")}
      hint={t("projects.repositoryHint")}
    >
      <Input
        ref={repositoryInput}
        name="repository_url"
        defaultValue={project?.repository_url}
        onChange={creating ? (event) => setRepositoryDraft(event.target.value) : undefined}
        required
        placeholder="https://git.example.com/team/app.git"
      />
    </Field>
  );
  const primaryCredential = credentials.find((credential) => credential.id === project?.credential_id);
  const scopedCredentials = credentials.filter((credential) => credential.source_origin);
  const credentialById = new Map(credentials.map((credential) => [credential.id, credential]));
  const legacyCredentials = creating
    ? credentials.filter((credential) => !credential.source_origin)
    : primaryCredential ? [primaryCredential] : [];
  const selectedCredentials = new Set(bindings.filter((binding) => !binding.repository_url).map((binding) => binding.credential_id));
  const credentialFields = (
    <>
      <fieldset className="settings-choice-group space-y-3">
        <legend>{t("projects.gitCredentials")}</legend>
        <p className="text-xs leading-5 text-muted-foreground">{t("projects.gitCredentialsHint")}</p>
        {scopedCredentials.length > 0 ? (
          <div className="settings-model-options max-h-56 overflow-y-auto overscroll-contain p-0.5">
            {scopedCredentials.map((credential) => (
              <label key={credential.id}>
                <input
                  type="checkbox"
                  name="source_credential_ids"
                  value={credential.id}
                  checked={selectedCredentials.has(credential.id)}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setBindings((current) => {
                      const remaining = current.filter((binding) => {
                        if (binding.repository_url) return true;
                        if (binding.credential_id === credential.id) return false;
                        return !checked || credentialById.get(binding.credential_id)?.source_origin !== credential.source_origin;
                      });
                      return checked ? [...remaining, { credential_id: credential.id }] : remaining;
                    });
                  }}
                />
                <GitCredentialOption name={credential.name} kind={credential.kind} origin={credential.source_origin} />
              </label>
            ))}
          </div>
        ) : <p className="text-sm text-muted-foreground">{t("projects.gitCredentialsEmpty")}</p>}
        {credentialsEditable && (
          <Link href="/settings/credentials" className="inline-flex min-h-8 items-center text-xs underline underline-offset-4">
            {t("projects.manageGitCredentials")}
          </Link>
        )}
      </fieldset>
      {(project?.credential_id || legacyCredentials.length > 0) && (
        <details className="wizard-advanced" open={creating ? undefined : true}>
          <summary>{t("projects.legacyPrimary")}</summary>
          <Field label={t("projects.credential")} hint={t("projects.legacyPrimaryHint")}>
            <Select
              name="credential_id"
              aria-label={t("projects.credential")}
              defaultValue={project?.credential_id || ""}
              renderOption={(value, label) => value
                ? <GitCredentialOption name={label} kind={credentialById.get(value)?.kind} />
                : label}
            >
              <option value="">{t("common.none")}</option>
              {legacyCredentials.map((credential) => <option key={credential.id} value={credential.id}>{credential.name}</option>)}
              {project?.credential_id && !primaryCredential && <option value={project.credential_id}>{project.credential_id}</option>}
            </Select>
          </Field>
        </details>
      )}
      {bindings.some((binding) => binding.repository_url) && (
        <fieldset className="space-y-3">
          <legend className="text-sm font-medium">{t("projects.legacyRepositoryCredentials")}</legend>
          <ul className="divide-y divide-border">
            {bindings.map((binding, index) => binding.repository_url && (
              <li key={`${binding.repository_url}:${binding.credential_id}:${index}`} className="flex min-w-0 items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <span className="record-line text-sm" title={binding.repository_url}>{binding.repository_url}</span>
                  <span className="record-line text-xs text-muted-foreground">
                    {credentialById.get(binding.credential_id)?.name ?? binding.credential_id}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  aria-label={t("projects.removeRepositoryCredential", { repository: binding.repository_url })}
                  onClick={(event) => {
                    event.currentTarget.form?.setAttribute("data-dirty", "true");
                    setBindings((current) => current.filter((_, position) => position !== index));
                  }}
                >
                  {t("ai.remove")}
                </Button>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
    </>
  );
  const resourceFields = (
    <>
      <Field
        label={t("tenants.deviceMode")}
        hint={t("tenants.deviceDetail")}
      >
        <Select
          className="input"
          value={accessMode}
          onChange={(event) =>
            setAccessMode(event.target.value as "pools" | "nodes")
          }
        >
          <option value="pools">{t("projects.pools")}</option>
          <option value="nodes">{t("navigation.nodes")}</option>
        </Select>
      </Field>
      {accessMode === "nodes" && (
        <Field label={t("search.label")}>
          <Input
            value={deviceQuery}
            onChange={(event) => {
              setDeviceQuery(event.target.value);
              setDeviceOffset(0);
            }}
          />
        </Field>
      )}
      <ErrorBox message={devices.error} />
      {devices.error && (
        <Button
          type="button"
          variant="secondary"
          onClick={() => void devices.reload()}
        >
          {t("common.retry")}
        </Button>
      )}
      <div
        className="grid max-h-56 gap-3 overflow-y-auto rounded-lg border border-border p-4"
        key={accessMode}
      >
        {(accessMode === "pools" ? pools : devices.data || nodes).map(
          (resource) => (
            <label
              key={resource.id}
              className="flex min-w-0 items-center gap-3 text-sm"
            >
              <input
                type="checkbox"
                name={accessMode}
                value={resource.id}
                checked={selectedGrants.includes(resource.id)}
                onChange={(event) =>
                  setGrants((previous) => ({
                    ...previous,
                    [accessMode]: event.target.checked
                      ? [...(previous[accessMode] ?? selectedPools), resource.id]
                      : (previous[accessMode] ?? selectedPools).filter(
                          (id) => id !== resource.id,
                        ),
                  }))
                }
              />
              <span className="break-words">{resource.name}</span>
            </label>
          ),
        )}
      </div>
      {accessMode === "nodes" && (
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
          <span>
            {t("tenants.selectedDevices", { count: grants.nodes.length })}
          </span>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={!deviceOffset}
              onClick={() =>
                setDeviceOffset(Math.max(0, deviceOffset - 100))
              }
            >
              {t("common.previous")}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={(devices.data?.length || 0) < 100}
              onClick={() => setDeviceOffset(deviceOffset + 100)}
            >
              {t("common.next")}
            </Button>
          </div>
        </div>
      )}
      <Field label={t("projects.signing")} hint={t("projects.signingHint")}>
        <Input
          name="signing_profiles"
          defaultValue={project?.signing_profiles.join(", ")}
          placeholder="apple-team, windows-release"
        />
      </Field>
    </>
  );
  const modelFields = (
    <>
      <Field label={t("ai.modelProfile")} hint={t("ai.projectModelHint")}>
        <Select
          className="input"
          value={model}
          onChange={(event) => setModel(event.target.value)}
        >
          <option value="">{t("ai.platformDefault")}</option>
          {(models.data || []).map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
            </option>
          ))}
        </Select>
      </Field>
      <MarkdownEditor
        name="build_context"
        defaultValue={project?.build_context}
        maxLength={16000}
        label={t("ai.projectContext")}
        hint={t("ai.projectContextHint")}
        editLabel={t("ai.projectContextEdit")}
        previewLabel={t("ai.projectContextPreview")}
        emptyPreview={t("ai.projectContextEmptyPreview")}
      />
    </>
  );
  if (!creating) return (
    <SubmitForm disabled={disabled} onCancel={onCancel ?? done} onSubmit={async (form) => {
      if (general) validateName(string(form, "name"));
      await mutation(`/projects/${project!.id}`, projectInput(form), "PATCH");
      done();
    }}>
      {general && <>{nameField}{repositoryField}</>}
      <ErrorBox message={models.error} />
      {resources && <fieldset disabled={!grantsEditable} className="form-stack">{resourceFields}</fieldset>}
      {sourceCredentials && <fieldset disabled={!credentialsEditable} className="form-stack">
        {credentialFields}
      </fieldset>}
      {(resources || sourceCredentials) && !canManageResources && <p className="notice">{t("tenants.resourcesAdminOnly")}</p>}
      {general && modelFields}
    </SubmitForm>
  );

  const stepIndex = projectSteps.indexOf(step);
  const primaryDisabled = pending
    || (step === "repository" && !repositoryDraft.trim())
    || (step === "configuration" && !nameDraft.trim());
  const reviewRows = step === "review" && review ? [
    [t("projects.repository"), review.repository_url],
    [t("projects.gitCredentials"), [review.credential_id, ...(review.source_credentials?.map((binding) => binding.credential_id) ?? [])]
      .filter((id): id is string => typeof id === "string" && id.length > 0)
      .map((id) => credentialById.get(id)?.name ?? id)
      .join(", ") || t("projects.anonymous")],
    [t("projects.name"), review.name],
    [t(review.node_access?.mode === "nodes" ? "navigation.nodes" : "projects.pools"), review.node_access?.mode === "nodes"
      ? t("tenants.selectedDevices", { count: review.node_access.ids.length })
      : pools.filter(pool => review.node_access?.ids.includes(pool.id)).map(pool => pool.name).join(", ") || t("common.none")],
    [t("projects.signing"), review.signing_profiles?.join(", ") || t("common.none")],
    [t("ai.modelProfile"), models.data?.find(profile => profile.id === review.model_profile_id)?.name ?? (review.model_profile_id || t("ai.platformDefault"))],
    ...(review.build_context ? [[t("ai.projectContext"), review.build_context]] : []),
  ] : [];

  return (
    <Modal open size="wizard" title={t("projects.dialogTitle")} description={t("projects.dialogDetail")}
      initialFocus={question} dismissible={!pending}
      onOpenChange={(open) => { if (!open) (onCancel ?? done)(); }}
      navigation={<div className="guide-navigation">
        <ol className="wizard-steps project-connection-steps" aria-label={t("projects.connection.steps")}>
          {projectSteps.map((item, index) => <li key={item} aria-current={step === item ? "step" : undefined}>
            <span className="wizard-step-dot" aria-hidden="true">{index < stepIndex ? <Check size={12} /> : index + 1}</span>
            {t(`projects.connection.${item}`)}
          </li>)}
        </ol>
      </div>}
      footer={ready && <div className="guide-actions">
        {step === "repository" ? (
          <ModalClose asChild><Button type="button" variant="ghost">{t("common.cancel")}</Button></ModalClose>
        ) : (
          <Button type="button" variant="ghost" disabled={pending} onClick={() => {
            setError(undefined);
            setStep(step === "review" ? "configuration" : "repository");
          }}><ArrowLeft aria-hidden="true" />{t("wizard.back")}</Button>
        )}
        <span className="text-xs text-muted-foreground">{t("wizard.progress", { current: stepIndex + 1, total: projectSteps.length })}</span>
        <Button type="submit" form={formId} disabled={primaryDisabled}>
          {t(pending ? "common.processing" : step === "review" ? "common.save" : "wizard.continue")}
          {step !== "review" && <ArrowRight aria-hidden="true" />}
        </Button>
      </div>}
    >
      <ErrorBox message={optionsError || error} />
      {!ready ? optionsError ? (
        <Button variant="secondary" onClick={() => { void poolOptions.reload(); void credentialOptions.reload(); }}>
          {t("common.retry")}
        </Button>
      ) : <Loading variant="form" /> : (
        <form id={formId} noValidate onSubmit={advance}
          onChange={(event) => { event.currentTarget.dataset.dirty = "true"; }}>
          <h2 ref={question} tabIndex={-1} className="wizard-question mb-5">{t(`projects.connection.${step}`)}</h2>
          <div hidden={step !== "repository"}>
            <div className="form-stack">{repositoryField}{credentialFields}</div>
          </div>
          <div hidden={step !== "configuration"}>
            <div className="form-stack">
              {nameField}
              {resourceFields}
              <details className="wizard-advanced">
                <summary>{t("projects.connection.advanced")}</summary>
                <div className="form-stack mt-4">
                  <ErrorBox message={models.error} />
                  {modelFields}
                </div>
              </details>
            </div>
          </div>
          {step === "review" && <dl className="wizard-review project-connection-review">
            {reviewRows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
          </dl>}
        </form>
      )}
    </Modal>
  );
}

export function NodeForm({
  node,
  pools,
  done,
}: {
  node: Node;
  pools: Pool[];
  done: () => void;
}) {
  const { t } = useUI();
  return (
    <SubmitForm
      onCancel={done}
      onSubmit={async (form) => {
        await mutation(
          `/nodes/${node.id}`,
          {
            draining: form.has("draining"),
            revoked: node.revoked,
            slots: Number(form.get("slots")),
            pool_id: string(form, "pool_id"),
            labels: JSON.parse(string(form, "labels")),
            signing_profiles: csv(string(form, "signing_profiles")),
          },
          "PATCH",
        );
        done();
      }}
    >
      <Field label={t("nodes.pool")}>
        <Select className="input" name="pool_id" defaultValue={node.pool_id}>
          {pools.map((pool) => (
            <option value={pool.id} key={pool.id}>
              {pool.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("nodes.concurrency")} hint={t("nodes.concurrencyHint")}>
        <Input
          name="slots"
          type="number"
          min={1}
          max={32}
          defaultValue={node.slots}
          required
        />
      </Field>
      <Field label={t("nodes.labels")}>
        <Textarea
          name="labels"
          defaultValue={JSON.stringify(node.labels, null, 2)}
          spellCheck={false}
        />
      </Field>
      <Field label={t("projects.signing")} hint={t("nodes.signingHint")}>
        <Input
          name="signing_profiles"
          defaultValue={node.signing_profiles.join(", ")}
        />
      </Field>
      <label className="flex gap-2 text-sm">
        <input type="checkbox" name="draining" defaultChecked={node.draining} />
        {t("nodes.drain")}
      </label>
    </SubmitForm>
  );
}

export function SecretDialog({
  value,
  title,
  close,
  hint,
}: {
  value?: string;
  title: string;
  close: () => void;
  hint?: string;
}) {
  const { t } = useUI();
  return (
    <Modal
      open={!!value}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={title}
      description={t("secrets.description")}
    >
      <div className="flex items-start gap-2 rounded-md border border-border bg-background p-3">
        <code className="min-w-0 flex-1 break-all text-xs leading-6 text-primary">
          {value}
        </code>
        <CopyButton value={value || ""} />
      </div>
      <div className="mt-5 text-xs leading-6 text-muted-foreground">
        {hint || t("secrets.emissaryHint")}
      </div>
      <Button className="mt-6 w-full" onClick={close}>
        {t("secrets.saved")}
      </Button>
    </Modal>
  );
}
