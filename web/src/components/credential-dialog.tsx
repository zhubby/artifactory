/**
 * [INPUT]: 依赖凭据 API、共享弹窗、表单和词条。
 * [OUTPUT]: 通过同一表单新增和编辑 HTTPS 与 SSH 凭据。
 * [POS]: 工作空间与项目共用新增表单。编辑时只回显公开元数据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useId, useRef, useState, type RefObject } from "react";
import { useUI } from "@/components/providers";
import { Field } from "@/components/common";
import { SubmitForm } from "@/components/forms";
import { Modal } from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { mutation } from "@/lib/api";
import { LocalizedError } from "@/lib/errors";
import type { Credential } from "@/lib/types";

export function CredentialDialog({ open, onOpenChange, onSaved, trigger, credential, fallbackTrigger }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
  trigger: RefObject<HTMLButtonElement | null>;
  credential?: Credential;
  fallbackTrigger?: RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useUI();
  const initialInput = useRef<HTMLInputElement>(null);
  const [submitting, setSubmitting] = useState(false);
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={t(credential ? "credentials.edit" : "security.readonlyCredential")}
      description={credential
        ? t("credentials.editHint")
        : t("security.credentialHint")}
      initialFocus={initialInput}
      onCloseAutoFocus={() => {
        if (trigger.current?.isConnected) trigger.current.focus();
        else fallbackTrigger?.current?.focus();
      }}
      dismissible={!submitting}
    >
      {open && <CredentialForm
        key={credential?.id}
        credential={credential}
        initialInput={initialInput}
        submitting={submitting}
        setSubmitting={setSubmitting}
        done={() => {
          onOpenChange(false);
          onSaved();
        }}
      />}
    </Modal>
  );
}

function CredentialForm({ credential, initialInput, submitting, setSubmitting, done }: {
  credential?: Credential;
  initialInput: RefObject<HTMLInputElement | null>;
  submitting: boolean;
  setSubmitting: (submitting: boolean) => void;
  done: () => void;
}) {
  const { t } = useUI();
  const [kind, setKind] = useState(credential?.kind ?? "https");
  const originHintId = useId();
  const needsAuthMaterial = !credential || credential.kind !== kind;
  return (
    <SubmitForm
      modalCancel
      onSubmit={async (form, markSaved) => {
        setSubmitting(true);
        try {
          const name = String(form.get("name") ?? "").trim();
          const sourceOrigin = String(form.get("source_origin") ?? "").trim();
          const username = String(form.get("username") ?? "");
          const secret = String(form.get("secret") ?? "");
          const knownHosts = String(form.get("known_hosts") ?? "");
          if (credential) {
            await mutation(`/credentials/${credential.id}`, {
              name,
              kind,
              source_origin: sourceOrigin || null,
              username: username || undefined,
              secret: secret || undefined,
              known_hosts: knownHosts || undefined,
            }, "PUT");
          } else {
            await mutation("/credentials", {
              name,
              kind,
              username,
              secret,
              known_hosts: knownHosts,
              source_origin: sourceOrigin || undefined,
            });
          }
          markSaved();
          done();
        } catch (error) {
          if (error instanceof Error) {
            if (error.message === "invalid Git credential source origin") {
              throw new LocalizedError("credentials.invalidOrigin");
            }
            if (error.message === "Git credential secret is required when changing the source origin or authentication method") {
              throw new LocalizedError("credentials.replacementSecretRequired");
            }
          }
          throw error;
        } finally {
          setSubmitting(false);
        }
      }}
    >
      <fieldset className="form-stack" disabled={submitting}>
        <Field label={t("credentials.name")}>
          <Input ref={initialInput} name="name" defaultValue={credential?.name} required maxLength={100} autoComplete="off" />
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
        <Field label={t("credentials.sourceOrigin")}>
          <Input
            name="source_origin"
            aria-label={t("credentials.sourceOrigin")}
            aria-describedby={originHintId}
            defaultValue={credential?.source_origin ?? ""}
            placeholder={kind === "ssh" ? "ssh://git.example.com:2222" : "https://git.example.com"}
            autoComplete="off"
            spellCheck={false}
          />
          <span id={originHintId} className="text-xs leading-5 text-muted-foreground">
            {t("credentials.sourceOriginHint")}
          </span>
        </Field>
        {kind === "https" && (
          <Field label={t("credentials.username")}>
            <Input name="username" autoComplete="off" />
          </Field>
        )}
        <Field
          label={kind === "ssh" ? t("credentials.privateKey") : t("credentials.secret")}
          hint={t(needsAuthMaterial ? "credentials.secretHint" : "credentials.keepSecretHint")}
        >
          {kind === "ssh" ? (
            <Textarea name="secret" required={needsAuthMaterial} autoComplete="off" spellCheck={false} />
          ) : (
            <Input name="secret" type="password" required={needsAuthMaterial} autoComplete="new-password" />
          )}
        </Field>
        {kind === "ssh" && (
          <Field label={t("credentials.knownHosts")} hint={t("credentials.knownHostsHint")}>
            <Textarea name="known_hosts" required={needsAuthMaterial} spellCheck={false} />
          </Field>
        )}
      </fieldset>
    </SubmitForm>
  );
}
