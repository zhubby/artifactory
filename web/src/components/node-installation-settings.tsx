/**
 * [INPUT]: 依赖系统安装配置 API、服务器权限投影与工作空间只读状态。
 * [OUTPUT]: 展示设备公开地址，在弹窗保存新地址。
 * [POS]: Emissary 设置的安装入口；权限由服务端真实账户角色决定。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useUI } from "@/components/providers";
import { useState } from "react";
import { Pencil } from "lucide-react";
import { ErrorBox, Field, Loading } from "@/components/common";
import { SubmitForm } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { mutation, useRemote } from "@/lib/api";
import type { NodeInstallationSettings as InstallationSettings } from "@/lib/node-installation";

export function NodeInstallationSettings({ readOnly }: { readOnly: boolean }) {
  const { t } = useUI();
  const settings = useRemote<InstallationSettings>("/system/node-installation", false);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const editable = !readOnly && settings.data?.can_edit;
  return <section className="panel management-section" data-testid="node-installation-settings">
    <div className="settings-editor-heading">
      <h2>{t("installation.settingsTitle")}</h2>
      {editable && <Button variant="secondary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Pencil aria-hidden="true" />{t("installation.editEndpoint")}
      </Button>}
    </div>
    <p className="management-description">{t("installation.settingsDescription")}</p>
    <ErrorBox message={settings.error} />
    {!settings.data ? settings.error ? <Button variant="secondary" onClick={() => void settings.reload()}>{t("common.retry")}</Button> : <Loading /> : <>
      <dl className="settings-readout">
        <div><dt>{t("installation.endpoint")}</dt><dd className="font-mono">{settings.data.device_endpoint || t("installation.notConfigured")}</dd></div>
      </dl>
      {!settings.data.can_edit && <p className="management-description">{t("installation.systemAdminOnly")}</p>}
    </>}
    <Modal open={!!editable && open} onOpenChange={setOpen} dismissible={!saving}
      title={t("installation.editEndpoint")} description={t("installation.settingsDescription")}
    >
      <SubmitForm modalCancel disabled={!editable || saving} onSubmit={async (form, markSaved) => {
        setSaving(true);
        try {
          await mutation("/system/node-installation", { device_endpoint: String(form.get("device_endpoint") || "").trim() }, "PATCH");
          markSaved();
          setOpen(false);
          await settings.reload();
        } finally {
          setSaving(false);
        }
      }}>
        <Field label={t("installation.endpoint")} hint={t("installation.endpointHint")}>
          <Input name="device_endpoint" defaultValue={settings.data?.device_endpoint} placeholder="agents.example.com:8443" maxLength={512} spellCheck={false} autoComplete="off" />
        </Field>
      </SubmitForm>
    </Modal>
  </section>;
}
