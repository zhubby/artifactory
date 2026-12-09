/**
 * [INPUT]: 依赖品牌、偏好控件、账户上下文与 Neutral 主题。
 * [OUTPUT]: 提供登录、注册和邀请共用的 AuthShell。
 * [POS]: 居中认证表单共用单实例账户入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useId, type ReactNode } from "react";
import { ShieldCheck } from "lucide-react";
import { BrandMark } from "@/components/brand-mark";
import { PreferencesControls } from "@/components/preferences-controls";
import { AccountSlot, useAccount } from "@/components/account";

export function AuthShell({ title, description, notice, children }: {
  title: string; description: string; notice: string; children: ReactNode;
}) {
  const account = useAccount();
  const headingId = useId();

  return (
    <div className="flex min-h-dvh flex-col bg-muted/40">
      <header className="auth-header flex min-h-16 items-center justify-between gap-3 border-b bg-background px-4 md:px-6">
        <a href="/" className="brand min-h-11 min-w-0"><span className="brand-mark"><BrandMark /></span>Artifactory</a>
        {account.data ? <AccountSlot placement="header" /> : <PreferencesControls />}
      </header>
      <main className="flex flex-1 items-center justify-center px-4 py-8" aria-labelledby={headingId}>
        <div className="w-full max-w-sm">
          <div className="rounded-xl border bg-card p-5 text-card-foreground shadow-sm sm:p-6">
            <h1 id={headingId} className="break-words text-page font-title tracking-tight">{title}</h1>
            <p className="mt-1.5 mb-6 text-sm text-muted-foreground">{description}</p>
            {children}
          </div>
          <p className="mt-4 flex items-start justify-center gap-2 text-detail leading-relaxed text-muted-foreground">
            <ShieldCheck size={15} className="mt-0.5 shrink-0" aria-hidden="true" /><span>{notice}</span>
          </p>
        </div>
      </main>
      <footer className="auth-footer px-4 py-4 text-center text-xs text-muted-foreground">© Artifactory</footer>
    </div>
  );
}
