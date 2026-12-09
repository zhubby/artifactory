/**
 * [INPUT]: 依赖账户令牌 API、共享表单、弹窗和通知。
 * [OUTPUT]: 列出个人令牌，创建、复制一次性明文并吊销令牌。
 * [POS]: 个人安全设置中的账户级令牌管理。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Empty, ErrorBox, Field, Status, TableSkeleton } from "@/components/common";
import { SecretDialog, SubmitForm } from "@/components/forms";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api, mutation, useRemote } from "@/lib/api";
import { asError, LocalizedError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import type { PersonalToken } from "@/lib/types";

export function PersonalTokenSettings() {
  const { t, date } = useUI();
  const tokens = useRemote<PersonalToken[]>("/auth/tokens", false);
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [secret, setSecret] = useState<string>();
  const [selected, setSelected] = useState<PersonalToken>();
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState<Error>();
  const revokePending = useRef(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const revokeButton = useRef<HTMLButtonElement | null>(null);
  const cancelRevoke = useRef<HTMLButtonElement>(null);

  async function revoke() {
    if (!selected || revokePending.current) return;
    const { id } = selected;
    revokePending.current = true;
    setRevoking(true);
    setRevokeError(undefined);
    try {
      await api(`/auth/tokens/${id}`, { method: "DELETE" });
      tokens.setData(current => current?.map(token =>
        token.id === id ? { ...token, revoked_at: new Date().toISOString() } : token,
      ));
      setSelected(undefined);
      notify.success(t("common.operationSucceeded"));
      void tokens.reload();
    } catch (error) {
      setRevokeError(asError(error));
    } finally {
      revokePending.current = false;
      setRevoking(false);
    }
  }

  return (
    <section className="grid min-w-0 gap-4 border-b border-border pb-6"
      aria-label={t("accountTokens.title")}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-48">
          <h3 className="font-semibold">{t("accountTokens.title")}</h3>
          <p className="settings-description mt-1">{t("accountTokens.description")}</p>
        </div>
        <Button ref={addButton} className="min-h-11" variant="secondary" aria-haspopup="dialog" onClick={() => setAdding(true)}>
          <Plus aria-hidden="true" />{t("accountTokens.create")}
        </Button>
      </div>
      <ErrorBox message={tokens.error} />
      {tokens.error && (
        <Button variant="secondary" className="justify-self-start" onClick={() => void tokens.reload()}>
          {t("common.retry")}
        </Button>
      )}
      {tokens.data?.length === 0 ? (
        <Empty title={t("accountTokens.empty")} detail={t("accountTokens.emptyDetail")} />
      ) : (tokens.data || !tokens.error) && (
        <div className="table-scroll record-table [--record-table-width:420px]" role="region"
          aria-label={t("accountTokens.title")} tabIndex={0}>
          <table>
            <thead><tr>
              <th>{t("common.name")}</th>
              <th>{t("common.createdAt")}</th>
              <th>{t("accountTokens.expires")}</th>
              <th className="w-20">{t("common.status")}</th>
              <th className="w-16"><span className="sr-only">{t("common.action")}</span></th>
            </tr></thead>
            {tokens.data ? <tbody>
              {tokens.data.map(token => (
                <tr key={token.id}>
                  <td><span className="record-line font-medium" title={token.name}>{token.name}</span></td>
                  <td><time className="record-line" dateTime={token.created_at} title={date(token.created_at)}>{date(token.created_at)}</time></td>
                  <td><time className="record-line" dateTime={token.expires_at} title={date(token.expires_at)}>{date(token.expires_at)}</time></td>
                  <td><Status value={token.revoked_at ? "revoked" : Date.parse(token.expires_at) <= Date.now() ? "expired" : "valid"} small /></td>
                  <td>{!token.revoked_at && (
                    <Button variant="ghost" size="icon" aria-haspopup="dialog"
                      aria-label={t("accountTokens.revokeNamed", { name: token.name })}
                      onClick={event => {
                        revokeButton.current = event.currentTarget;
                        setRevokeError(undefined);
                        setSelected(token);
                      }}>
                      <Trash2 aria-hidden="true" />
                    </Button>
                  )}</td>
                </tr>
              ))}
            </tbody> : <TableSkeleton columns={["text", "text", "text", "icon", "icon"]} />}
          </table>
        </div>
      )}
      <Modal open={adding} onOpenChange={setAdding} dismissible={!saving}
        title={t("accountTokens.createTitle")} description={t("accountTokens.description")}>
        {adding && <SubmitForm modalCancel label={t("accountTokens.create")} onSubmit={async (form, markSaved) => {
          const name = String(form.get("name")).trim();
          if (!name || /\p{Cc}/u.test(name) || new TextEncoder().encode(name).length > 100)
            throw new LocalizedError("accountTokens.invalidName");
          setSaving(true);
          try {
            const created = await mutation<{ id: string; token: string }>("/auth/tokens", {
              name,
              days: Number(form.get("days")),
            });
            markSaved();
            setAdding(false);
            setSecret(created.token);
            void tokens.reload();
          } finally {
            setSaving(false);
          }
        }}>
          <Field label={t("accountTokens.name")}><Input name="name" required maxLength={100} /></Field>
          <Field label={t("accountTokens.days")}>
            <Input name="days" type="number" min={1} max={365} defaultValue={30} required />
          </Field>
        </SubmitForm>}
      </Modal>
      <SecretDialog value={secret} title={t("accountTokens.save")}
        hint={t("accountTokens.saveHint")} close={() => setSecret(undefined)}
        onCloseAutoFocus={() => addButton.current?.focus()} />
      <Modal open={!!selected} onOpenChange={open => { if (!open) setSelected(undefined); }}
        dismissible={!revoking} initialFocus={cancelRevoke}
        title={t("accountTokens.revokeTitle")}
        description={t("accountTokens.revokeDescription", { name: selected?.name ?? "" })}
        onCloseAutoFocus={() => {
          const trigger = revokeButton.current;
          (trigger?.isConnected ? trigger : addButton.current)?.focus();
        }}>
        <ErrorBox message={revokeError} />
        <div className="form-footer">
          <Button ref={cancelRevoke} variant="secondary" type="button" disabled={revoking}
            onClick={() => setSelected(undefined)}>{t("common.cancel")}</Button>
          <Button variant="destructive" type="button" disabled={revoking} onClick={() => void revoke()}>
            {t(revoking ? "common.processing" : "accountTokens.revoke")}
          </Button>
        </div>
      </Modal>
    </section>
  );
}
