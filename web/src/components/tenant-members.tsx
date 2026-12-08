/**
 * [INPUT]: 依赖成员与邀请 API、共享弹窗、表单、Select 和全局通知。
 * [OUTPUT]: 展示成员角色与邀请列表，在弹窗添加成员、调整角色和确认移除。
 * [POS]: 设置页呈现完整成员列表，邀请链接在创建弹窗内复制。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useRef, useState } from "react";
import { Pencil, UserMinus, UserRoundCog } from "lucide-react";
import {
  CopyButton,
  Empty,
  ErrorBox,
  Field,
  Loading,
  SectionTitle,
  SkeletonBlock,
  Status,
} from "@/components/common";

import { SubmitForm } from "@/components/forms";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Modal } from "@/components/ui/dialog";
import { mutation, useRemote } from "@/lib/api";
import { asError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import type {
  Invitation,
  Project,
  ProjectMember,
  TenantMember,
  User,
} from "@/lib/types";

function MemberRowsSkeleton({ invitation = false }: { invitation?: boolean }) {
  return <Loading>
    <ul className="settings-member-list">
      {[0, 1, 2].map(row => <li className="settings-member-row" key={row}>
        <span className="settings-member-name"><SkeletonBlock className="w-3/5" /></span>
        <SkeletonBlock className={invitation ? "size-4 rounded-full" : "h-7 w-16"} />
        <SkeletonBlock className="h-8 w-12" />
      </li>)}
    </ul>
  </Loading>;
}
export function TenantMembers({ user, readOnly = false }: { user: User; readOnly?: boolean }) {
  const { t, date } = useUI();
  const members = useRemote<TenantMember[]>("/tenant/members");
  const invites = useRemote<Invitation[]>("/tenant/invitations");
  const [error, setError] = useState<Error>();
  const [dialog, setDialog] = useState<"add" | "invite">();
  const [editing, setEditing] = useState<TenantMember>();
  const [link, setLink] = useState<string>();
  const linkResult = useRef<HTMLDivElement>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirm, setConfirm] = useState<{
    kind: "remove" | "transfer";
    member: TenantMember;
  }>();
  useEffect(() => {
    if (link) linkResult.current?.focus();
  }, [link]);

  async function act(path: string, body: unknown = {}, method = "POST") {
    if (readOnly) return;
    setError(undefined);
    try {
      await mutation(path, body, method);
      await Promise.all([members.reload(), invites.reload()]);
      notify.success(t("common.operationSucceeded"));
    } catch (error) {
      setError(asError(error));
    }
  }
  return (
    <div className="settings-members">
      <ErrorBox message={error || members.error || invites.error} />
      {(members.error || invites.error) && (
        <Button
          variant="secondary"
          onClick={() => void Promise.all([members.reload(), invites.reload()])}
        >
          {t("common.retry")}
        </Button>
      )}
      <section className="panel settings-member-section">
        <SectionTitle
          title={t("tenants.members")}
          detail={t("tenants.memberDetail")}
          live
        >
          {!readOnly && <Button onClick={() => setDialog("add")}>{t("tenants.add")}</Button>}
        </SectionTitle>
        {!members.data ? (
          !members.error && <MemberRowsSkeleton />
        ) : !members.data.length ? <Empty title={t("security.empty")} detail={t("tenants.memberDetail")} /> : (
          <ul className="settings-member-list">
            {members.data.map((member) => (
              <li
                key={member.id}
                className="settings-member-row"
              >
                <span className="settings-member-name" title={member.username}>
                  {member.username}
                </span>
                <span className="tag">{t(`tenants.${member.role}`)}</span>
                {!readOnly && member.role !== "owner" && (
                  <>
                    <Button
                      variant="ghost"
                      className="settings-member-action"
                      aria-haspopup="dialog"
                      aria-label={t("tenants.editRole")}
                      title={t("tenants.editRole")}
                      onClick={() => setEditing(member)}
                    >
                      <Pencil aria-hidden="true" />
                      <span>{t("tenants.editRole")}</span>
                    </Button>
                    <Button
                      variant="ghost"
                      className="settings-member-action"
                      aria-label={t("tenants.remove")}
                      title={t("tenants.remove")}
                      onClick={() => setConfirm({ kind: "remove", member })}
                    >
                      <UserMinus aria-hidden="true" />
                      <span>{t("tenants.remove")}</span>
                    </Button>
                    {user.tenant_role === "owner" && (
                      <Button
                        variant="secondary"
                        className="settings-member-action"
                        aria-label={t("tenants.transfer")}
                        title={t("tenants.transfer")}
                        onClick={() => setConfirm({ kind: "transfer", member })}
                      >
                        <UserRoundCog aria-hidden="true" />
                        <span>{t("tenants.transfer")}</span>
                      </Button>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="panel settings-member-section">
        <SectionTitle
          title={t("tenants.invitations")}
          detail={t("tenants.inviteDetail")}
          live
        >
          {!readOnly && <Button onClick={() => setDialog("invite")}>{t("tenants.generateInvite")}</Button>}
        </SectionTitle>
        {!invites.data ? (
          !invites.error && <MemberRowsSkeleton invitation />
        ) : !invites.data.length ? <Empty title={t("security.empty")} detail={t("tenants.inviteDetail")} /> : <ul className="settings-member-list settings-invitation-list">
          {invites.data.map((invite) => {
            const status = invite.accepted_at ? "used"
              : invite.revoked_at ? "revoked"
              : Date.parse(invite.expires_at) <= Date.now() ? "expired" : "valid";
            return (
              <li key={invite.id} className="settings-member-row">
                <span className="settings-member-name" title={`${t(`tenants.${invite.role}`)} · ${date(invite.expires_at)}`}>
                  {t(`tenants.${invite.role}`)} · {date(invite.expires_at)}
                </span>
                <Status value={status} label={t(status === "used" ? "tenants.used" : `status.${status}`)} small />
                {status === "valid" && (
                  <Button
                    variant="ghost"
                    onClick={() =>
                      void act(`/tenant/invitations/${invite.id}`, {}, "DELETE")
                    }
                  >
                    {t("tenants.revoke")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>}
      </section>
      {!readOnly && dialog && (
        <Modal
          open
          dismissible={!submitting}
          onOpenChange={(open) => {
            if (open) return;
            setDialog(undefined);
            setLink(undefined);
          }}
          title={t(dialog === "add" ? "tenants.add" : "tenants.generateInvite")}
          description={t(dialog === "add" ? "tenants.memberDetail" : "tenants.inviteDetail")}
        >
          {link ? (
            <div className="notice settings-invitation-link" ref={linkResult} tabIndex={-1}>
              <code className="min-w-0 flex-1 break-all text-xs">{link}</code>
              <CopyButton value={link} />
            </div>
          ) : (
            <SubmitForm
              modalCancel
              label={t(dialog === "add" ? "tenants.add" : "tenants.generateInvite")}
              onSubmit={async (form, markSaved) => {
                const role = form.get("role");
                setSubmitting(true);
                try {
                  if (dialog === "add") {
                    await mutation("/tenant/members", {
                      username: form.get("username"),
                      role,
                    });
                    markSaved();
                    setDialog(undefined);
                    void members.reload();
                  } else {
                    const result = await mutation<{ token: string }>("/tenant/invitations", { role });
                    markSaved();
                    setLink(`${window.location.origin}/join/${result.token}`);
                    void invites.reload();
                  }
                } finally {
                  setSubmitting(false);
                }
              }}
            >
              {dialog === "add" && (
                <Field label={t("login.username")}>
                  <Input name="username" required maxLength={100} />
                </Field>
              )}
              <Field label={t("common.role")}>
                <Select className="input" name="role">
                  <option value="member">{t("tenants.member")}</option>
                  <option value="admin">{t("tenants.admin")}</option>
                </Select>
              </Field>
            </SubmitForm>
          )}
        </Modal>
      )}
      {!readOnly && editing && (
        <Modal open onOpenChange={open => { if (!open) setEditing(undefined); }}
          dismissible={!submitting} title={t("tenants.editRole")} description={editing.username}
        >
          <SubmitForm modalCancel disabled={submitting} onSubmit={async (form, markSaved) => {
            setSubmitting(true);
            try {
              await mutation(`/tenant/members/${editing.id}`, { role: form.get("role") }, "PATCH");
              markSaved();
              setEditing(undefined);
              await members.reload();
            } finally {
              setSubmitting(false);
            }
          }}>
            <Field label={t("common.role")}>
              <Select name="role" defaultValue={editing.role}>
                <option value="member">{t("tenants.member")}</option>
                <option value="admin">{t("tenants.admin")}</option>
              </Select>
            </Field>
          </SubmitForm>
        </Modal>
      )}
      <Modal
        description={t("tenants.memberDetail")}
        open={!readOnly && !!confirm}
        onOpenChange={(open) => {
          if (!open) setConfirm(undefined);
        }}
        title={t(
          confirm?.kind === "transfer" ? "tenants.transfer" : "tenants.remove",
        )}
      >
        <p className="mb-5 break-words text-sm">
          {t(
            confirm?.kind === "transfer"
              ? "tenants.transferConfirm"
              : "tenants.removeConfirm",
            { name: confirm?.member.username || "" },
          )}
        </p>
        <SubmitForm
          children={null}
          modalCancel
          label={t("common.confirm")}
          successMessage={confirm?.kind === "transfer" ? false : undefined}
          onSubmit={async () => {
            if (readOnly || !confirm) return;
            if (confirm.kind === "transfer") {
              await mutation("/tenant/owner", { user_id: confirm.member.id });
              notify.success(t("common.operationSucceeded"), { persist: true });
              window.location.reload();
            } else {
              await mutation(
                `/tenant/members/${confirm.member.id}`,
                {},
                "DELETE",
              );
              setConfirm(undefined);
              await members.reload();
            }
          }}
        />
      </Modal>
    </div>
  );
}

export function ProjectMembers({ project, readOnly = false }: { project: Project; user: User; readOnly?: boolean }) {
  const { t } = useUI();
  const members = useRemote<ProjectMember[]>(`/projects/${project.id}/members`);
  const options = useRemote<TenantMember[]>(
    readOnly ? null : `/projects/${project.id}/member-options`,
  );
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<ProjectMember>();
  const [removing, setRemoving] = useState<ProjectMember>();
  const [submitting, setSubmitting] = useState(false);

  return (
    <section className="panel settings-member-section">
      <SectionTitle
        title={t("tenants.projectMembers")}
        detail={t("tenants.projectMemberDetail")}
        live
      >
        {!readOnly && <Button onClick={() => setAdding(true)}>{t("tenants.add")}</Button>}
      </SectionTitle>
      <ErrorBox message={members.error || options.error} />
      {(members.error || options.error) && (
        <Button
          variant="secondary"
          onClick={() => void Promise.all([members.reload(), options.reload()])}
        >
          {t("common.retry")}
        </Button>
      )}
      {!members.data ? (
        !members.error && <MemberRowsSkeleton />
      ) : !members.data.length ? <Empty title={t("security.empty")} detail={t("tenants.projectMemberDetail")} /> : (
        <ul className="settings-member-list">
          {members.data.map((member) => (
            <li
              className="settings-member-row"
              key={member.user_id}
            >
              <span className="settings-member-name" title={member.username}>
                {member.username}
              </span>
              <span className="tag">{t(`security.${member.role}`)}</span>
              {!readOnly && <>
                <Button variant="ghost" className="settings-member-action" aria-haspopup="dialog"
                  aria-label={t("tenants.editRole")} title={t("tenants.editRole")}
                  onClick={() => setEditing(member)}>
                  <Pencil aria-hidden="true" /><span>{t("tenants.editRole")}</span>
                </Button>
                <Button variant="ghost" className="settings-member-action"
                  aria-haspopup="dialog" aria-label={t("tenants.remove")} title={t("tenants.remove")}
                  onClick={() => setRemoving(member)}
                >
                  <UserMinus aria-hidden="true" /><span>{t("tenants.remove")}</span>
                </Button>
              </>}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && (adding || editing) && (
        <Modal
          open
          dismissible={!submitting}
          onOpenChange={open => { if (!open) { setAdding(false); setEditing(undefined); } }}
          title={t(editing ? "tenants.editRole" : "tenants.add")}
          description={editing?.username ?? t("tenants.projectMemberDetail")}
        >
          {!editing && <ErrorBox message={options.error} />}
          {!editing && options.error && (
            <Button variant="secondary" onClick={() => void options.reload()}>
              {t("common.retry")}
            </Button>
          )}
          <SubmitForm
            modalCancel
            disabled={submitting}
            label={editing ? undefined : t("tenants.add")}
            onSubmit={async (form, markSaved) => {
              setSubmitting(true);
              try {
                await mutation(
                  `/projects/${project.id}/members/${editing?.user_id ?? form.get("user")}`,
                  { role: form.get("role") },
                  "PUT",
                );
                markSaved();
                setAdding(false);
                setEditing(undefined);
                await members.reload();
              } finally {
                setSubmitting(false);
              }
            }}
          >
            {!editing && <Field label={t("tenants.members")}>
              <Select className="input" name="user" required>
                <option value="">{t("common.select")}</option>
                {options.data?.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.username}
                  </option>
                ))}
              </Select>
            </Field>}
            <Field label={t("common.role")}>
              <Select className="input" name="role" defaultValue={editing?.role ?? "viewer"}>
                <option value="viewer">{t("security.viewer")}</option>
                <option value="operator">{t("security.operator")}</option>
                <option value="admin">{t("security.admin")}</option>
              </Select>
            </Field>
          </SubmitForm>
        </Modal>
      )}
      {!readOnly && removing && (
        <Modal open onOpenChange={open => { if (!open) setRemoving(undefined); }}
          dismissible={!submitting} title={t("tenants.remove")}
          description={t("tenants.removeConfirm", { name: removing.username })}
        >
          <SubmitForm modalCancel disabled={submitting} label={t("common.confirm")}
            onSubmit={async () => {
              setSubmitting(true);
              try {
                await mutation(`/projects/${project.id}/members/${removing.user_id}`, {}, "DELETE");
                setRemoving(undefined);
                await members.reload();
              } finally {
                setSubmitting(false);
              }
            }}
          >{null}</SubmitForm>
        </Modal>
      )}
    </section>
  );
}
