/**
 * [INPUT]: 依赖统一设置导航、项目触发、Webhook、签名与 ACP 配置。
 * [OUTPUT]: 按工作空间或项目权限呈现设置。
 * [POS]: 按分区隔离设置状态，将归档只读状态传给弹窗和 Emissary 设置。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { NotificationWebhooks } from "@/components/notification-webhooks";
import { AcpPolicySettings } from "@/components/acp-policy-settings";
import { BuildTriggers } from "@/components/build-triggers";
import { Fragment, useState } from "react";
import { Pencil } from "lucide-react";
import { useUI } from "@/components/providers";
import { mutation } from "@/lib/api";
import type {
  WorkspaceContext,
  Project,
  User,
} from "@/lib/types";
import { SigningSettings, ProjectSigning } from "@/components/signing-settings";
import { LifecycleSettings } from "@/components/lifecycle";
import { Settings } from "@/components/settings";
import { AuditWorkspace } from "@/components/audit-workspace";
import { AISettings } from "@/components/ai-settings";
import { EmissarySettings } from "@/components/emissary-ota";
import { WorkspaceMembers, ProjectMembers } from "@/components/workspace-members";
import { SubmitForm } from "@/components/forms";
import { ProjectResources } from "@/components/project-resources";
import { ProjectCredentials } from "@/components/project-credentials";
import { WorkspaceImageCredentials } from "@/components/image-credentials";
import { StorageCredentials } from "@/components/storage-credentials";
import { ProjectGeneral } from "@/components/project-general";
import { PageTitle, Field } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { canonicalSettingsSection, workspaceNavigation } from "@/lib/workspace-navigation";

export function WorkspaceManagement({
  context,
  project,
  projects,
  user,
  section: requestedSection,
  reload,
}: {
  context: WorkspaceContext;
  project?: Project;
  projects: Project[];
  user: User;
  section?: string;
  reload: () => Promise<void>;
}) {
  const { t } = useUI();
  const admin = project
    ? project.effective_role === "admin"
    : user.role === "admin";
  const navigationContext = { project, workspaceAdmin: user.role === "admin" };
  const section = canonicalSettingsSection(requestedSection, navigationContext);
  const selected = workspaceNavigation(navigationContext)
    .flatMap(group => group.items).find(item => item.setting && item.id === section);
  const readOnly =
    context.workspace.status !== "active" ||
    (!!project && project.status !== "active");
  let content;
  if (section === "signing")
    content = project ? (
      <ProjectSigning
        project={project}
        editable={admin && user.role === "admin"}
        readOnly={readOnly}
        reload={reload}
      />
    ) : admin ? (
      <fieldset disabled={readOnly}>
        <SigningSettings readOnly={readOnly} />
      </fieldset>
    ) : (
      <p className="notice">{t("workspace.adminRequired")}</p>
    );
  else if (!admin)
    content = <p className="notice">{t("workspace.adminRequired")}</p>;
  else if (section === "integrations")
    content = <fieldset disabled={readOnly}><NotificationWebhooks projectId={project?.id} readOnly={readOnly} /></fieldset>;
  else if (project && section === "triggers")
    content = <BuildTriggers key={project.id} project={project} readOnly={readOnly} />;
  else if (section === "lifecycle")
    content = (
      <LifecycleSettings
        path={project ? `/projects/${project.id}` : "/workspace"}
        slug={project?.slug || context.workspace.slug}
        status={project?.status || context.workspace.status}
        allowed={project ? admin : context.workspace.role === "owner"}
        workspace={context.workspace.id}
        project={project?.id}
        onChange={reload}
      />
    );
  else if (section === "members")
    content = (
      <fieldset disabled={readOnly}>
        {project ? (
          <ProjectMembers project={project} user={user} readOnly={readOnly} />
        ) : (
          <WorkspaceMembers user={user} readOnly={readOnly} />
        )}
      </fieldset>
    );
  else if (project && section === "resources")
    content = (
      <Fragment key={project.id}>
        <ProjectResources project={project} editable={user.role === "admin" && !readOnly} reload={reload} />
        <AcpPolicySettings projectId={project.id} readOnly={readOnly} />
      </Fragment>
    );
  else if (project && section === "credentials")
    content = <ProjectCredentials key={project.id} project={project} workspaceAdmin={user.role === "admin"} readOnly={readOnly} reload={reload} />;
  else if (!project && section === "image-credentials")
    content = <WorkspaceImageCredentials projects={projects} readOnly={readOnly} />;
  else if (!project && section === "storage-credentials")
    content = <StorageCredentials readOnly={readOnly} />;
  else if (project)
    content = <ProjectGeneral key={project.id} project={project} editable={!readOnly}
      workspaceAdmin={user.role === "admin"} reload={reload} />;
  else if (section === "general")
    content = <WorkspaceGeneral key={context.workspace.id} workspace={context.workspace} readOnly={readOnly} reload={reload} />;
  else if (section === "emissary")
    content = <EmissarySettings user={user} readOnly={readOnly} />;
  else if (section === "ai")
    content = <AISettings readOnly={readOnly} />;
  else if (section === "audit")
    content = <AuditWorkspace key={context.workspace.id} />;
  else
    content = (
      <fieldset disabled={readOnly}>
        <Settings readOnly={readOnly} />
      </fieldset>
    );
  return (
    <>
      <PageTitle
        eyebrow={t(project ? "workspace.project" : "workspace.workspace")}
        title={t(selected?.label || (project ? "workspace.manageProject" : "workspace.manageWorkspace"))}
        description={project?.name || context.workspace.name}
      />
      <div className="management-content settings-workspace" data-settings-section={section} data-settings-scope={project ? "project" : "workspace"}>{content}</div>
    </>
  );
}

function WorkspaceGeneral({ workspace, readOnly, reload }: {
  workspace: WorkspaceContext["workspace"];
  readOnly: boolean;
  reload: () => Promise<void>;
}) {
  const { t } = useUI();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  return (
    <section className="panel management-section">
      <div className="settings-editor-heading">
        <h2>{t("workspace.workspaceIdentity")}</h2>
        {!readOnly && (
          <Button variant="secondary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
            <Pencil aria-hidden="true" />{t("workspace.editWorkspaceGeneral")}
          </Button>
        )}
      </div>
      <dl className="settings-readout">
        <div><dt>{t("workspaces.name")}</dt><dd>{workspace.name}</dd></div>
        <div><dt>Slug</dt><dd className="font-mono">{workspace.slug}</dd></div>
      </dl>
      <Modal open={!readOnly && open} onOpenChange={setOpen} dismissible={!saving}
        title={t("workspace.editWorkspaceGeneral")} description={t("workspace.slugStable")}
      >
        <SubmitForm modalCancel disabled={readOnly || saving} onSubmit={async (form, markSaved) => {
          setSaving(true);
          try {
            await mutation("/workspace", { name: form.get("name") }, "PATCH");
            markSaved();
            setOpen(false);
            await reload();
          } finally {
            setSaving(false);
          }
        }}>
          <Field label={t("workspaces.name")}>
            <Input name="name" defaultValue={workspace.name} maxLength={100} required />
          </Field>
        </SubmitForm>
      </Modal>
    </section>
  );
}
