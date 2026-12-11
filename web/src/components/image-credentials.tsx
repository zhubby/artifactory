/**
 * [INPUT]: 依赖可访问项目、镜像凭据 API、共享弹窗和统一表单。
 * [OUTPUT]: 提供项目筛选、凭据摘要、引用复制、新增、编辑与停用。
 * [POS]: 工作空间和项目共用项目凭据列表。列表刷新保留弹窗草稿。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useRef, useState } from "react";
import { FolderKanban, Pencil, Plus } from "lucide-react";
import { useUI } from "@/components/providers";
import { CopyButton, Empty, ErrorBox, Field, Loading, SectionTitle, Status } from "@/components/common";
import { SubmitForm } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { mutation, useRemote } from "@/lib/api";
import { LocalizedError } from "@/lib/errors";
import type { ImageCredential, Project } from "@/lib/types";

export function WorkspaceImageCredentials({ projects, readOnly }: { projects: Project[]; readOnly: boolean }) {
  const { t } = useUI();
  const [selectedId, setSelectedId] = useState("");
  const project = projects.find(item => item.id === selectedId) ?? projects[0];

  if (!project) return <section className="panel settings-image-directory">
    <Empty title={t("workspaces.noProjects")} detail={t("security.noProjects")} />
  </section>;

  return <div className="grid min-w-0 gap-4">
    <div className="filter-controls">
      <Select aria-label={t("workspace.project")} value={project.id} leadingIcon={<FolderKanban size={16} />}
        onChange={event => setSelectedId(event.target.value)}>
        {projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </Select>
    </div>
    <ImageCredentials key={project.id} projectId={project.id}
      editable={!readOnly && project.status === "active" && project.effective_role === "admin"} />
  </div>;
}

export function ImageCredentials({ projectId, editable }: { projectId: string; editable: boolean }) {
  const { t } = useUI();
  const path = `/projects/${projectId}/image-credentials`;
  const remote = useRemote<ImageCredential[]>(path);
  const [kind, setKind] = useState("registry");
  const [editor, setEditor] = useState<"new" | ImageCredential>();
  const [disableTarget, setDisableTarget] = useState<ImageCredential>();
  const [submitting, setSubmitting] = useState(false);
  const pending = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const editorTrigger = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const editing = editor !== "new" ? editor : undefined;

  return <section className="panel settings-image-credentials">
    <SectionTitle title={t("images.credentials")} detail={remote.data ? t("common.recordCount", { count: remote.data.length }) : undefined} live>
      {editable && <Button ref={trigger} type="button" aria-haspopup="dialog" onClick={event => {
        editorTrigger.current = event.currentTarget;
        setKind("registry");
        setEditor("new");
      }}><Plus aria-hidden="true" />{t("images.addCredential")}</Button>}
    </SectionTitle>
    <ErrorBox message={remote.error} />
    <div className="settings-image-directory">{!remote.data ? remote.error ? <div className="settings-retry"><Button variant="secondary" onClick={() => void remote.reload()}>{t("common.retry")}</Button></div> : <Loading variant="list" /> : !remote.data.length ? <Empty title={t("images.noCredentials")} detail={t("images.noCredentialsHint")} /> : <ul className="settings-image-list">{remote.data.map(credential => <li key={credential.id} className="settings-image-credential">
      <div className="settings-image-identity">
        <div>
          <h3 title={credential.name}>{credential.name}</h3>
          <p title={credential.registry_origin || undefined}>
            {credential.kind === "registry" ? credential.registry_origin || t("images.registryCredential") : "BuildKit Secret"}
          </p>
        </div>
        <Status value={credential.enabled ? "enabled" : "disabled"} label={t(credential.enabled ? "images.enabled" : "images.disabled")} small />
      </div>
      <div className="settings-image-reference"><span>{t("images.credentialReference")}</span><code title={credential.id}>{credential.id}</code></div>
      <div className="settings-image-actions">
        <CopyButton value={credential.id} />
        {editable && credential.enabled && <>
          <Button type="button" size="icon" variant="ghost" aria-haspopup="dialog"
            aria-label={t("images.editCredentialAction", { name: credential.name })}
            title={t("images.editCredential")}
            onClick={event => {
              editorTrigger.current = event.currentTarget;
              setKind(credential.kind);
              setEditor(credential);
            }}>
            <Pencil aria-hidden="true" />
          </Button>
          <Button type="button" size="sm" variant="secondary" aria-haspopup="dialog" onClick={() => setDisableTarget(credential)}>
            {t("images.disable")}
          </Button>
        </>}
      </div>
    </li>)}</ul>}</div>
    <Modal
      open={!!editor && editable}
      onOpenChange={open => { if (!open && !pending.current) setEditor(undefined); }}
      dismissible={!submitting}
      title={t(editing ? "images.editCredential" : "images.addCredential")}
      description={t(editing ? kind === "registry" ? "images.editRegistryHint" : "images.editSecretHint" : "images.credentialHint")}
      initialFocus={nameInput}
      onCloseAutoFocus={() => {
        if (editorTrigger.current?.isConnected) editorTrigger.current.focus();
        else trigger.current?.focus();
      }}
    >
      {editor && <SubmitForm modalCancel label={t(editing ? "common.save" : "images.addCredential")} onSubmit={async (form, markSaved) => {
        if (pending.current || !editable) return;
        pending.current = true;
        setSubmitting(true);
        try {
          const name = String(form.get("name") ?? "").trim();
          const username = String(form.get("username") ?? "");
          const password = String(form.get("password") ?? "");
          const value = String(form.get("value") ?? "");
          if (editing) {
            if (kind === "registry" && (username || password) && (!username.trim() || !password)) {
              throw new LocalizedError("images.replacementLoginRequired");
            }
            const material = kind === "registry"
              ? (username && password ? { kind, username, password } : undefined)
              : (value ? { kind, value } : undefined);
            await mutation(`${path}/${editing.id}`, { name, material }, "PUT");
            remote.setData(rows => rows?.map(row => row.id === editing.id ? { ...row, name } : row));
          } else {
            const material = kind === "registry"
              ? { kind, name, login: { endpoint: form.get("endpoint"), username, password } }
              : { kind, name, value };
            await mutation(path, material);
          }
          markSaved();
          setEditor(undefined);
          void remote.reload({ progress: "background" });
        } finally {
          pending.current = false;
          setSubmitting(false);
        }
      }}>
        <fieldset disabled={submitting} className="form-stack">
          {!editing && <Field label={t("images.kind")}>
            <Select name="kind" value={kind} onChange={event => setKind(event.target.value)} disabled={submitting}>
              <option value="registry">{t("images.registryCredential")}</option>
              <option value="secret">BuildKit Secret</option>
            </Select>
          </Field>}
          <Field label={t("images.name")}>
            <Input ref={nameInput} name="name" defaultValue={editing?.name} required maxLength={100} autoComplete="off" />
          </Field>
          {kind === "registry" ? <>
            {editing ? <dl className="grid gap-2 text-sm">
              <dt className="font-medium">{t("images.endpoint")}</dt>
              <dd className="break-all text-muted-foreground">{editing.registry_origin || "—"}</dd>
            </dl> : <Field label={t("images.endpoint")}>
              <Input name="endpoint" type="url" required placeholder="https://registry.example.com" />
            </Field>}
            <Field label={t("images.username")}>
              <Input name="username" required={!editing} autoComplete="off" />
            </Field>
            <Field label={t("images.password")}>
              <Input name="password" type="password" required={!editing} autoComplete="new-password" />
            </Field>
          </> : <Field label={t("images.secret")}>
            <Input name="value" type="password" required={!editing} autoComplete="new-password" />
          </Field>}
        </fieldset>
      </SubmitForm>}
    </Modal>
    <Modal
      open={!!disableTarget && editable}
      onOpenChange={open => { if (!open) setDisableTarget(undefined); }}
      dismissible={!submitting}
      title={t("images.disableCredential")}
      description={t("images.disableCredentialHint", { name: disableTarget?.name ?? "" })}
      onCloseAutoFocus={() => {
        if (document.activeElement === document.body) trigger.current?.focus();
      }}
    >
      {disableTarget && (
        <SubmitForm modalCancel label={t("images.disableCredential")} onSubmit={async () => {
          setSubmitting(true);
          try {
            await mutation(`${path}/${disableTarget.id}`, {}, "DELETE");
            remote.setData(rows => rows?.map(row => row.id === disableTarget.id ? { ...row, enabled: false } : row));
            setDisableTarget(undefined);
            void remote.reload({ progress: "background" });
          } finally {
            setSubmitting(false);
          }
        }}>
          <p className="text-sm text-muted-foreground">
            {t("images.credentialReference")} <code className="break-all">{disableTarget.id}</code>
          </p>
        </SubmitForm>
      )}
    </Modal>
  </section>;
}
