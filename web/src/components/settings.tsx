/**
 * [INPUT]: 依赖设置 API、统一通知、表单及 UI 词条。
 * [OUTPUT]: 提供令牌目录、Git 凭据编辑与审计身份详情。
 * [POS]: 在独立分区实例内编辑设置；首读失败提供重试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useUI } from "@/components/providers";

import { useEffect, useRef, useState } from "react";
import { KeyRound, Pencil, Plus, ShieldCheck, Trash2 } from "lucide-react";
import {
  Empty,
  ErrorBox,
  Field,
  TableSkeleton,
  SectionTitle,
  Status,
} from "@/components/common";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/dialog";
import { CredentialDialog } from "@/components/credential-dialog";
import { SecretDialog, SubmitForm } from "@/components/forms";
import { api, mutation, useRemote } from "@/lib/api";
import { asError, LocalizedError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import type { Audit, Credential, Project, Token, User } from "@/lib/types";
import { short } from "@/lib/utils";

export function Settings({
  user,
  projects,
  section = "tokens",
  readOnly = false,
}: {
  user: User;
  projects: Project[];
  section?: string;
  readOnly?: boolean;
}) {
  const { t, date } = useUI();
  const tab = section;
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState<string>();
  const [identity, setIdentity] = useState<{ label: string; value: string }>();
  const [credentialToDelete, setCredentialToDelete] = useState<Credential>();
  const [credentialToEdit, setCredentialToEdit] = useState<Credential>();
  const [deletingCredential, setDeletingCredential] = useState(false);
  const credentialDeletePending = useRef(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const credentialEditTrigger = useRef<HTMLButtonElement>(null);
  const credentialDeleteTrigger = useRef<HTMLButtonElement>(null);
  const cancelCredentialDelete = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState<Error>();
  const [tokenProjects, setTokenProjects] = useState<string[]>([]);
  useEffect(() => {
    setAdding(false);
    setCredentialToEdit(undefined);
    setSecret(undefined);
    setError(undefined);
  }, [tab]);
  const remote = useRemote<unknown[]>(
    ["users", "emissary", "ai"].includes(tab)
      ? null
      : tab === "credentials"
        ? "/credentials"
        : tab === "audit"
          ? "/audit"
          : "/tokens",
  );
  const entries = remote.data;
  async function done() {
    setAdding(false);
    await remote.reload();
  }
  async function deleteCredential() {
    if (readOnly || !credentialToDelete || credentialDeletePending.current) return;
    credentialDeletePending.current = true;
    setDeletingCredential(true);
    setError(undefined);
    try {
      await api(`/credentials/${credentialToDelete.id}`, { method: "DELETE" });
      remote.setData(current => current?.filter(entry => (entry as Credential).id !== credentialToDelete.id));
      setCredentialToDelete(undefined);
      notify.success(t("common.operationSucceeded"));
      await remote.reload();
    } catch (error) {
      const failure = asError(error);
      setError(failure.message === "Git credential is still referenced by projects, builds or source tasks"
        ? new LocalizedError("security.credentialInUse") : failure);
    } finally {
      credentialDeletePending.current = false;
      setDeletingCredential(false);
    }
  }
  const tabs = [
    { id: "tokens", label: t("security.tokens") },
    ...(user.role === "admin"
      ? [
          { id: "credentials", label: t("security.credentials") },
          { id: "audit", label: t("security.audit") },
        ]
      : []),
  ];
  const sectionTitle = tabs.find((entry) => entry.id === tab)?.label || t("security.tokens");
  return (
    <>
      {tab !== "audit" && <div className="management-section-heading settings-heading">
        <p>{t("security.description")}</p>
        <Button ref={addButton} disabled={readOnly} aria-haspopup="dialog" onClick={() => setAdding(true)}>
          <Plus />
          {t(tab === "tokens" ? "security.createToken" : "security.addCredential")}
        </Button>
      </div>}
      <ErrorBox message={error || remote.error} />
      {!entries && remote.error && <Button variant="secondary" onClick={() => void remote.reload()}>{t("common.retry")}</Button>}
      <div
        id="settings-panel"
        role="region"
        aria-label={sectionTitle}
      >
        {tab === "credentials" && (
          <div className="notice mb-5 flex gap-3">
            <ShieldCheck className="mt-1 size-4 shrink-0" />
            <span>{t("security.credentialNotice")}</span>
          </div>
        )}
        {
          <section className="panel settings-records">
            <SectionTitle
              title={sectionTitle}
              detail={
                entries
                  ? t("common.recordCount", { count: entries.length })
                  : undefined
              }
            />
            {!entries && remote.error ? null : entries?.length === 0 ? (
              <Empty
                title={t("security.empty")}
                detail={
                  tab === "tokens"
                    ? t("security.emptyTokens")
                    : t("security.emptyDetail")
                }
              />
            ) : (
              <div className="table-scroll record-table settings-record-table" tabIndex={0} role="region"
                aria-label={sectionTitle}>
                <table>
                  <thead>
                    <tr>
                      {(tab === "tokens"
                        ? [
                            t("common.name"),
                            t("security.scopes"),
                            t("security.expires"),
                            t("common.status"),
                            "",
                          ]
                        : tab === "credentials"
                          ? [
                              t("common.name"),
                              t("common.type"),
                              t("credentials.sourceOrigin"),
                              t("common.createdAt"),
                            ]
                          : [
                              t("common.time"),
                              t("common.action"),
                              t("common.actor"),
                              t("common.resource"),
                            ]
                      ).map((label, index) => (
                        <th key={index}>{label}</th>
                      ))}
                      {tab === "credentials" && <th className="w-32">{t("common.action")}</th>}
                    </tr>
                  </thead>
                  {entries ? <tbody>
                    {tab === "tokens"
                      ? (entries as Token[]).map((token) => (
                          <tr key={token.id}>
                            <td>
                              <span className="record-line" title={token.name}>{token.name}</span>
                              <div className="settings-record-caption">
                                {t("common.projectCount", {
                                  count: token.project_ids.length,
                                })}
                              </div>
                            </td>
                            <td>
                              <span className="record-line" title={token.scopes.join(", ")}>{token.scopes.join(", ")}</span>
                            </td>
                            <td className="font-mono text-xs text-muted-foreground">
                              {date(token.expires_at)}
                            </td>
                            <td className="text-xs text-muted-foreground">
                              <Status value={token.revoked ? "revoked" : Date.parse(token.expires_at) < Date.now() ? "expired" : "valid"} small />
                            </td>
                            <td>
                              {!token.revoked && (
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  aria-label={t("security.revokeToken", {
                                    name: token.name,
                                  })}
                                  onClick={async () => {
                                    setError(undefined);
                                    try {
                                      await api(`/tokens/${token.id}`, {
                                        method: "DELETE",
                                      });
                                      notify.success(t("common.operationSucceeded"));
                                      await remote.reload();
                                    } catch (error) {
                                      setError(asError(error));
                                    }
                                  }}
                                >
                                  <Trash2 />
                                </Button>
                              )}
                            </td>
                          </tr>
                        ))
                      : tab === "credentials"
                        ? (entries as Credential[]).map((credential) => (
                            <tr key={credential.id}>
                              <td className="font-medium" title={credential.name}>{credential.name}</td>
                              <td>
                                <span className="tag">{credential.kind}</span>
                              </td>
                              <td>
                                <span className="record-line font-mono text-xs text-muted-foreground" title={credential.source_origin ?? undefined}>
                                  {credential.source_origin || t("credentials.originUnset")}
                                </span>
                              </td>
                              <td className="font-mono text-xs text-muted-foreground">
                                {date(credential.created_at)}
                              </td>
                              <td>
                                <div className="flex items-center gap-1">
                                  {!readOnly && (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      aria-haspopup="dialog"
                                      aria-label={t("credentials.editAction", { name: credential.name })}
                                      title={t("credentials.edit")}
                                      onClick={(event) => {
                                        credentialEditTrigger.current = event.currentTarget;
                                        setCredentialToEdit(credential);
                                      }}
                                    >
                                      <Pencil aria-hidden="true" />
                                    </Button>
                                  )}
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    disabled={readOnly}
                                    aria-label={t("security.deleteCredential", { name: credential.name })}
                                    onClick={(event) => {
                                      credentialDeleteTrigger.current = event.currentTarget;
                                      setError(undefined);
                                      setCredentialToDelete(credential);
                                    }}
                                  >
                                    <Trash2 aria-hidden="true" />
                                  </Button>
                                </div>
                              </td>
                            </tr>
                          ))
                        : (entries as Audit[]).map((entry) => (
                            <tr key={entry.id}>
                              <td className="font-mono text-xs text-muted-foreground">
                                {date(entry.created_at)}
                              </td>
                              <td className="font-mono text-xs" title={entry.action}>
                                {entry.action}
                              </td>
                              <td className="font-mono text-xs text-muted-foreground">
                                <Button variant="ghost" size="sm" title={entry.actor} onClick={() => setIdentity({ label: t("common.actor"), value: entry.actor })}>{short(entry.actor)}</Button>
                              </td>
                              <td className="font-mono text-xs text-muted-foreground">
                                <Button variant="ghost" size="sm" title={entry.resource_id} onClick={() => setIdentity({ label: t("common.resource"), value: entry.resource_id })}>{short(entry.resource_id)}</Button>
                              </td>
                            </tr>
                          ))}
                  </tbody> : <TableSkeleton columns={tab === "tokens"
                    ? ["stacked", "text", "text", "icon", "icon"]
                    : tab === "credentials"
                      ? ["text", "text", "text", "text", "icon"]
                      : ["text", "text", "text", "text"]} />}
                </table>
              </div>
            )}
          </section>
        }
      </div>
      <Modal
        open={!!credentialToDelete && !readOnly}
        onOpenChange={(open) => {
          if (!open && !credentialDeletePending.current) setCredentialToDelete(undefined);
        }}
        dismissible={!deletingCredential}
        title={t("security.deleteCredentialTitle")}
        description={t("security.deleteCredentialDescription", { name: credentialToDelete?.name ?? "" })}
        initialFocus={cancelCredentialDelete}
        onCloseAutoFocus={() => {
          const trigger = credentialDeleteTrigger.current;
          if (trigger?.isConnected) trigger.focus();
          else addButton.current?.focus();
        }}
      >
        <div className="form-footer">
          <Button
            ref={cancelCredentialDelete}
            type="button"
            variant="secondary"
            disabled={deletingCredential}
            onClick={() => setCredentialToDelete(undefined)}
          >
            {t("common.cancel")}
          </Button>
          <Button type="button" variant="destructive" disabled={deletingCredential} onClick={() => void deleteCredential()}>
            {t(deletingCredential ? "common.processing" : "security.deleteCredentialTitle")}
          </Button>
        </div>
      </Modal>
      <Modal open={!!identity} onOpenChange={(open) => { if (!open) setIdentity(undefined); }}
        title={identity?.label} description={t("security.audit")}>
        <code className="block break-all select-all">{identity?.value}</code>
      </Modal>
      {tab === "credentials" ? (
        <>
          <CredentialDialog
            open={adding && !readOnly}
            onOpenChange={setAdding}
            onSaved={() => void remote.reload({ progress: "background" })}
            trigger={addButton}
          />
          <CredentialDialog
            open={!!credentialToEdit && !readOnly}
            onOpenChange={(open) => { if (!open) setCredentialToEdit(undefined); }}
            onSaved={() => void remote.reload({ progress: "background" })}
            trigger={credentialEditTrigger}
            fallbackTrigger={addButton}
            credential={credentialToEdit}
          />
        </>
      ) : tab === "tokens" && (
        <Modal
          open={adding && !readOnly}
          onOpenChange={setAdding}
          title={t("security.createProjectToken")}
          description={t("security.tokenHint")}
        >
          {adding && !readOnly && (
            <SubmitForm
              label={t("security.createToken")}
              onCancel={() => setAdding(false)}
              onSubmit={async (form) => {
                const result = await mutation<{ token: string }>("/tokens", {
                  name: form.get("name"),
                  project_ids: form.getAll("projects"),
                  scopes: form.getAll("scopes"),
                  days: Number(form.get("days")),
                });
                await done();
                setSecret(result.token);
              }}
            >
              <Field label={t("security.tokenName")}>
                <Input name="name" required maxLength={100} />
              </Field>
              <fieldset className="settings-choice-group">
                <legend className="mb-3 text-sm font-medium">
                  {t("security.projects")}
                </legend>
                <div className="settings-project-choices">
                  {projects.map((project) => (
                    <label key={project.id}>
                      <input
                        type="checkbox"
                        name="projects"
                        value={project.id}
                        checked={tokenProjects.includes(project.id)}
                        onChange={(event) =>
                          setTokenProjects((previous) =>
                            event.target.checked
                              ? [...previous, project.id]
                              : previous.filter((id) => id !== project.id),
                          )
                        }
                      />
                      {project.name}
                    </label>
                  ))}
                  {!projects.length && (
                    <p className="text-xs text-muted-foreground">
                      {t("security.noProjects")}
                    </p>
                  )}
                </div>
              </fieldset>
              <fieldset className="settings-choice-group">
                <legend className="mb-3 text-sm font-medium">
                  {t("security.scopes")}
                </legend>
                <div className="settings-scope-choices">
                  {(!tokenProjects.length ||
                  tokenProjects.some(
                    (id) =>
                      projects.find((project) => project.id === id)
                        ?.effective_role === "viewer",
                  )
                    ? ["read"]
                    : ["read", "build", "release"]
                  ).map((scope) => (
                    <label key={scope}>
                      <input
                        type="checkbox"
                        name="scopes"
                        value={scope}
                        defaultChecked={scope === "read"}
                      />
                      {scope}
                    </label>
                  ))}
                </div>
              </fieldset>
              <Field label={t("security.days")}>
                <Input
                  name="days"
                  type="number"
                  min={1}
                  max={365}
                  defaultValue={30}
                  required
                />
              </Field>
            </SubmitForm>
          )}
        </Modal>
      )}
      <SecretDialog
        value={secret}
        title={t("security.saveToken")}
        close={() => setSecret(undefined)}
      />
      {tab === "tokens" && <div className="settings-footnote">
        <KeyRound size={15} aria-hidden="true" />
        {t("security.notice")}
      </div>}
    </>
  );
}
