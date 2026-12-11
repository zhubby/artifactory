/**
 * [INPUT]: 依赖版本契约、严格 SemVer、共享弹窗和统一通知。
 * [OUTPUT]: 提供版本创建弹窗和各发布状态的说明编辑表单。
 * [POS]: 版本创建后只读；源码、构建要求与目标由构建引导填写。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useRef, useState, type RefObject } from "react";
import { ErrorBox, Field } from "@/components/common";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Modal, ModalClose } from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { mutation } from "@/lib/api";
import { asError, LocalizedError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import { isReleaseVersion } from "@/lib/releases";
import { releasePath } from "@/lib/routes";
import { useRouter } from "@/lib/workspace";
import type { Project, Release } from "@/lib/types";

export function ReleaseCreateDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const { t } = useUI();
  const router = useRouter();
  const versionInput = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  return (
    <Modal open onOpenChange={open => { if (!open) onClose(); }}
      title={t("releaseFlow.create")} description={t("releaseFlow.createDescription")}
      initialFocus={versionInput} dismissible={!pending}>
      <ReleaseForm project={project} versionInput={versionInput} onPendingChange={setPending} done={release => {
        onClose();
        router.push(releasePath(project.slug, release.id));
      }} />
    </Modal>
  );
}

export function ReleaseForm({ project, release, done, versionInput, onPendingChange }: {
  project: Project;
  release?: Release;
  done: (release: Release) => void;
  versionInput?: RefObject<HTMLInputElement | null>;
  onPendingChange?: (pending: boolean) => void;
}) {
  const { t } = useUI();
  const [version, setVersion] = useState(release?.version || "");
  const [notes, setNotes] = useState(release?.notes || "");
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Error>();
  return <form className="space-y-5" data-dirty={dirty ? "true" : undefined} onChange={() => setDirty(true)} onSubmit={async event => {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    setError(undefined);
    if (!isReleaseVersion(version)) return setError(new LocalizedError("releaseFlow.invalidVersion"));
    setPending(true);
    onPendingChange?.(true);
    try {
      const saved = await mutation<Release>(release ? `/releases/${release.id}` : `/projects/${project.id}/releases`, release ? {notes} : {version, notes}, release ? "PATCH" : "POST");
      if (!form.isConnected) return;
      notify.success(t("common.operationSucceeded"));
      form.removeAttribute("data-dirty"); setDirty(false); done(saved);
    } catch (error) { setError(asError(error)); } finally {
      setPending(false);
      onPendingChange?.(false);
    }
  }}>
    <ErrorBox message={error} />
    <Field label={t("releaseFlow.version")}><Input ref={versionInput} aria-label={t("releaseFlow.version")} name="version" value={version} readOnly={!!release} required maxLength={100} placeholder="1.2.0-rc.1" onChange={event => setVersion(event.target.value)} /><p className="mt-2 text-xs text-muted-foreground">{t("releaseFlow.versionHint")}</p></Field>
    <Field label={t("releaseFlow.notes")}><Textarea aria-label={t("releaseFlow.notes")} name="notes" value={notes} onChange={event => setNotes(event.target.value)} placeholder={t("releaseFlow.notesPlaceholder")} /><p className="mt-2 text-xs text-muted-foreground">{t("releaseFlow.notesHint")}</p></Field>
    <div className="form-footer">
      <ModalClose asChild>
        <Button type="button" variant="outline" disabled={pending}>{t("common.cancel")}</Button>
      </ModalClose>
      <Button type="submit" disabled={pending}>{pending ? t("common.processing") : t(release ? "releaseFlow.saveNotes" : "releaseFlow.create")}</Button>
    </div>
  </form>;
}
