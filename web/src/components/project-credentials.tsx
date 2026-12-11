/**
 * [INPUT]: 依赖项目凭据引用、按权限读取的工作空间凭据目录和镜像凭据组件。
 * [OUTPUT]: 提供 Git 和镜像标签，展示 Git 凭据地址并提供授权与新增弹窗。
 * [POS]: 项目凭据设置只挂载当前标签的内容。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useRef, useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { Empty, ErrorBox, Loading, SectionTitle } from "@/components/common";
import { CredentialDialog } from "@/components/credential-dialog";
import { GitCredentialOption, ProjectForm, projectCredentialIds } from "@/components/forms";
import { ImageCredentials } from "@/components/image-credentials";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { Tabs } from "@/components/ui/tabs";
import { useRemote } from "@/lib/api";
import type { Credential, Project } from "@/lib/types";

export function ProjectCredentials({ project, workspaceAdmin, readOnly, reload }: {
  project: Project;
  workspaceAdmin: boolean;
  readOnly: boolean;
  reload: () => Promise<void>;
}) {
  const { t } = useUI();
  const [tab, setTab] = useState("git");
  return (
    <div className="settings-project-credentials">
      <Tabs value={tab} onChange={setTab} label={t("workspace.settingsProjectCredentials")}
        items={[
          { value: "git", label: t("projects.gitCredentials") },
          { value: "image", label: t("images.credentialsTab") },
        ]}
      >
        {active => active === "git" ? (
          <GitCredentials project={project} workspaceAdmin={workspaceAdmin} readOnly={readOnly} reload={reload} />
        ) : <ImageCredentials projectId={project.id} editable={!readOnly} />}
      </Tabs>
    </div>
  );
}

function GitCredentials({ project, workspaceAdmin, readOnly, reload }: {
  project: Project;
  workspaceAdmin: boolean;
  readOnly: boolean;
  reload: () => Promise<void>;
}) {
  const { t } = useUI();
  const [dialog, setDialog] = useState<"edit" | "add">();
  const [saving, setSaving] = useState(false);
  const addTrigger = useRef<HTMLButtonElement>(null);
  const editable = workspaceAdmin && !readOnly;
  const ids = Array.from(projectCredentialIds(project));
  const directory = useRemote<Credential[]>(workspaceAdmin && (ids.length > 0 || dialog === "edit") ? "/credentials" : null, false);
  const waitingForNames = workspaceAdmin && ids.length > 0 && !directory.data && !directory.error;
  const credentials = new Map(directory.data?.map(credential => [credential.id, credential]));

  return (
    <section className="panel settings-git-credentials">
      <SectionTitle title={t("projects.gitCredentials")} detail={t("common.recordCount", { count: ids.length })} live>
        {editable && (
          <div className="settings-credential-actions">
            <Button ref={addTrigger} type="button" variant="secondary" aria-haspopup="dialog" onClick={() => setDialog("add")}>
              <Plus aria-hidden="true" />{t("security.addCredential")}
            </Button>
            <Button type="button" aria-haspopup="dialog" onClick={() => setDialog("edit")}>
              <Pencil aria-hidden="true" />{t("projects.editGitCredentials")}
            </Button>
          </div>
        )}
      </SectionTitle>
      {dialog !== "edit" && <ErrorBox message={directory.error} />}
      {waitingForNames ? <Loading variant="list" /> : ids.length > 0 ? (
        <ul className="settings-member-list" aria-label={t("projects.gitCredentials")}>
          {ids.map(id => {
            const credential = credentials.get(id);
            return <li key={id} className="settings-member-row settings-git-credential">
              <GitCredentialOption name={credential?.name ?? id} kind={credential?.kind} origin={credential?.source_origin} />
            </li>;
          })}
        </ul>
      ) : <Empty title={t("projects.noGrantedGitCredentials")} detail={t("projects.noGrantedGitCredentialsHint")} />}
      {directory.error && dialog !== "edit" && (
        <div className="settings-retry">
          <Button type="button" variant="secondary" onClick={() => void directory.reload()}>{t("common.retry")}</Button>
        </div>
      )}
      {!workspaceAdmin && !readOnly && <p className="settings-git-credential-note">{t("projects.gitCredentialsAdminOnly")}</p>}
      <CredentialDialog
        open={editable && dialog === "add"}
        onOpenChange={open => setDialog(open ? "add" : undefined)}
        onSaved={() => void directory.reload({ progress: "background" })}
        trigger={addTrigger}
      />
      <Modal open={editable && dialog === "edit"} onOpenChange={open => setDialog(open ? "edit" : undefined)}
        title={t("projects.editGitCredentials")} description={t("projects.gitCredentialsHint")}
        size="wizard" dismissible={!saving}
      >
        {dialog === "edit" && (
          directory.data ? (
            <ProjectForm
              section="credentials" project={project} credentials={directory.data} modalCancel
              disabled={saving} onSubmittingChange={setSaving}
              done={async () => { await reload(); setDialog(undefined); }}
            />
          ) : directory.error ? (
            <>
              <ErrorBox message={directory.error} />
              <Button type="button" variant="secondary" onClick={() => void directory.reload()}>{t("common.retry")}</Button>
            </>
          ) : <Loading variant="form" />
        )}
      </Modal>
    </section>
  );
}
