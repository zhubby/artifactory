"use client";
/**
 * [INPUT]: 依赖工作空间会话、签名公开 API、通知、统一表单、Modal 和 Select。
 * [OUTPUT]: 展示凭据与签名方案，在弹窗导入凭据、创建方案和修改配置。
 * [POS]: 项目预览展示证书信息。编辑弹窗读取可选方案并保护草稿。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { useRemote, mutation } from "@/lib/api";
import { useUI } from "@/components/providers";
import { Field, ErrorBox, Loading, SkeletonBlock, Status } from "@/components/common";
import { SubmitForm } from "@/components/forms";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import type { Project, SigningBinding, SigningMetadata } from "@/lib/types";

type Version = { id: string; metadata: SigningMetadata; enabled: boolean };
type Credential = {
  id: string;
  name: string;
  platform: string;
  enabled: boolean;
  versions: Version[];
};
type Profile = SigningBinding & {
  enabled: boolean;
  credential_enabled: boolean;
  available: boolean;
};

const projectSigningPlatforms = [
  { id: "macos", label: "macOS" },
  { id: "android", label: "Android" },
] as const;

export function SigningSummary({ bindings }: { bindings: SigningBinding[] }) {
  const { t, locale } = useUI();
  if (!bindings.length)
    return <p className="management-description">{t("signing.noDefaults")}</p>;
  return (
    <ul className="space-y-3">
      {bindings.map((binding) => (
        <li key={binding.platform} className="settings-signing-row settings-signing-summary">
          <div className="min-w-0 flex-1">
            <strong className="block truncate" title={`${binding.platform} · ${binding.profile}`}>
              {binding.platform} · {binding.profile}
            </strong>
            <p className="truncate text-sm text-muted-foreground" title={binding.metadata.identity}>
              {binding.metadata.identity} ·{" "}
              {new Date(binding.metadata.not_after * 1000).toLocaleDateString(locale)}
            </p>
            <p className="truncate font-mono text-code" title={binding.version_id}>
              {t("signing.version")}: {binding.version_id}
            </p>
            <p className="truncate font-mono text-code" title={binding.metadata.fingerprint_sha256}>
              SHA-256: {binding.metadata.fingerprint_sha256}
            </p>
          </div>
          {binding.notarize && (
            <Status appearance="text" value="notary_required" label={t("signing.notarizeRequired")} small />
          )}
          {binding.available === false && (
            <Status appearance="text" value="degraded" label={t("signing.unavailable")} small />
          )}
        </li>
      ))}
    </ul>
  );
}

async function file64(file: FormDataEntryValue | null) {
  if (!(file instanceof File) || !file.size || file.size > 2 * 1024 * 1024)
    throw new Error("Signing file must contain 1 byte to 2 MiB");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = "";
  for (let index = 0; index < bytes.length; index += 8192)
    text += String.fromCharCode(...bytes.subarray(index, index + 8192));
  return btoa(text);
}

export function SigningSettings({ readOnly }: { readOnly: boolean }) {
  const { t, locale } = useUI();
  const credentials = useRemote<{
    configured: boolean;
    credentials: Credential[];
  }>("/signing/credentials");
  const profiles = useRemote<Profile[]>("/signing/profiles");
  const [rotate, setRotate] = useState("");
  const [platform, setPlatform] = useState("android");
  const [notary, setNotary] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [creatingProfile, setCreatingProfile] = useState(false);
  const [importing, setImporting] = useState(false);
  const [statusChange, setStatusChange] = useState<{
    resource: "credentials" | "versions" | "profiles";
    id: string;
    label: string;
    enabled: boolean;
  }>();
  const [busy, setBusy] = useState(false);
  const selected = credentials.data?.credentials.find(
    (value) => value.id === rotate,
  );
  const currentPlatform = selected?.platform || platform;
  const importDisabled = readOnly || !credentials.data?.configured;
  const enabledCredentials = credentials.data?.credentials.filter(credential => credential.enabled) ?? [];
  const canCreateProfile = !importDisabled && enabledCredentials.length > 0;
  async function importCredential(form: FormData, markSaved: () => void) {
    setImporting(true);
    try {
      const material =
        currentPlatform === "macos"
          ? {
              kind: "macos_pkcs12",
              file_base64: await file64(form.get("file")),
              password: form.get("password"),
              ...(notary
                ? {
                    notary: {
                      key_id: form.get("key_id"),
                      issuer_id: form.get("issuer_id"),
                      private_key: await (form.get("notary_file") as File).text(),
                    },
                  }
                : {}),
            }
          : {
              kind: "android_keystore",
              file_base64: await file64(form.get("file")),
              store_password: form.get("password"),
              key_password: form.get("key_password"),
              alias: form.get("alias"),
              purpose: form.get("purpose"),
            };
      await mutation(
        rotate
          ? `/signing/credentials/${rotate}/versions`
          : "/signing/credentials",
        { ...(rotate ? {} : { name: form.get("name") }), material },
      );
      markSaved();
    } finally {
      setImporting(false);
    }
    setImportOpen(false);
    await Promise.all([credentials.reload(), profiles.reload()]);
  }
  return (
    <div className="space-y-6">
      <ErrorBox message={credentials.error || profiles.error} />
      {((!credentials.data && credentials.error) || (!profiles.data && profiles.error)) && (
        <Button variant="secondary" onClick={() => void Promise.all([credentials.reload(), profiles.reload()])}>
          {t("common.retry")}
        </Button>
      )}
      <section className="panel management-section">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2>{t("signing.title")}</h2>
            <p className="management-description">{t("signing.description")}</p>
          </div>
          <Button
            disabled={importDisabled}
            onClick={() => {
              setRotate("");
              setPlatform("android");
              setNotary(false);
              setImportOpen(true);
            }}
          >
            {t("signing.add")}
          </Button>
        </div>
        {credentials.data && !credentials.data.configured && (
          <p role="status" className="notice">
            {t("signing.notConfigured")}
          </p>
        )}
      </section>
      <Modal
        open={!readOnly && importOpen}
        onOpenChange={setImportOpen}
        dismissible={!importing}
        title={t("signing.add")}
        description={t("signing.description")}
      >
        <fieldset disabled={importDisabled}>
          <SubmitForm modalCancel onSubmit={importCredential}>
            <Field label={t("signing.importMode")}>
              <Select
                value={rotate}
                onChange={(event) => {
                  setRotate(event.target.value);
                  setNotary(false);
                }}
              >
                <option value="">{t("signing.newCredential")}</option>
                {credentials.data?.credentials.map((value) => (
                  <option key={value.id} value={value.id}>
                    {t("signing.rotate")}: {value.name}
                  </option>
                ))}
              </Select>
            </Field>
            {!rotate && (
              <>
                <Field label={t("signing.name")}>
                  <Input name="name" required maxLength={100} />
                </Field>
                <Field label={t("signing.platform")}>
                  <Select
                    value={platform}
                    onChange={(event) => {
                      setPlatform(event.target.value);
                      setNotary(false);
                    }}
                  >
                    <option value="android">Android</option>
                    <option value="macos">macOS</option>
                  </Select>
                </Field>
              </>
            )}
            <Field label={t("signing.file")} hint={t("signing.fileHint")}>
              <Input
                type="file"
                name="file"
                accept=".jks,.keystore,.p12,.pfx"
                required
              />
            </Field>
            <Field label={t("signing.password")}>
              <Input
                type="password"
                name="password"
                autoComplete="new-password"
              />
            </Field>
            {currentPlatform === "android" ? (
              <>
                <Field label={t("signing.alias")}>
                  <Input name="alias" required autoComplete="off" />
                </Field>
                <Field label={t("signing.keyPassword")}>
                  <Input
                    name="key_password"
                    type="password"
                    autoComplete="new-password"
                  />
                </Field>
                <Field
                  label={t("signing.purpose")}
                  hint={t("signing.identityHint")}
                >
                  <Select name="purpose">
                    <option value="application">
                      {t("signing.applicationKey")}
                    </option>
                    <option value="upload">{t("signing.uploadKey")}</option>
                  </Select>
                </Field>
              </>
            ) : (
              <>
                <p className="management-description">
                  {t("signing.appleHint")}
                </p>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={notary}
                    onChange={(event) => setNotary(event.target.checked)}
                  />
                  {t("signing.notaryCredentials")}
                </label>
                {notary && (
                  <>
                    <Field label="App Store Connect Key ID">
                      <Input name="key_id" required maxLength={10} />
                    </Field>
                    <Field label="Issuer ID">
                      <Input name="issuer_id" required />
                    </Field>
                    <Field label={t("signing.notaryFile")}>
                      <Input
                        type="file"
                        name="notary_file"
                        accept=".p8"
                        required
                      />
                    </Field>
                  </>
                )}
              </>
            )}
          </SubmitForm>
        </fieldset>
      </Modal>
      <section className="panel management-section">
        <h2>{t("signing.credentials")}</h2>
        {!credentials.data ? (
          !credentials.error && <Loading />
        ) : (
          credentials.data.credentials.map((credential) => (
            <div className="border-b pb-2" key={credential.id}>
              <div className="settings-signing-row">
                <strong className="truncate" title={`${credential.name} · ${credential.platform}`}>
                  {credential.name} · {credential.platform}
                </strong>
                <Status small value={credential.enabled ? "enabled" : "disabled"}
                  label={t(credential.enabled ? "images.enabled" : "images.disabled")} />
                {!readOnly && <Button variant="secondary" aria-haspopup="dialog" onClick={() => setStatusChange({
                  resource: "credentials", id: credential.id, label: credential.name, enabled: !credential.enabled,
                })}>
                  {t(credential.enabled ? "signing.disable" : "signing.enable")}
                </Button>}
              </div>
              {credential.versions.map((version, index) => (
                <div className="settings-signing-row" key={version.id}>
                  <div className="min-w-0">
                    <p className="truncate text-sm" title={version.metadata.identity}>
                      {index === 0 ? t("signing.latest") : t("signing.version")} ·{" "}
                      {version.metadata.identity} · {t("signing.expires")}{" "}
                      {new Date(version.metadata.not_after * 1000).toLocaleDateString(locale)}
                    </p>
                    <p className="truncate font-mono text-code" title={`${version.id} · ${version.metadata.fingerprint_sha256}`}>
                      {version.id} · {version.metadata.fingerprint_sha256}
                    </p>
                  </div>
                  <Status small value={version.enabled ? "enabled" : "disabled"}
                    label={t(version.enabled ? "images.enabled" : "images.disabled")} />
                  {!readOnly && <Button size="sm" variant="ghost" aria-haspopup="dialog" onClick={() => setStatusChange({
                    resource: "versions", id: version.id, label: version.metadata.identity, enabled: !version.enabled,
                  })}>
                    {t(
                      version.enabled
                        ? "signing.disableVersion"
                        : "signing.enableVersion",
                    )}
                  </Button>}
                </div>
              ))}
            </div>
          ))
        )}
      </section>
      <section className="panel management-section">
        <div className="settings-editor-heading">
          <h2>{t("signing.profiles")}</h2>
          {!readOnly && <Button disabled={!canCreateProfile} aria-haspopup="dialog" onClick={() => setProfileOpen(true)}>
            <Plus aria-hidden="true" />{t("signing.addProfile")}
          </Button>}
        </div>
        <p className="management-description">{t("signing.nodeHint")}</p>
        <Modal open={!readOnly && profileOpen} onOpenChange={setProfileOpen} dismissible={!creatingProfile}
          title={t("signing.addProfile")} description={t("signing.nodeHint")}
        >
          <SubmitForm
            modalCancel
            disabled={!canCreateProfile || creatingProfile}
            onSubmit={async (form, markSaved) => {
              setCreatingProfile(true);
              try {
                await mutation("/signing/profiles", {
                  name: form.get("name"),
                  credential_id: form.get("credential"),
                  notarize: form.has("notarize"),
                });
                markSaved();
                setProfileOpen(false);
                await profiles.reload();
              } finally {
                setCreatingProfile(false);
              }
            }}
          >
            <Field label={t("signing.profileName")}>
              <Input
                name="name"
                pattern="[A-Za-z0-9._-]+"
                required
                maxLength={80}
              />
            </Field>
            <Field label={t("signing.credentials")}>
              <Select name="credential" required>
                <option value="">{t("signing.select")}</option>
                {enabledCredentials.map((value) => (
                    <option key={value.id} value={value.id}>
                      {value.name} · {value.platform}
                    </option>
                  ))}
              </Select>
            </Field>
            <label className="flex items-center gap-2">
              <input type="checkbox" name="notarize" />
              {t("signing.notarizeRequired")}
            </label>
          </SubmitForm>
        </Modal>
        {!profiles.data ? !profiles.error && <Loading variant="list" /> : profiles.data.map((profile) => (
          <div
            className="settings-signing-row border-b"
            key={profile.profile}
          >
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate" title={`${profile.profile} · ${profile.platform}`}>{profile.profile} · {profile.platform}</span>
              {profile.notarize && <Status appearance="text" value="notary_required" label={t("signing.notarizeRequired")} small />}
            </span>
            <Status small value={profile.enabled ? "enabled" : "disabled"}
              label={t(profile.enabled ? "images.enabled" : "images.disabled")} />
            {!readOnly && <Button variant="secondary" aria-haspopup="dialog" onClick={() => setStatusChange({
              resource: "profiles", id: profile.profile, label: profile.profile, enabled: !profile.enabled,
            })}>
              {t(profile.enabled ? "signing.disable" : "signing.enable")}
            </Button>}
          </div>
        ))}
      </section>
      {!readOnly && statusChange && (
        <Modal open onOpenChange={open => { if (!open) setStatusChange(undefined); }} dismissible={!busy}
          title={t(statusChange.enabled ? "signing.enable" : "signing.disable")} description={statusChange.label}>
          <SubmitForm modalCancel disabled={busy} label={t("common.confirm")} onSubmit={async () => {
            setBusy(true);
            try {
              await mutation(`/signing/${statusChange.resource}/${encodeURIComponent(statusChange.id)}`,
                { enabled: statusChange.enabled }, "PATCH");
              setStatusChange(undefined);
              await Promise.all([credentials.reload(), profiles.reload()]);
            } finally {
              setBusy(false);
            }
          }}>{null}</SubmitForm>
        </Modal>
      )}
    </div>
  );
}

export function ProjectSigning({
  project,
  editable,
  readOnly,
  reload,
}: {
  project: Project;
  editable: boolean;
  readOnly: boolean;
  reload: () => void | Promise<void>;
}) {
  const { t } = useUI();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const canEdit = editable && !readOnly;
  const editing = canEdit && open;
  const profiles = useRemote<Profile[]>(editing ? "/signing/profiles" : null, false);
  const options = profiles.data;
  const preview = useRemote<SigningBinding[]>(
    `/projects/${project.id}/signing-preview`,
  );
  const defaults = project.signing_defaults ?? {};
  const bindings = preview.data?.filter(binding =>
    !project.signing_defaults || defaults[binding.platform] === binding.profile,
  );
  const unpreviewedDefaults = projectSigningPlatforms.filter(({ id }) =>
    defaults[id] && !bindings?.some(binding => binding.platform === id),
  );

  async function saveDefaults(form: FormData, markSaved: () => void) {
    setSaving(true);
    try {
      const values = Object.fromEntries(
        projectSigningPlatforms.map(({ id }) => [id, form.get(id)]).filter(([, value]) => value),
      );
      await mutation(`/projects/${project.id}/signing-defaults`, values, "PUT");
      markSaved();
      await Promise.all([preview.reload(), reload()]);
      setOpen(false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="panel management-section">
      <div className="settings-editor-heading">
        <h2>{t("signing.defaults")}</h2>
        {canEdit && (
          <Button type="button" variant="secondary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
            <Pencil aria-hidden="true" />
            {t("signing.editDefaults")}
          </Button>
        )}
      </div>
      <p className="management-description">{t("signing.defaultsHint")}</p>
      {unpreviewedDefaults.length > 0 && (
        <dl className="settings-readout">
          {unpreviewedDefaults.map(({ id, label }) => (
            <div key={id}>
              <dt>{label}</dt>
              <dd className="font-mono">{defaults[id]}</dd>
            </div>
          ))}
        </dl>
      )}
      <ErrorBox message={preview.error} />
      {preview.error && (
        <Button type="button" variant="secondary" onClick={() => void preview.reload()}>
          {t("common.retry")}
        </Button>
      )}
      {!preview.data && !preview.error && (
        <Loading>
          <div className="settings-signing-row settings-signing-summary">
            <div className="min-w-0 flex-1 space-y-2">
              <SkeletonBlock className="h-4 w-36" /><SkeletonBlock className="w-4/5" />
              <SkeletonBlock className="w-1/2" /><SkeletonBlock className="w-3/5" />
            </div>
          </div>
        </Loading>
      )}
      {bindings && (bindings.length > 0 || unpreviewedDefaults.length === 0) && (
        <SigningSummary bindings={bindings} />
      )}
      <Modal
        open={editing}
        onOpenChange={setOpen}
        title={t("signing.editDefaults")}
        description={t("signing.defaultsHint")}
        dismissible={!saving}
      >
        <ErrorBox message={profiles.error} />
        {editing && options && (
          <SubmitForm modalCancel disabled={saving} onSubmit={saveDefaults}>
            {projectSigningPlatforms.map(({ id, label }) => {
              const platformProfiles = options.filter(profile => profile.platform === id);
              const current = defaults[id];
              return (
                <Field key={id} label={label}>
                  <Select name={id} defaultValue={current || ""} disabled={saving}>
                    <option value="">{t("signing.noDefault")}</option>
                    {current && !platformProfiles.some(profile => profile.profile === current) && (
                      <option value={current}>{current}</option>
                    )}
                    {platformProfiles.map(profile => (
                      <option
                        key={profile.profile}
                        value={profile.profile}
                        disabled={!profile.available && profile.profile !== current}
                      >
                        {profile.profile}
                      </option>
                    ))}
                  </Select>
                </Field>
              );
            })}
          </SubmitForm>
        )}
        {editing && !options && (
          profiles.error ? (
            <Button type="button" variant="secondary" onClick={() => void profiles.reload()}>
              {t("common.retry")}
            </Button>
          ) : <Loading variant="form" />
        )}
      </Modal>
    </section>
  );
}
