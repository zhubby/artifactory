/**
 * [INPUT]: 依赖统一设置导航、项目 API、Webhook、签名与 ACP 配置。
 * [OUTPUT]: 提供项目资源摘要、凭据标签和智能体供应商设置。
 * [POS]: 按分区隔离设置状态，将归档只读状态传给弹窗和 Emissary 设置。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { NotificationWebhooks } from "@/components/notification-webhooks";
import { AcpPolicySettings } from "@/components/acp-policy-settings";
import { Fragment, useState } from "react";
import { useUI } from "@/components/providers";
import { mutation } from "@/lib/api";
import type {
  TenantContext,
  Project,
  User,
} from "@/lib/types";
import { SigningSettings, ProjectSigning } from "@/components/signing-settings";
import { LifecycleSettings } from "@/components/lifecycle";
import { Settings } from "@/components/settings";
import { AISettings } from "@/components/ai-settings";
import { EmissarySettings } from "@/components/emissary-ota";
import { TenantMembers, ProjectMembers } from "@/components/tenant-members";
import { ProjectForm, SubmitForm } from "@/components/forms";
import { ProjectResources } from "@/components/project-resources";
import { ProjectCredentials } from "@/components/project-credentials";
import { PageTitle, Field } from "@/components/common";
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
  context: TenantContext;
  project?: Project;
  projects: Project[];
  user: User;
  section?: string;
  reload: () => Promise<void>;
}) {
  const { t } = useUI();
  const [formVersion, setFormVersion] = useState(0);
  const admin = project
    ? project.effective_role === "admin"
    : user.role === "admin";
  const navigationContext = { project, tenantAdmin: user.role === "admin" };
  const section = canonicalSettingsSection(requestedSection, navigationContext);
  const selected = workspaceNavigation(navigationContext)
    .flatMap(group => group.items).find(item => item.setting && item.id === section);
  const readOnly =
    context.tenant.status !== "active" ||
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
  else if (!admin && !(!project && section === "tokens"))
    content = <p className="notice">{t("workspace.adminRequired")}</p>;
  else if (section === "integrations")
    content = <fieldset disabled={readOnly}><NotificationWebhooks projectId={project?.id} readOnly={readOnly} /></fieldset>;
  else if (section === "lifecycle")
    content = (
      <LifecycleSettings
        path={project ? `/projects/${project.id}` : "/tenant"}
        slug={project?.slug || context.tenant.slug}
        status={project?.status || context.tenant.status}
        allowed={project ? admin : context.tenant.role === "owner"}
        tenant={context.tenant.id}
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
          <TenantMembers user={user} readOnly={readOnly} />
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
    content = <ProjectCredentials key={project.id} project={project} tenantAdmin={user.role === "admin"} readOnly={readOnly} reload={reload} />;
  else if (project)
    content = (
      <section className="panel management-section settings-editor">
        <div className="settings-editor-heading">
          <h2>{t("workspace.projectConfiguration")}</h2>
        </div>
        <ProjectForm
          key={`${project.id}/${section}/${formVersion}`}
          section="general"
          project={project}
          canManageResources={user.role === "admin"}
          disabled={readOnly}
          onCancel={() => setFormVersion(value => value + 1)}
          done={reload}
        />
      </section>
    );
  else if (section === "general")
    content = (
      <section className="panel management-section settings-editor">
        <h2>{t("workspace.tenantIdentity")}</h2>
        <p className="management-description">{t("workspace.slugStable")}</p>
        <SubmitForm
          key={`${context.tenant.id}/${formVersion}`}
          disabled={readOnly}
          onCancel={() => setFormVersion(value => value + 1)}
          onSubmit={async (form) => {
            await mutation("/tenant", { name: form.get("name") }, "PATCH");
            reload();
          }}
        >
          <Field label={t("tenants.name")}>
            <Input
              name="name"
              defaultValue={context.tenant.name}
              maxLength={100}
              required
            />
          </Field>
          <Field label="Slug">
            <Input value={context.tenant.slug} readOnly />
          </Field>
        </SubmitForm>
      </section>
    );
  else if (section === "emissary")
    content = <EmissarySettings user={user} readOnly={readOnly} />;
  else if (section === "ai")
    content = <>
      <fieldset disabled={readOnly}><AISettings /></fieldset>
      <AcpPolicySettings key={context.tenant.id} readOnly={readOnly} />
    </>;
  else
    content = (
      <fieldset disabled={readOnly}>
        <Settings
          key={section}
          user={user}
          projects={projects}
          section={section}
          readOnly={readOnly}
        />
      </fieldset>
    );
  return (
    <>
      <PageTitle
        eyebrow={t(project ? "workspace.project" : "workspace.tenant")}
        title={t(selected?.label || (project ? "workspace.manageProject" : "workspace.manageTenant"))}
        description={project?.name || context.tenant.name}
      />
      <div className="management-content settings-workspace" data-settings-section={section} data-settings-scope={project ? "project" : "workspace"}>{content}</div>
    </>
  );
}
