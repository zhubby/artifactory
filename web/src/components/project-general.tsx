/**
 * [INPUT]: 依赖项目详情、模型选项、共享项目表单和 Markdown 正文。
 * [OUTPUT]: 展示项目基本信息，并在弹窗编辑配置。
 * [POS]: 项目基本信息分区。保存后重新读取项目详情。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useState } from "react";
import { Pencil } from "lucide-react";
import { ProjectForm } from "@/components/forms";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { MarkdownBody } from "@/components/ui/markdown-body";
import { useRemote } from "@/lib/api";
import type { ModelProfile, Project } from "@/lib/types";

export function ProjectGeneral({ project, editable, workspaceAdmin, reload }: {
  project: Project;
  editable: boolean;
  workspaceAdmin: boolean;
  reload: () => Promise<void>;
}) {
  const { t } = useUI();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const models = useRemote<Pick<ModelProfile, "id" | "name">[]>(project.model_profile_id ? "/model-options" : null, false);
  const model = models.data?.find(profile => profile.id === project.model_profile_id);
  const instructions = project.build_context?.trim();

  return (
    <section className="panel management-section">
      <div className="settings-editor-heading">
        <h2>{t("workspace.projectConfiguration")}</h2>
        {editable && (
          <Button type="button" variant="secondary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
            <Pencil aria-hidden="true" />{t("workspace.editProjectGeneral")}
          </Button>
        )}
      </div>
      <dl className="settings-readout">
        <div><dt>{t("projects.name")}</dt><dd>{project.name}</dd></div>
        <div><dt>Slug</dt><dd className="font-mono">{project.slug}</dd></div>
        <div><dt>{t("projects.repository")}</dt><dd className="font-mono">{project.repository_url}</dd></div>
        <div>
          <dt>{t("ai.modelProfile")}</dt>
          <dd>{project.model_profile_id ? model?.name ?? project.model_profile_id : t("ai.platformDefault")}</dd>
        </div>
        <div>
          <dt>{t("ai.projectContext")}</dt>
          <dd>{instructions ? <MarkdownBody source={instructions} /> : t("common.none")}</dd>
        </div>
      </dl>
      <Modal open={editable && open} onOpenChange={setOpen}
        title={t("workspace.editProjectGeneral")} description={t("workspace.slugStable")}
        size="wizard" dismissible={!saving}
      >
        {editable && open && (
          <ProjectForm section="general" project={project} canManageResources={workspaceAdmin}
            modalCancel disabled={saving} onSubmittingChange={setSaving}
            done={async () => { await reload(); setOpen(false); }}
          />
        )}
      </Modal>
    </section>
  );
}
