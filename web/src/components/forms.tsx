/**
 * [INPUT]: 依赖共享 Select、业务 API、全局通知、UI 词条和输入控件。
 * [OUTPUT]: 提供三步项目接入、项目设置表单与密钥查看弹窗。
 * [POS]: 收集业务输入；提交反馈不占用表单布局。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { Select } from "@/components/ui/select";

import { useUI } from "@/components/providers";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { CopyButton, ErrorBox, Field, Loading } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Modal, ModalClose } from "@/components/ui/dialog";
import { mutation, useRemote } from "@/lib/api";
import { asError, LocalizedError } from "@/lib/errors";
import { notify } from "@/lib/notify";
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
  successMessage,
}: {
  children: ReactNode;
  onSubmit: (form: FormData, markSaved: () => void) => Promise<void>;
  label?: string;
  onCancel?: () => void;
  successMessage?: string | false;
}) {
  const { t } = useUI();
  const [error, setError] = useState<Error>();
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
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
      {children}
      <div className="form-footer">
        {onCancel && (
          <Button variant="secondary" type="button" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
        )}
        <Button type="submit" disabled={busy}>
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
  onCancel,
  done,
}: {
  pools?: Pool[];
  credentials?: Credential[];
  project?: Project;
  nodes?: Node[];
  canManageResources?: boolean;
  section?: "all" | "general" | "resources";
  onCancel?: () => void;
  done: () => void;
}) {
  const { t } = useUI();
  const creating = !project;
  const general = section !== "resources";
  const resources = section !== "general";
  const grantsEditable = canManageResources && resources;
  const formId = useId();
  const question = useRef<HTMLHeadingElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const repositoryInput = useRef<HTMLInputElement>(null);
  const advanced = useRef<HTMLDetailsElement>(null);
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
      "/model-options",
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
    canManageResources && accessMode === "nodes" && (!creating || step === "configuration")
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
      credential_id: grantsEditable ? string(form, "credential_id") || null : project?.credential_id,
      node_access: grantsEditable ? { mode: accessMode, ids: selectedGrants } : undefined,
      signing_profiles: grantsEditable ? csv(string(form, "signing_profiles")) : project?.signing_profiles,
      model_profile_id: model || null,
      build_context: general ? string(form, "build_context") : project?.build_context || "",
      source_credentials: grantsEditable ? bindings : project?.source_credentials,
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
      if (bindings.some((binding) => !validRepositoryAddress(binding.repository_url) || !binding.credential_id)) {
        if (advanced.current) advanced.current.open = true;
        if (element.reportValidity()) {
          setError(new LocalizedError("projects.connection.invalidRepository"));
        }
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
  const credentialField = (
    <Field label={t("projects.credential")}>
      <Select
        name="credential_id"
        className="input"
        defaultValue={project?.credential_id || ""}
      >
        <option value="">{t("projects.anonymous")}</option>
        {credentials.map((credential) => (
          <option value={credential.id} key={credential.id}>
            {credential.name} · {credential.kind}
          </option>
        ))}
      </Select>
    </Field>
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
      <Field
        label={t("ai.projectContext")}
        hint={t("ai.projectContextHint")}
      >
        <Textarea
          name="build_context"
          defaultValue={project?.build_context}
          maxLength={16000}
        />
      </Field>
    </>
  );
  const submoduleFields = (
    <fieldset disabled={!canManageResources} className="space-y-3">
      <legend className="text-sm font-medium">
        {t("ai.submoduleCredentials")}
      </legend>
      <p className="text-xs leading-5 text-muted-foreground">
        {t("ai.submoduleHint")}
      </p>
      {bindings.map((binding, index) => (
        <div className="grid gap-2" key={index}>
          <Input
            aria-label={t("projects.repository")}
            placeholder="https://git.example.com/team/library.git"
            value={binding.repository_url}
            onChange={(event) =>
              setBindings(
                bindings.map((entry, i) =>
                  i === index
                    ? { ...entry, repository_url: event.target.value }
                    : entry,
                ),
              )
            }
            required
          />
          <div className="flex gap-2">
            <Select
              className="input min-w-0 flex-1"
              aria-label={t("projects.credential")}
              required
              value={binding.credential_id}
              onChange={(event) =>
                setBindings(
                  bindings.map((entry, i) =>
                    i === index
                      ? { ...entry, credential_id: event.target.value }
                      : entry,
                  ),
                )
              }
            >
              <option value="">{t("projects.credential")}</option>
              {credentials.map((credential) => (
                <option key={credential.id} value={credential.id}>
                  {credential.name}
                </option>
              ))}
            </Select>
            <Button
              type="button"
              variant="ghost"
              onClick={(event) => {
                event.currentTarget.form?.setAttribute("data-dirty", "true");
                setBindings(bindings.filter((_, i) => i !== index));
              }}
            >
              {t("ai.remove")}
            </Button>
          </div>
        </div>
      ))}
      <Button
        type="button"
        variant="secondary"
        onClick={(event) => {
          event.currentTarget.form?.setAttribute("data-dirty", "true");
          setBindings([
            ...bindings,
            { repository_url: "", credential_id: "" },
          ]);
        }}
      >
        {t("ai.addBinding")}
      </Button>
    </fieldset>
  );

  if (!creating) return (
    <SubmitForm onCancel={onCancel ?? done} onSubmit={async (form) => {
      if (general) validateName(string(form, "name"));
      await mutation(`/projects/${project!.id}`, projectInput(form), "PATCH");
      done();
    }}>
      {general && <>{nameField}{repositoryField}</>}
      <ErrorBox message={models.error} />
      {resources && <fieldset disabled={!canManageResources} className="form-stack">
        {credentialField}
        {resourceFields}
      </fieldset>}
      {resources && !canManageResources && <p className="notice">{t("tenants.resourcesAdminOnly")}</p>}
      {general && modelFields}
      {resources && submoduleFields}
    </SubmitForm>
  );

  const stepIndex = projectSteps.indexOf(step);
  const primaryDisabled = pending
    || (step === "repository" && !repositoryDraft.trim())
    || (step === "configuration" && !nameDraft.trim());
  const reviewRows = step === "review" && review ? [
    [t("projects.repository"), review.repository_url],
    [t("projects.credential"), credentials.find(item => item.id === review.credential_id)?.name ?? t("projects.anonymous")],
    [t("projects.name"), review.name],
    [t(review.node_access?.mode === "nodes" ? "navigation.nodes" : "projects.pools"), review.node_access?.mode === "nodes"
      ? t("tenants.selectedDevices", { count: review.node_access.ids.length })
      : pools.filter(pool => review.node_access?.ids.includes(pool.id)).map(pool => pool.name).join(", ") || t("common.none")],
    [t("projects.signing"), review.signing_profiles?.join(", ") || t("common.none")],
    [t("ai.modelProfile"), models.data?.find(profile => profile.id === review.model_profile_id)?.name ?? (review.model_profile_id || t("ai.platformDefault"))],
    ...(review.build_context ? [[t("ai.projectContext"), review.build_context]] : []),
    ...(review.source_credentials?.length ? [[t("ai.submoduleCredentials"), review.source_credentials.map(binding => {
      const credential = credentials.find(item => item.id === binding.credential_id);
      return `${binding.repository_url} · ${credential?.name ?? binding.credential_id}`;
    }).join("\n")]] : []),
  ] : [];

  return (
    <Modal open size="wide" title={t("projects.dialogTitle")} description={t("projects.dialogDetail")}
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
            <div className="form-stack">{repositoryField}{credentialField}</div>
          </div>
          <div hidden={step !== "configuration"}>
            <div className="form-stack">
              {nameField}
              {resourceFields}
              <details ref={advanced} className="wizard-advanced">
                <summary>{t("projects.connection.advanced")}</summary>
                <div className="form-stack mt-4">
                  <ErrorBox message={models.error} />
                  {modelFields}
                  {submoduleFields}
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

export function CredentialForm({ done }: { done: () => void }) {
  const { t } = useUI();
  const [kind, setKind] = useState("https");
  return (
    <SubmitForm
      onCancel={done}
      onSubmit={async (form) => {
        await mutation("/credentials", {
          name: string(form, "name"),
          kind,
          username: string(form, "username"),
          secret: string(form, "secret"),
          known_hosts: string(form, "known_hosts"),
        });
        done();
      }}
    >
      <Field label={t("credentials.name")}>
        <Input name="name" required maxLength={100} />
      </Field>
      <Field label={t("credentials.method")}>
        <Select
          className="input"
          value={kind}
          onChange={(event) => setKind(event.target.value)}
        >
          <option value="https">{t("credentials.https")}</option>
          <option value="ssh">{t("credentials.ssh")}</option>
        </Select>
      </Field>
      {kind === "https" && (
        <Field label={t("credentials.username")}>
          <Input name="username" autoComplete="off" />
        </Field>
      )}
      <Field
        label={
          kind === "ssh" ? t("credentials.privateKey") : t("credentials.secret")
        }
        hint={t("credentials.secretHint")}
      >
        {kind === "ssh" ? (
          <Textarea
            name="secret"
            required
            autoComplete="off"
            spellCheck={false}
          />
        ) : (
          <Input
            name="secret"
            type="password"
            required
            autoComplete="new-password"
          />
        )}
      </Field>
      {kind === "ssh" && (
        <Field
          label={t("credentials.knownHosts")}
          hint={t("credentials.knownHostsHint")}
        >
          <Textarea name="known_hosts" required spellCheck={false} />
        </Field>
      )}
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
