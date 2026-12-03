/**
 * [INPUT]: 依赖品牌、偏好控件、账户上下文和共享玻璃材质。
 * [OUTPUT]: 提供登录、注册和邀请共用的 AuthShell。
 * [POS]: 使用 Glass HQ 展示品牌与偏好入口，认证表单使用实体表面。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useId, type ReactNode } from "react";
import { ArrowRight, Box, GitBranch, ShieldCheck, UsersRound, UserRoundPlus } from "lucide-react";
import { BrandMark } from "@/components/brand-mark";
import { PreferencesControls } from "@/components/preferences-controls";
import { useUI } from "@/components/providers";
import { AccountSlot, useAccount } from "@/components/account";

function DeliverySculpture() {
  return (
    <div className="prism-auth-sculpture" aria-hidden="true">
      <div className="prism-auth-stack" data-glass="" />
      <div className="prism-auth-core" data-glass="">
        <BrandMark />
      </div>
      <div className="prism-auth-source" data-glass=""><GitBranch size={24} /></div>
      <div className="prism-auth-package" data-glass=""><Box size={24} /></div>
    </div>
  );
}

export function AuthShell({ title, description, notice, children, variant = "invite" }: {
  title: string; description: string; notice: string; children: ReactNode;
  variant?: "login" | "register" | "invite";
}) {
  const { t } = useUI();
  const account = useAccount();
  const headingId = useId();
  const storyId = useId();
  const HeadingIcon = variant === "register" ? UserRoundPlus : variant === "invite" ? UsersRound : ArrowRight;

  return (
    <div className="login-grid prism-auth" data-auth-variant={variant}>
      <header className="prism-auth-header">
        <a href="/" className="brand prism-auth-brand"><span className="brand-mark"><BrandMark /></span>Artifactory</a>
        <div className="prism-auth-header-end">
          {account.data ? <AccountSlot placement="header" /> : <div className="login-preferences" data-glass=""><PreferencesControls /></div>}
        </div>
      </header>
      <div className="prism-auth-layout">
        <aside className="login-story" aria-labelledby={storyId}>
          <DeliverySculpture />
          <h2 id={storyId}>{t("prismAuth.headlineFirst")}<br />{t("prismAuth.headlineLead")}<span>{t("prismAuth.headlineAccent")}</span></h2>
          <p className="prism-auth-intro">{t("prismAuth.descriptionSecond")}</p>
        </aside>
        <main className="login-form" aria-labelledby={headingId}>
          <div className="prism-auth-account">
            <div className="login-form-content">
              <div className="prism-auth-form-heading">
                <span className="prism-auth-form-mark"><HeadingIcon size={22} aria-hidden="true" /></span>
                <h1 id={headingId}>{title}</h1>
              </div>
              <p className="prism-auth-form-intro">{description}</p>
              {children}
            </div>
            <p className="prism-auth-account-note"><ShieldCheck size={15} aria-hidden="true" /><span>{notice}</span></p>
          </div>
        </main>
      </div>
      <footer className="prism-auth-footer">© Artifactory</footer>
    </div>
  );
}
