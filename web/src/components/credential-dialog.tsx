/**
 * [INPUT]: 依赖凭据 API、共享弹窗、表单和词条。
 * [OUTPUT]: 提供 Git 凭据新增与现有凭据服务器设置弹窗。
 * [POS]: 工作空间目录与项目设置共用新增表单。保存后刷新凭据目录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useRef, useState, type RefObject } from "react";
import { useUI } from "@/components/providers";
import { Field } from "@/components/common";
import { SubmitForm } from "@/components/forms";
import { Modal } from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { mutation } from "@/lib/api";
import type { Credential } from "@/lib/types";

export function CredentialDialog({ open, onOpenChange, onCreated, trigger, credential }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
  trigger: RefObject<HTMLButtonElement | null>;
  credential?: Credential;
}) {
  const { t } = useUI();
  const initialInput = useRef<HTMLInputElement>(null);
  const [submitting, setSubmitting] = useState(false);
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={t(credential ? "credentials.setSourceOrigin" : "security.readonlyCredential")}
      description={credential?.name ?? t("security.credentialHint")}
      initialFocus={initialInput}
      onCloseAutoFocus={() => trigger.current?.focus()}
      dismissible={!submitting}
    >
      {open && <CredentialForm
        credential={credential}
        initialInput={initialInput}
        submitting={submitting}
        setSubmitting={setSubmitting}
        done={() => {
          onOpenChange(false);
          onCreated();
        }}
      />}
    </Modal>
  );
}

function CredentialForm({ initialInput, credential, submitting, setSubmitting, done }: {
  initialInput: RefObject<HTMLInputElement | null>;
  credential?: Credential;
  submitting: boolean;
  setSubmitting: (submitting: boolean) => void;
  done: () => void;
}) {
  const { t } = useUI();
  const [kind, setKind] = useState(credential?.kind ?? "https");
  return (
    <SubmitForm
      modalCancel
      onSubmit={async (form, markSaved) => {
        setSubmitting(true);
        try {
          const source_origin = String(form.get("source_origin") ?? "").trim();
          if (credential) {
            await mutation(`/credentials/${credential.id}`, { source_origin }, "PATCH");
          } else {
            await mutation("/credentials", {
              name: form.get("name"),
              kind,
              source_origin,
              username: form.get("username") || "",
              secret: form.get("secret"),
              known_hosts: form.get("known_hosts") || "",
            });
          }
          markSaved();
          done();
        } finally {
          setSubmitting(false);
        }
      }}
    >
      <fieldset className="form-stack" disabled={submitting}>
        {!credential && (
          <>
            <Field label={t("credentials.name")}>
              <Input ref={initialInput} name="name" required maxLength={100} autoComplete="off" />
            </Field>
            <Field label={t("credentials.method")}>
              <Select
                name="kind"
                value={kind}
                onChange={(event) => setKind(event.target.value)}
                disabled={submitting}
              >
                <option value="https">{t("credentials.https")}</option>
                <option value="ssh">{t("credentials.ssh")}</option>
              </Select>
            </Field>
          </>
        )}
        <Field label={t("credentials.sourceOrigin")} hint={t("credentials.sourceOriginHint")}>
          <Input
            ref={credential ? initialInput : undefined}
            name="source_origin"
            aria-label={t("credentials.sourceOrigin")}
            placeholder={kind === "ssh" ? "ssh://git.example.com" : "https://git.example.com"}
            required
            maxLength={2048}
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
        {!credential && kind === "https" && (
          <Field label={t("credentials.username")}>
            <Input name="username" autoComplete="off" />
          </Field>
        )}
        {!credential && <Field
          label={kind === "ssh" ? t("credentials.privateKey") : t("credentials.secret")}
          hint={t("credentials.secretHint")}
        >
          {kind === "ssh" ? (
            <Textarea name="secret" required autoComplete="off" spellCheck={false} />
          ) : (
            <Input name="secret" type="password" required autoComplete="new-password" />
          )}
        </Field>}
        {!credential && kind === "ssh" && (
          <Field
            label={t("credentials.knownHosts")}
            hint={t("credentials.knownHostsHint")}
          >
            <Textarea name="known_hosts" required spellCheck={false} />
          </Field>
        )}
      </fieldset>
    </SubmitForm>
  );
}
