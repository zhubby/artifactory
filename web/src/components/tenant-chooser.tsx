/**
 * [INPUT]: 依赖账户、租户 API、共享幂等键、表单、通知与 Neutral 主题。
 * [OUTPUT]: 提供单列工作空间目录、整行项目入口、创建与邀请入口。
 * [POS]: 根路径复用会话检查，确认后跳转到工作空间目录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { NotificationBell } from "@/components/notification-center";
import { HeaderTools } from "@/components/header-tools";
import { Link } from "@/lib/tenant";
import { useAccount } from "@/components/account";
import { BrandMark } from "@/components/brand-mark";
import { Modal } from "@/components/ui/dialog";
import { useRef, useState } from "react";
import { redirect } from "next/navigation";
import {
  ArrowRight,
  Building2,
  Plus,
  Search,
  X,
} from "lucide-react";
import { AuthShell } from "@/components/auth-shell";
import { useUI } from "@/components/providers";
import { ErrorBox, Field, Loading, SkeletonBlock } from "@/components/common";
import { SubmitForm } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { mutation, useRemote } from "@/lib/api";
import { asError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import { createIdempotencyKey } from "@/lib/idempotency";
import type { Account, Tenant } from "@/lib/types";

export function TenantChooser({ homeEntry = false }: { homeEntry?: boolean }) {
  const { t } = useUI();
  const account = useAccount();
  const tenants = useRemote<Tenant[]>(!homeEntry && account.data ? "/tenants" : null, 5000);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [key, setKey] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const searchQuery = query.trim().toLowerCase();
  const filtered = tenants.data?.filter((tenant) =>
    `${tenant.name} ${tenant.slug}`.toLowerCase().includes(searchQuery),
  );
  if (homeEntry && account.data) redirect("/tenants");
  if (!account.data) {
    return (
      <div className="authenticated-spaces">
        <main className="hall-main">
          <ErrorBox message={account.error} />
          {account.error ? (
            <Button variant="secondary" onClick={() => void account.reload()}>
              {t("common.retry")}
            </Button>
          ) : <Loading variant="detail" />}
        </main>
      </div>
    );
  }

  function beginCreate() {
    setKey(createIdempotencyKey());
    setCreating(true);
  }
  function clearSearch() {
    setQuery("");
    search.current?.focus();
  }
  return (
    <div className="tenant-hall min-h-dvh">
      <a className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:rounded-md focus:bg-primary focus:p-3 focus:text-primary-foreground" href="#workspace-directory">
        {t("workspace.skipToSpaces")}
      </a>
      <header className="hall-header">
        <Link href="/tenants" className="brand">
          <span className="brand-mark">
            <BrandMark />
          </span>
          Artifactory
        </Link>
        <HeaderTools notification={<NotificationBell />} />
      </header>
      <main className="hall-main">
        <div className="hall-title">
          <h1 id="tenant-list-title">{t("tenants.choose")}</h1>
          <Button className="h-10" onClick={beginCreate}>
              <Plus aria-hidden="true" />
              {t("tenants.create")}
            </Button>
        </div>
        <section
          id="workspace-directory"
          className="min-w-0"
          aria-labelledby="tenant-list-title"
          tabIndex={-1}
        >
          <div className="hall-search workspace-filter">
            <Search size={18} aria-hidden="true" />
            <input
              ref={search}
              type="search"
              aria-label={t("workspace.searchTenant")}
              placeholder={t("workspace.searchTenantPlaceholder")}
              autoComplete="off"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {query && (
              <button
                type="button"
                className="hall-clear"
                onClick={clearSearch}
                aria-label={t("workspace.clearSearch")}
              >
                <X size={17} aria-hidden="true" />
              </button>
            )}
          </div>
          <p className="hall-results" role="status" aria-atomic="true">
            {filtered
              ? searchQuery
                ? t("workspace.searchResults", { count: filtered.length, total: tenants.data?.length ?? 0 })
                : t("workspace.count", { count: filtered.length })
              : !tenants.error && <SkeletonBlock className="h-3 w-24" />}
          </p>
          <ErrorBox message={account.error || tenants.error} />
          {!filtered ? (
            tenants.error ? (
              <div className="py-6">
                <Button
                  variant="secondary"
                  onClick={() => void tenants.reload()}
                >
                  {t("common.retry")}
                </Button>
              </div>
            ) : <Loading>
              <div className="hall-workspaces">
                {[0, 1].map((index) => (
                  <div key={index}>
                    <div className="hall-workspace-row">
                      <SkeletonBlock className="size-11" />
                      <div className="hall-workspace-identity">
                        <SkeletonBlock className="h-5 w-2/5 max-w-40" />
                        <SkeletonBlock className="h-3 w-1/3 max-w-28" />
                      </div>
                      <SkeletonBlock className="mx-auto size-4" />
                    </div>
                  </div>
                ))}
              </div>
            </Loading>
          ) : !filtered.length ? (
            <div className="hall-empty">
              <span className="grid size-10 place-items-center rounded-lg bg-muted" aria-hidden="true">
                {tenants.data?.length ? <Search size={20} /> : <Building2 size={20} />}
              </span>
              <h2>
                {t(
                  tenants.data?.length
                    ? "workspace.noResults"
                    : "tenants.welcome",
                )}
              </h2>
              <p>
                {t(
                  tenants.data?.length
                    ? "workspace.trySearch"
                    : "workspace.emptyHall",
                )}
              </p>
              {tenants.data?.length ? (
                <Button variant="secondary" onClick={clearSearch}>
                  {t("workspace.clearSearch")}
                </Button>
              ) : null}
            </div>
          ) : (
            <ul className="hall-workspaces" role="list">
              {filtered.map((tenant) => {
                const slugId = `workspace-slug-${tenant.id}`;
                const tint = Array.from(tenant.slug).reduce((sum, char) => sum + char.charCodeAt(0), 0) % 4;
                return (
                  <li key={tenant.id}>
                    <Link
                      className="hall-workspace-row"
                      href={`/tenants/${tenant.slug}/projects`}
                      aria-label={tenant.name}
                      aria-describedby={slugId}
                    >
                      <span className="hall-workspace-mark" data-tint={tint} aria-hidden="true">
                        {Array.from(tenant.name.trim())[0]?.toLocaleUpperCase() || "A"}
                      </span>
                      <span className="hall-workspace-identity">
                        <span className="hall-workspace-name truncate" title={tenant.name}>{tenant.name}</span>
                        <code id={slugId} className="truncate text-xs text-muted-foreground" title={tenant.slug}>{tenant.slug}</code>
                      </span>
                      <span className="hall-workspace-arrow" aria-hidden="true"><ArrowRight size={16} /></span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </main>
      <Modal
        open={creating}
        onOpenChange={setCreating}
        title={t("tenants.create")}
        description={t("tenants.createDetail")}
      >
        <SubmitForm
          key={key}
          label={t("tenants.create")}
          successMessage={false}
          onSubmit={async (form, markSaved) => {
            const result = await mutation<{ id: string; slug: string }>(
              "/tenants",
              { name: form.get("name"), idempotency_key: key },
            );
            markSaved();
            notify.success(t("common.operationSucceeded"), { persist: true });
            window.location.assign(`/tenants/${result.slug}/projects`);
          }}
        >
          <Field label={t("tenants.name")}>
            <Input
              name="name"
              required
              maxLength={100}
              autoComplete="organization"
              placeholder={t("workspace.namePlaceholder")}
            />
          </Field>
        </SubmitForm>
      </Modal>
    </div>
  );
}

interface Preview {
  tenant_id: string;
  tenant_name: string;
  role: "admin" | "member";
  expires_at: string;
  available: boolean;
}
export function InvitationJoin({ token }: { token: string }) {
  const { t, date } = useUI();
  const invitation = useRemote<Preview>(
    `/invitations/${encodeURIComponent(token)}`,
    30000,
  );
  const account = useRemote<Account>("/auth/me", 60000);
  const [error, setError] = useState<Error>();
  const [busy, setBusy] = useState(false);
  return (
    <AuthShell
      title={t("tenants.join")}
      description={t("tenants.joinDetail")}
      notice={t("tenants.isolation")}
    >
      <ErrorBox message={invitation.error || error} />
      {!invitation.data ? (
        invitation.error ? (
          <Button variant="secondary" onClick={() => void invitation.reload()}>
            {t("common.retry")}
          </Button>
        ) : <Loading>
          <div className="mb-6 rounded-xl border border-border p-5">
            <SkeletonBlock className="mb-3 size-6" />
            <SkeletonBlock className="h-7 w-3/5" />
            <SkeletonBlock className="mt-2 h-5 w-2/5" />
          </div>
          <SkeletonBlock className="h-9 w-full" />
        </Loading>
      ) : (
        <>
          <div className="mb-6 rounded-xl border border-border p-5">
            <Building2 className="mb-3 text-primary" />
            <p className="break-words text-xl">{invitation.data.tenant_name}</p>
            <p className="mt-2 text-sm text-muted-foreground">
              {t(`tenants.${invitation.data.role}`)} ·{" "}
              {date(invitation.data.expires_at)}
            </p>
          </div>
          {!invitation.data.available ? (
            <p role="status" className="notice">
              {t("tenants.inviteUnavailable")}
            </p>
          ) : !account.data ? (
            <div className="grid gap-3">
              <Button asChild>
                <Link href={`/login?invite=${encodeURIComponent(token)}`}>
                  {t("login.submit")}
                </Link>
              </Button>
              <Button variant="secondary" asChild>
                <Link href={`/register?invite=${encodeURIComponent(token)}`}>
                  {t("register.createAccount")}
                </Link>
              </Button>
            </div>
          ) : (
            <Button
              className="w-full"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError(undefined);
                try {
                  const result = await mutation<{
                    tenant_id: string;
                    tenant_slug: string;
                  }>(`/invitations/${encodeURIComponent(token)}/accept`, {});
                  notify.success(t("common.operationSucceeded"), { persist: true });
                  window.location.assign(`/tenants/${result.tenant_slug}/projects`);
                } catch (error) {
                  setError(asError(error));
                  setBusy(false);
                }
              }}
            >
              {busy ? t("common.processing") : t("tenants.confirmJoin")}
              <ArrowRight />
            </Button>
          )}
        </>
      )}
    </AuthShell>
  );
}
