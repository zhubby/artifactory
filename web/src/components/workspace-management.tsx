/**
 * [INPUT]: 依赖统一设置导航、项目 API、Webhook、签名与 ACP 配置。
 * [OUTPUT]: 提供资源、凭据和智能体供应商分区及独立的 ACP 约束表单。
 * [POS]: 按分区隔离设置状态，将归档只读状态传给弹窗和 Emissary 设置。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { NotificationWebhooks } from "@/components/notification-webhooks";
import { AcpPolicySettings } from "@/components/acp-policy-settings";
import { useRef, useState } from "react";
import { Plus } from "lucide-react";
import { useUI } from "@/components/providers";
import { useRemote, mutation } from "@/lib/api";
import type {
  TenantContext,
  Project,
  User,
  Pool,
  Credential,
} from "@/lib/types";
import { ImageCredentials } from "@/components/image-credentials";
import { SigningSettings, ProjectSigning } from "@/components/signing-settings";
import { LifecycleSettings } from "@/components/lifecycle";
import { Settings } from "@/components/settings";
import { AISettings } from "@/components/ai-settings";
import { EmissarySettings } from "@/components/emissary-ota";
import { TenantMembers, ProjectMembers } from "@/components/tenant-members";
import { ProjectForm, SubmitForm } from "@/components/forms";
import { CredentialDialog } from "@/components/credential-dialog";
import { PageTitle, Field, ErrorBox, Loading } from "@/components/common";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { canonicalSettingsSection, workspaceNavigation } from "@/lib/workspace-navigation";

function AddGitCredential({ onCreated }: { onCreated: () => void }) {
  const { t } = useUI();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return <>
    <Button ref={trigger} type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Plus aria-hidden="true" />{t("security.addCredential")}
    </Button>
    <CredentialDialog open={open} onOpenChange={setOpen} onCreated={onCreated} trigger={trigger} />
  </>;
}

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
  reload: () => void;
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
  const projectSection = section === "resources" || section === "credentials" ? section : "general";
  const poolsRequired = !!project && admin && section === "resources";
  const credentialsRequired = !!project && admin && user.role === "admin" && section === "credentials";
  const pools = useRemote<Pool[]>(poolsRequired ? "/pools" : null);
  const credentials = useRemote<Credential[]>(credentialsRequired ? "/credentials" : null);
  const projectResourcesReady = (!poolsRequired || !!pools.data) && (!credentialsRequired || !!credentials.data);
  const projectResourcesError = pools.error || credentials.error;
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
  else if (project)
    content = (
      <>
      {projectSection === "credentials" && <ImageCredentials projectId={project.id} editable={admin && !readOnly} />}
      <section className="panel management-section settings-editor">
        <div className="settings-editor-heading">
          <h2>{t(projectSection === "credentials" ? "security.credentials" :
            projectSection === "resources" ? "workspace.section_resources" : "workspace.projectConfiguration")}</h2>
          {credentialsRequired && !readOnly && <AddGitCredential onCreated={() => void credentials.reload({ progress: "background" })} />}
        </div>
        <ErrorBox message={projectResourcesError} />
        {!projectResourcesReady ? (
          projectResourcesError ? (
            <Button variant="secondary" onClick={() => void Promise.all([pools.reload(), credentials.reload()])}>
              {t("common.retry")}
            </Button>
          ) : <Loading variant="form" />
        ) : (
          <ProjectForm
            key={`${project.id}/${section}/${formVersion}`}
            section={projectSection}
            project={project}
            pools={pools.data}
            credentials={credentials.data || []}
            canManageResources={user.role === "admin"}
            disabled={readOnly || (projectSection !== "general" && user.role !== "admin")}
            onCancel={() => setFormVersion(value => value + 1)}
            done={reload}
          />
        )}
      </section>
      {projectSection === "resources" && (
        <AcpPolicySettings key={project.id} projectId={project.id} readOnly={readOnly} />
      )}
      </>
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
