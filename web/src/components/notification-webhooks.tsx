/**
 * [INPUT]: 依赖工作空间或项目 Webhook API、统一表单与弹窗。
 * [OUTPUT]: 展示端点和投递状态，在弹窗新增、编辑与删除端点。
 * [POS]: 设置的外部通知入口。创建弹窗集中显示表单操作和一次性签名密钥。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { Pencil, Plus } from "lucide-react";
import { useEffect, useRef, useState, type Ref } from "react";
import { useUI } from "@/components/providers";
import { CopyButton, ErrorBox, Field, Loading, Status } from "@/components/common";
import { SubmitForm } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Modal, ModalClose } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { mutation, useRemote } from "@/lib/api";
import { asError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import { useNotificationCopy } from "@/lib/notification-copy";
import type {
  WebhookEndpoint,
  WebhookDelivery,
} from "@/lib/notification-types";

const webhookEvents = [
  ["build.status.changed", "webhookBuildStatus"],
  ["build.phase.changed", "webhookBuildPhase"],
  ["release.publication.changed", "webhookReleasePublication"],
  ["permission.member.changed", "webhookMemberPermission"],
  ["permission.resources.changed", "webhookResourcePermission"],
  ["device.status.changed", "webhookDeviceStatus"],
  ["device.update.changed", "webhookDeviceUpdate"],
  ["credential.status.changed", "webhookCredentialStatus"],
  ["account.security.changed", "webhookAccountSecurity"],
  ["workspace.lifecycle.changed", "webhookWorkspaceLifecycle"],
] as const;

const defaultWebhookEvents = ["build.status.changed", "release.publication.changed"];

export function NotificationWebhooks({
  projectId,
  readOnly = false,
}: {
  projectId?: string;
  readOnly?: boolean;
}) {
  const c = useNotificationCopy();
  const path = projectId
    ? `/projects/${projectId}/notification-webhooks`
    : "/workspace/notification-webhooks";
  const endpoints = useRemote<WebhookEndpoint[]>(path, false);
  const [secret, setSecret] = useState("");
  useEffect(() => {
    setSecret("");
  }, [path]);
  return (
    <section className="panel notification-webhooks">
      <header className="section-title flex-wrap py-4">
        <div className="min-w-0">
          <h2>{c("webhooks")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{c("webhookHint")}</p>
        </div>
        <CreateWebhook
          key={path}
          path={path}
          readOnly={readOnly}
          reload={() => endpoints.reload({ progress: "background" })}
        />
      </header>
      <ErrorBox message={endpoints.error} />
      {secret && (
        <aside className="notification-secret">
          <p>{c("secret")}</p>
          <code>{secret}</code>
          <Button variant="secondary" onClick={() => setSecret("")}>
            {c("close")}
          </Button>
        </aside>
      )}
      {!endpoints.data && !endpoints.error ? (
        <Loading variant="list" />
      ) : endpoints.data?.length === 0 ? (
        <p className="notification-webhook-empty">{c("noEndpoints")}</p>
      ) : (
        endpoints.data?.map((endpoint) => (
          <WebhookRow
            key={endpoint.id}
            endpoint={endpoint}
            path={path}
            readOnly={readOnly}
            reveal={setSecret}
            reload={() => endpoints.reload({ progress: "background" })}
          />
        ))
      )}
    </section>
  );
}

function CreateWebhook({
  path,
  readOnly,
  reload,
}: {
  path: string;
  readOnly: boolean;
  reload: () => Promise<void>;
}) {
  const c = useNotificationCopy();
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [secret, setSecret] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (secret) closeButton.current?.focus();
  }, [secret]);

  function close() {
    setOpen(false);
    setSecret("");
  }

  return (
    <>
      <Button disabled={readOnly} onClick={() => setOpen(true)}>
        <Plus aria-hidden="true" />
        {c("create")}
      </Button>
      <Modal
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        title={c("create")}
        description={c(secret ? "secret" : "webhookHint")}
        initialFocus={nameInput}
        dismissible={!submitting}
      >
        {secret ? (
          <>
            <div className="notification-secret flex items-center gap-2">
              <code className="min-w-0 flex-1">{secret}</code>
              <CopyButton value={secret} />
            </div>
            <div className="form-footer">
              <Button ref={closeButton} variant="secondary" onClick={close}>
                {c("close")}
              </Button>
            </div>
          </>
        ) : (
          <fieldset className="webhook-create" disabled={readOnly}>
            <SubmitForm
              label={c("create")}
              modalCancel
              onSubmit={async (form, markSaved) => {
                setSubmitting(true);
                try {
                  const result = await mutation<{ secret: string }>(path, {
                    name: form.get("name"),
                    url: form.get("url"),
                    enabled: form.get("enabled") === "on",
                    event_types: form.getAll("event_types").map(String),
                  });
                  markSaved();
                  setSecret(result.secret);
                  void reload();
                } finally {
                  setSubmitting(false);
                }
              }}
            >
              <WebhookFields nameInput={nameInput} />
            </SubmitForm>
          </fieldset>
        )}
      </Modal>
    </>
  );
}

function WebhookFields({
  endpoint,
  nameInput,
}: {
  endpoint?: WebhookEndpoint;
  nameInput?: Ref<HTMLInputElement>;
}) {
  const c = useNotificationCopy();
  const selectedEvents = new Set(endpoint?.event_types ?? defaultWebhookEvents);
  const eventOptions = new Map<string, string>(
    webhookEvents.map(([value, label]) => [value, c(label)]),
  );
  for (const value of selectedEvents) {
    if (!eventOptions.has(value)) eventOptions.set(value, value);
  }
  return (
    <>
      <Field label={c("name")}>
        <Input
          ref={nameInput}
          required
          name="name"
          maxLength={100}
          defaultValue={endpoint?.name || ""}
        />
      </Field>
      <Field label={c("url")}>
        <Input
          required={!endpoint}
          type="url"
          name="url"
          placeholder={endpoint?.url_display || "https://"}
        />
      </Field>
      <fieldset className="settings-choice-group webhook-event-types">
        <legend>{c("eventTypes")}</legend>
        <div className="settings-scope-choices webhook-event-options">
          {Array.from(eventOptions, ([value, label]) => (
            <label key={value}>
              <input
                type="checkbox"
                name="event_types"
                value={value}
                defaultChecked={selectedEvents.has(value)}
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="notification-check">
        <input
          name="enabled"
          type="checkbox"
          defaultChecked={endpoint?.enabled || false}
        />
        {c("enabled")}
      </label>
    </>
  );
}
const deliveryLabels = {
  queued: "deliveryQueued",
  sending: "deliverySending",
  succeeded: "deliverySucceeded",
  failed: "deliveryFailed",
  paused: "deliveryPaused",
  canceled: "deliveryCanceled",
} as const;

function DeliveryStatus({ value }: { value: string }) {
  const c = useNotificationCopy();
  const normalized = value === "dead" || value === "exhausted" ? "failed" : value;
  if (!Object.hasOwn(deliveryLabels, normalized))
    return <Status value="unknown" label={c("deliveryUnknown")} small />;
  return <Status value={normalized} label={c(deliveryLabels[normalized as keyof typeof deliveryLabels])} small />;
}

function WebhookRow({
  endpoint,
  path,
  readOnly,
  reveal,
  reload,
}: {
  endpoint: WebhookEndpoint;
  path: string;
  readOnly: boolean;
  reveal: (value: string) => void;
  reload: () => Promise<void>;
}) {
  const c = useNotificationCopy();
  const { t, date } = useUI();
  const base = `${path}/${endpoint.id}`;
  const [history, setHistory] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const deliveries = useRemote<WebhookDelivery[]>(
    history ? `${base}/deliveries` : null,
    false,
  );
  const [error, setError] = useState<Error>();
  const [busy, setBusy] = useState(false);
  async function action(suffix: string, method = "POST") {
    setBusy(true);
    setError(undefined);
    try {
      const result = await mutation<{ secret?: string }>(
        `${base}${suffix}`,
        {},
        method,
      );
      if (result?.secret) reveal(result.secret);
      if (method === "DELETE") setConfirmDelete(false);
      await reload();
      if (history) await deliveries.reload({ progress: "background" });
      notify.success(t("common.operationSucceeded"));
    } catch (e) {
      setError(asError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="notification-webhook-row">
      <header>
        <div>
          <h3 title={endpoint.name}>{endpoint.name}</h3>
          <p title={endpoint.url_display}>{endpoint.url_display}</p>
          <small className="flex items-center gap-2">
            <Status value={endpoint.enabled ? "enabled" : "disabled"} label={c(endpoint.enabled ? "deliveryEnabled" : "disabled")} small />
            {endpoint.last_status && <DeliveryStatus value={endpoint.last_status} />}
            <span>v{endpoint.generation}</span>
          </small>
        </div>
        {!readOnly && <Button
          variant="ghost"
          aria-haspopup="dialog"
          disabled={busy}
          onClick={() => setConfirmDelete(true)}
        >
          {c("delete")}
        </Button>}
      </header>
      <Modal
        open={!readOnly && confirmDelete}
        onOpenChange={setConfirmDelete}
        dismissible={!busy}
        title={c("deleteConfirm")}
        description={endpoint.name}
      >
        <ErrorBox message={error} />
        <div className="form-footer">
          <ModalClose asChild>
            <Button type="button" variant="secondary" disabled={busy}>{t("common.cancel")}</Button>
          </ModalClose>
          <Button type="button" variant="destructive" disabled={busy} onClick={() => void action("", "DELETE")}>
            {c("delete")}
          </Button>
        </div>
      </Modal>
      <ErrorBox message={confirmDelete ? deliveries.error : error || deliveries.error} />
      <Modal open={!readOnly && editing} onOpenChange={setEditing} dismissible={!saving}
        title={c("editEndpoint")} description={endpoint.name}
      >
        <SubmitForm
          modalCancel
          disabled={readOnly || saving}
          onSubmit={async (form, markSaved) => {
            const url = String(form.get("url") || "").trim();
            setSaving(true);
            try {
              await mutation(base, {
                name: form.get("name"),
                ...(url ? { url } : {}),
                enabled: form.has("enabled"),
                event_types: form.getAll("event_types").map(String),
              }, "PATCH");
              markSaved();
              setEditing(false);
              await reload();
            } finally {
              setSaving(false);
            }
          }}
        >
          <WebhookFields endpoint={endpoint} />
        </SubmitForm>
      </Modal>
      <div className="notification-webhook-actions">
        {!readOnly && <>
          <Button variant="secondary" aria-haspopup="dialog" disabled={busy} onClick={() => setEditing(true)}>
            <Pencil aria-hidden="true" />{c("editEndpoint")}
          </Button>
          <Button
            variant="secondary"
            disabled={busy || !endpoint.enabled}
            onClick={() => void action("/test")}
          >
            {c("test")}
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => void action("/rotate")}
          >
            {c("rotate")}
          </Button>
        </>}
        <Button
          variant="ghost"
          onClick={() => setHistory((v) => !v)}
          aria-expanded={history}
        >
          {c("deliveries")}
        </Button>
      </div>
      {history &&
        (!deliveries.data && !deliveries.error ? (
          <Loading variant="list" />
        ) : (
          <ul className="notification-deliveries">
            {deliveries.data?.map((delivery) => (
              <li key={delivery.id}>
                <div>
                  <strong title={delivery.event_type}>{delivery.event_type}</strong>
                  <p className="flex items-center gap-2 whitespace-nowrap">
                    <DeliveryStatus value={delivery.status} />
                    <span className="min-w-0 truncate" title={date(delivery.created_at)}>{delivery.attempts} · {date(delivery.created_at)}</span>
                  </p>
                  {delivery.last_error && <p className="notification-delivery-error" title={delivery.last_error}>{delivery.last_error}</p>}
                  {delivery.next_attempt_at && (
                    <small>{date(delivery.next_attempt_at)}</small>
                  )}
                </div>
                {!readOnly && ["failed", "dead", "exhausted"].includes(delivery.status) && (
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() =>
                      void action(`/deliveries/${delivery.id}/retry`)
                    }
                  >
                    {c("retry")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ))}
    </article>
  );
}
