/**
 * [INPUT]: 依赖工作空间对象存储凭据 API、共享表单与权限状态。
 * [OUTPUT]: 展示连接摘要，通过弹窗新增、编辑与停用 S3 凭据。
 * [POS]: 工作空间访问与安全分区。编辑仅回显连接元数据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useId, useRef, useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { Empty, ErrorBox, Field, Loading, SectionTitle, Status } from "@/components/common";
import { SubmitForm } from "@/components/forms";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { mutation, useRemote } from "@/lib/api";

const path = "/storage-credentials";
const connectionFields = ["endpoint", "region", "bucket"] as const;

interface StorageCredential {
  id: string;
  name: string;
  endpoint: string;
  region: string;
  bucket: string;
  enabled: boolean;
}

type Dialog = { action: "add" } | { action: "edit" | "disable"; row: StorageCredential };

export function StorageCredentials({ readOnly }: { readOnly: boolean }) {
  const { t } = useUI();
  const remote = useRemote<StorageCredential[]>(path, false);
  const [dialog, setDialog] = useState<Dialog>();
  const [saving, setSaving] = useState(false);
  const actionTrigger = useRef<HTMLButtonElement>(null);
  const addTrigger = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const row = dialog && "row" in dialog ? dialog.row : undefined;
  const disabling = dialog?.action === "disable";
  const title = t(`storageCredentials.${dialog?.action ?? "add"}`);
  const fieldHint = useId();

  return (
    <section className="panel settings-image-directory settings-storage-credentials">
      <SectionTitle title={t("workspace.settingsStorageCredentials")}
        detail={remote.data && t("common.recordCount", { count: remote.data.length })} live>
        {!readOnly && (
          <Button ref={addTrigger} type="button" aria-haspopup="dialog" onClick={() => {
            actionTrigger.current = addTrigger.current;
            setDialog({ action: "add" });
          }}>
            <Plus aria-hidden="true" />{t("storageCredentials.add")}
          </Button>
        )}
      </SectionTitle>
      <ErrorBox message={remote.error} />
      {!remote.data && (remote.error ? (
        <div className="settings-retry">
          <Button variant="secondary" onClick={() => void remote.reload()}>{t("common.retry")}</Button>
        </div>
      ) : <Loading variant="list" />)}
      {remote.data?.length === 0 && <Empty title={t("storageCredentials.empty")} detail={t("storageCredentials.emptyHint")} />}
      {!!remote.data?.length && (
        <ul className="settings-image-list">
          {remote.data.map(row => (
            <li key={row.id} className="settings-image-credential">
              <div className="settings-image-identity">
                <div><h3 title={row.name}>{row.name}</h3><p title={row.endpoint}>{row.endpoint}</p></div>
                <Status value={row.enabled ? "enabled" : "disabled"}
                  label={t(row.enabled ? "images.enabled" : "images.disabled")} small />
              </div>
              <dl className="settings-image-reference">
                <div className="flex min-w-0 items-baseline gap-2 text-xs">
                  <dt className="shrink-0 text-muted-foreground">{t("storageCredentials.bucket")}</dt>
                  <dd className="min-w-0 wrap-anywhere font-mono">{row.bucket}</dd>
                </div>
                <div className="flex min-w-0 items-baseline gap-2 text-xs">
                  <dt className="shrink-0 text-muted-foreground">{t("storageCredentials.region")}</dt>
                  <dd className="min-w-0 wrap-anywhere font-mono">{row.region}</dd>
                </div>
              </dl>
              {!readOnly && row.enabled && (
                <div className="settings-image-actions">
                  <Button type="button" variant="ghost" size="icon" aria-haspopup="dialog"
                    aria-label={t("storageCredentials.editAction", { name: row.name })}
                    onClick={event => {
                      actionTrigger.current = event.currentTarget;
                      setDialog({ action: "edit", row });
                    }}>
                    <Pencil aria-hidden="true" />
                  </Button>
                  <Button type="button" variant="secondary" size="sm" aria-haspopup="dialog"
                    aria-label={t("storageCredentials.disableAction", { name: row.name })}
                    onClick={event => {
                      actionTrigger.current = event.currentTarget;
                      setDialog({ action: "disable", row });
                    }}>
                    {t("storageCredentials.disableShort")}
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <Modal open={!!dialog && !readOnly} onOpenChange={open => { if (!open) setDialog(undefined); }}
        dismissible={!saving} initialFocus={disabling ? undefined : nameInput}
        size={disabling ? "default" : "wizard"}
        onCloseAutoFocus={() => {
          if (actionTrigger.current?.isConnected) actionTrigger.current.focus();
          else addTrigger.current?.focus();
        }}
        title={title} description={disabling
          ? t("storageCredentials.disableHint", { name: row?.name ?? "" })
          : t(row ? "storageCredentials.editHint" : "storageCredentials.addHint")}>
        {dialog && (
          <SubmitForm modalCancel disabled={saving || readOnly} label={disabling ? title : undefined} onSubmit={async (form, markSaved) => {
            setSaving(true);
            try {
              if (disabling && row) {
                await mutation(`${path}/${row.id}`, {}, "DELETE");
                actionTrigger.current = addTrigger.current;
                remote.setData(items => items?.map(item => item.id === row.id ? { ...item, enabled: false } : item));
              } else {
                const value = (key: string) => String(form.get(key) ?? "");
                await mutation(row ? `${path}/${row.id}` : path, {
                  name: value("name").trim(),
                  endpoint: value("endpoint").trim(),
                  region: value("region").trim(),
                  bucket: value("bucket").trim(),
                  access_key_id: value("access_key_id") || undefined,
                  secret_access_key: value("secret_access_key") || undefined,
                }, row ? "PATCH" : "POST");
              }
              markSaved();
              setDialog(undefined);
              void remote.reload({ progress: "background" });
            } finally {
              setSaving(false);
            }
          }}>
            {!disabling && (
              <>
                <Field label={t("credentials.name")}>
                  <Input ref={nameInput} name="name" required maxLength={100} defaultValue={row?.name} autoComplete="off" />
                </Field>
                {connectionFields.map(key => (
                  <Field key={key} label={t(`storageCredentials.${key}`)}>
                    <Input name={key} required type={key === "endpoint" ? "url" : "text"}
                      placeholder={key === "endpoint" ? "https://s3.example.com" : undefined}
                      defaultValue={row?.[key]} autoComplete="off" spellCheck={false} />
                  </Field>
                ))}
                <Field label="Access Key ID">
                  <Input name="access_key_id" required={!row} type="password" autoComplete="new-password"
                    aria-describedby={row ? fieldHint : undefined} />
                </Field>
                <Field label="Secret Access Key">
                  <Input name="secret_access_key" required={!row} type="password" autoComplete="new-password"
                    aria-describedby={row ? fieldHint : undefined} />
                </Field>
                {row && <p id={fieldHint} className="text-xs text-muted-foreground">{t("storageCredentials.keepKeys")}</p>}
              </>
            )}
          </SubmitForm>
        )}
      </Modal>
    </section>
  );
}
