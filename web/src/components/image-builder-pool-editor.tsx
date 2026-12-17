/**
 * [INPUT]: 依赖系统管理员权限投影、构建池版本和共享表单控件。
 * [OUTPUT]: 选择镜像构建池并保存并发上限及容器资源。
 * [POS]: 镜像构建器的全局构建池设置入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useState } from "react";
import { Field } from "@/components/common";
import { SubmitForm } from "@/components/forms";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { mutation } from "@/lib/api";
import type { EditableImageBuilderPool, ImageBuilderPoolResources } from "@/lib/types";

const roles = ["source", "runner", "buildkit", "publisher"] as const;
const fields = [
  { name: "cpu", label: "CPU", example: "250m" },
  { name: "memory", label: "imageBuilders.poolMemory", example: "512Mi" },
  { name: "ephemeral_storage", label: "imageBuilders.poolStorage", example: "2Gi" },
] as const;

export function ImageBuilderPoolEditor({ pools, onSaved, onClose }: {
  pools: EditableImageBuilderPool[];
  onSaved: (pool: EditableImageBuilderPool) => void;
  onClose: () => void;
}) {
  const { t } = useUI();
  const [pool, setPool] = useState(pools.length === 1 ? pools[0] : undefined);
  const [saving, setSaving] = useState(false);

  async function save(form: FormData, markSaved: () => void) {
    if (!pool) return;
    const read = (name: string) => String(form.get(name) ?? "").trim();
    const resources = Object.fromEntries(roles.map(role => {
      const budget: ImageBuilderPoolResources = {
        cpu: read(`${role}.cpu`),
        memory: read(`${role}.memory`),
        ephemeral_storage: read(`${role}.ephemeral_storage`),
      };
      return [role, budget];
    }));
    setSaving(true);
    try {
      const saved = await mutation<EditableImageBuilderPool>(`/image-builder-pools/${encodeURIComponent(pool.name)}`, {
        resource_version: pool.resource_version,
        max_active: Number(read("max_active")),
        max_per_project: Number(read("max_per_project")),
        resources,
      }, "PATCH");
      markSaved();
      onSaved(saved);
      onClose();
    } finally {
      setSaving(false);
    }
  }

  return <Modal open onOpenChange={open => { if (!open) onClose(); }} dismissible={!saving}
    size={pool ? "wide" : "default"}
    title={pool ? t("imageBuilders.poolNamed", { name: pool.name }) : t("imageBuilders.editPools")}
    description={t(pool ? "imageBuilders.poolEditDescription" : "imageBuilders.poolSelectDescription")}>
    {pool ? <SubmitForm modalCancel disabled={saving} onSubmit={save}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("imageBuilders.poolMaxActive")}>
          <Input name="max_active" type="number" required min={1} max={1000} defaultValue={pool.max_active} />
        </Field>
        <Field label={t("imageBuilders.poolMaxPerProject")}>
          <Input name="max_per_project" type="number" required min={1} max={1000} defaultValue={pool.max_per_project} />
        </Field>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {roles.map(role => <fieldset className="min-w-0 rounded-2xl border border-border p-4" key={role}>
          <legend className="px-1 text-sm font-medium">{t(`imageBuilders.poolRoles.${role}`)}</legend>
          <div className="grid gap-3">
            {fields.map(({ name, label, example }) => <Field key={name} label={label === "CPU" ? label : t(label)}>
              <Input name={`${role}.${name}`} required maxLength={64} autoComplete="off" spellCheck={false}
                className="font-mono" placeholder={example} defaultValue={pool.resources[role]?.[name]} />
            </Field>)}
          </div>
        </fieldset>)}
      </div>
    </SubmitForm> : pools.length ? <ul className="grid gap-2">
      {pools.map(item => <li key={item.name}>
        <Button variant="secondary" className="w-full justify-start" onClick={() => setPool(item)}>
          {item.name}
        </Button>
      </li>)}
    </ul> : <p className="text-sm text-muted-foreground">{t("imageBuilders.noPools")}</p>}
  </Modal>;
}
