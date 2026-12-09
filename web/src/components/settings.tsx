/**
 * [INPUT]: 依赖设置 API、统一通知、表单及 UI 词条。
 * [OUTPUT]: 提供工作空间的 Git 凭据目录和编辑入口。
 * [POS]: 在独立分区实例内编辑设置；首读失败提供重试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useUI } from "@/components/providers";

import { useRef, useState } from "react";
import { Pencil, Plus, ShieldCheck, Trash2 } from "lucide-react";
import {
  Empty,
  ErrorBox,
  TableSkeleton,
  SectionTitle,
} from "@/components/common";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { CredentialDialog } from "@/components/credential-dialog";
import { api, useRemote } from "@/lib/api";
import { asError, LocalizedError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import type { Credential } from "@/lib/types";

export function Settings({ readOnly = false }: { readOnly?: boolean }) {
  const { t, date } = useUI();
  const [adding, setAdding] = useState(false);
  const [credentialToDelete, setCredentialToDelete] = useState<Credential>();
  const [credentialToEdit, setCredentialToEdit] = useState<Credential>();
  const [deletingCredential, setDeletingCredential] = useState(false);
  const credentialDeletePending = useRef(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const credentialEditTrigger = useRef<HTMLButtonElement>(null);
  const credentialDeleteTrigger = useRef<HTMLButtonElement>(null);
  const cancelCredentialDelete = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState<Error>();
  const remote = useRemote<Credential[]>("/credentials");
  const entries = remote.data;

  async function deleteCredential() {
    if (readOnly || !credentialToDelete || credentialDeletePending.current) return;
    credentialDeletePending.current = true;
    setDeletingCredential(true);
    setError(undefined);
    try {
      await api(`/credentials/${credentialToDelete.id}`, { method: "DELETE" });
      remote.setData(current => current?.filter(entry => entry.id !== credentialToDelete.id));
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
  const sectionTitle = t("security.credentials");
  return (
    <>
      <div className="management-section-heading settings-heading">
        <p>{t("security.description")}</p>
        <Button ref={addButton} disabled={readOnly} aria-haspopup="dialog" onClick={() => setAdding(true)}>
          <Plus />
          {t("security.addCredential")}
        </Button>
      </div>
      <ErrorBox message={error || remote.error} />
      {!entries && remote.error && <Button variant="secondary" onClick={() => void remote.reload()}>{t("common.retry")}</Button>}
      <div
        id="settings-panel"
        role="region"
        aria-label={sectionTitle}
      >
        <div className="notice mb-5 flex gap-3">
          <ShieldCheck className="mt-1 size-4 shrink-0" />
          <span>{t("security.credentialNotice")}</span>
        </div>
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
              detail={t("security.emptyDetail")}
            />
          ) : (
            <div className="table-scroll record-table settings-record-table" tabIndex={0} role="region"
              aria-label={sectionTitle}>
              <table>
                <thead>
                  <tr>
                    <th>{t("common.name")}</th>
                    <th>{t("common.type")}</th>
                    <th>{t("credentials.sourceOrigin")}</th>
                    <th>{t("common.createdAt")}</th>
                    <th className="w-32">{t("common.action")}</th>
                  </tr>
                </thead>
                {entries ? <tbody>
                  {entries.map((credential) => (
                    <tr key={credential.id}>
                      <td className="font-medium" title={credential.name}>{credential.name}</td>
                      <td>
                        <span className="tag">{credential.kind}</span>
                      </td>
                      <td>
                        <span className="record-line font-mono text-code text-muted-foreground" title={credential.source_origin ?? undefined}>
                          {credential.source_origin || t("credentials.originUnset")}
                        </span>
                      </td>
                      <td className="font-mono text-code text-muted-foreground">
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
                ))}
                </tbody> : <TableSkeleton columns={["text", "text", "text", "text", "icon"]} />}
              </table>
            </div>
          )}
        </section>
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
  );
}
