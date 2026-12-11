/**
 * [INPUT]: 依赖账户、工作空间 API、共享幂等键、表单、通知与 Neutral 主题。
 * [OUTPUT]: 提供工作空间目录、首读骨架、创建与邀请入口。
 * [POS]: 目录骨架复用页头、搜索栏和工作空间行的布局。根路径检查会话后跳转到目录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { NotificationBell } from "@/components/notification-center";
import { HeaderTools } from "@/components/header-tools";
import { Link } from "@/lib/workspace";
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
import type { Account, Workspace } from "@/lib/types";

export function WorkspaceChooser({ homeEntry = false }: { homeEntry?: boolean }) {
  const { t } = useUI();
  const account = useAccount();
  const workspaces = useRemote<Workspace[]>(!homeEntry && account.data ? "/workspaces" : null, 5000);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [key, setKey] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const searchQuery = query.trim().toLowerCase();
  const filtered = workspaces.data?.filter((workspace) =>
    `${workspace.name} ${workspace.slug}`.toLowerCase().includes(searchQuery),
  );
  if (homeEntry && account.data) redirect("/workspaces");
  if (!account.data && (homeEntry || account.error)) {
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
    <div className="workspace-hall min-h-dvh">
      <a className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:rounded-md focus:bg-primary focus:p-3 focus:text-primary-foreground" href="#workspace-directory">
        {t("workspace.skipToSpaces")}
      </a>
      <header className="hall-header">
        <Link href="/workspaces" className="brand">
          <span className="brand-mark">
            <BrandMark />
          </span>
          Artifactory
        </Link>
        {account.data ? (
          <HeaderTools notification={<NotificationBell />} />
        ) : (
          <div className="header-tools" aria-hidden="true">
            <div className="grid min-w-11 place-items-center lg:min-w-16">
              <SkeletonBlock className="size-[18px] lg:h-3 lg:w-12" />
            </div>
            <div className="grid size-11 place-items-center lg:size-9">
              <SkeletonBlock className="size-[18px]" />
            </div>
            <div className="flex h-11 min-w-11 items-center justify-center gap-2 lg:px-2">
              <SkeletonBlock className="size-[30px] rounded-full" />
              <SkeletonBlock className="hidden h-3 w-16 lg:block" />
            </div>
          </div>
        )}
      </header>
      <main className="hall-main">
        <div className="hall-title">
          <h1 id="workspace-list-title">{t("workspaces.choose")}</h1>
          <Button className="h-10" disabled={!account.data} onClick={beginCreate}>
            <Plus aria-hidden="true" />
            {t("workspaces.create")}
          </Button>
        </div>
        <section
          id="workspace-directory"
          className="min-w-0"
          aria-labelledby="workspace-list-title"
          tabIndex={-1}
        >
          <div className="hall-search workspace-filter">
            <Search size={18} aria-hidden="true" />
            {account.data ? (
              <input
                ref={search}
                type="search"
                aria-label={t("workspace.searchWorkspace")}
                placeholder={t("workspace.searchWorkspacePlaceholder")}
                autoComplete="off"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            ) : <SkeletonBlock className="h-3 w-32" />}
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
                ? t("workspace.searchResults", { count: filtered.length, total: workspaces.data?.length ?? 0 })
                : t("workspace.count", { count: filtered.length })
              : !workspaces.error && <SkeletonBlock className="h-3 w-24" />}
          </p>
          <ErrorBox message={account.error || workspaces.error} />
          {!filtered ? (
            workspaces.error ? (
              <div className="py-6">
                <Button
                  variant="secondary"
                  onClick={() => void workspaces.reload()}
                >
                  {t("common.retry")}
                </Button>
              </div>
            ) : <Loading>
              <div className="hall-workspaces">
                {["w-28", "w-36", "w-24"].map((nameWidth) => (
                  <div key={nameWidth}>
                    <div className="hall-workspace-row">
                      <SkeletonBlock className="size-11 rounded-lg" />
                      <div className="hall-workspace-identity">
                        <SkeletonBlock className={`h-3.5 ${nameWidth}`} />
                        <SkeletonBlock className="h-2.5 w-20" />
                      </div>
                      <span className="hall-workspace-arrow">
                        <SkeletonBlock className="size-3 rounded-full" />
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </Loading>
          ) : !filtered.length ? (
            <div className="hall-empty">
              <span className="grid size-10 place-items-center rounded-lg bg-muted" aria-hidden="true">
                {workspaces.data?.length ? <Search size={20} /> : <Building2 size={20} />}
              </span>
              <h2>
                {t(
                  workspaces.data?.length
                    ? "workspace.noResults"
                    : "workspaces.welcome",
                )}
              </h2>
              <p>
                {t(
                  workspaces.data?.length
                    ? "workspace.trySearch"
                    : "workspace.emptyHall",
                )}
              </p>
              {workspaces.data?.length ? (
                <Button variant="secondary" onClick={clearSearch}>
                  {t("workspace.clearSearch")}
                </Button>
              ) : null}
            </div>
          ) : (
            <ul className="hall-workspaces" role="list">
              {filtered.map((workspace) => {
                const slugId = `workspace-slug-${workspace.id}`;
                const tint = Array.from(workspace.slug).reduce((sum, char) => sum + char.charCodeAt(0), 0) % 4;
                return (
                  <li key={workspace.id}>
                    <Link
                      className="hall-workspace-row"
                      href={`/workspaces/${workspace.slug}/projects`}
                      aria-label={workspace.name}
                      aria-describedby={slugId}
                    >
                      <span className="hall-workspace-mark" data-tint={tint} aria-hidden="true">
                        {Array.from(workspace.name.trim())[0]?.toLocaleUpperCase() || "A"}
                      </span>
                      <span className="hall-workspace-identity">
                        <span className="hall-workspace-name truncate" title={workspace.name}>{workspace.name}</span>
                        <code id={slugId} className="truncate text-xs text-muted-foreground" title={workspace.slug}>{workspace.slug}</code>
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
        title={t("workspaces.create")}
        description={t("workspaces.createDetail")}
      >
        <SubmitForm
          key={key}
          label={t("workspaces.create")}
          successMessage={false}
          onSubmit={async (form, markSaved) => {
            const result = await mutation<{ id: string; slug: string }>(
              "/workspaces",
              { name: form.get("name"), idempotency_key: key },
            );
            markSaved();
            notify.success(t("common.operationSucceeded"), { persist: true });
            window.location.assign(`/workspaces/${result.slug}/projects`);
          }}
        >
          <Field label={t("workspaces.name")}>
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
  workspace_id: string;
  workspace_name: string;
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
      title={t("workspaces.join")}
      description={t("workspaces.joinDetail")}
      notice={t("workspaces.isolation")}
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
            <p className="break-words text-xl">{invitation.data.workspace_name}</p>
            <p className="mt-2 text-sm text-muted-foreground">
              {t(`workspaces.${invitation.data.role}`)} ·{" "}
              {date(invitation.data.expires_at)}
            </p>
          </div>
          {!invitation.data.available ? (
            <p role="status" className="notice">
              {t("workspaces.inviteUnavailable")}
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
                    workspace_id: string;
                    workspace_slug: string;
                  }>(`/invitations/${encodeURIComponent(token)}/accept`, {});
                  notify.success(t("common.operationSucceeded"), { persist: true });
                  window.location.assign(`/workspaces/${result.workspace_slug}/projects`);
                } catch (error) {
                  setError(asError(error));
                  setBusy(false);
                }
              }}
            >
              {busy ? t("common.processing") : t("workspaces.confirmJoin")}
              <ArrowRight />
            </Button>
          )}
        </>
      )}
    </AuthShell>
  );
}
