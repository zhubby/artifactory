/**
 * [INPUT]: 依赖账户插槽、文档地址、调用方通知入口和玻璃标记。
 * [OUTPUT]: 提供按文档、通知铃铛、账户排列的顶栏工具，可注册玻璃表面。
 * [POS]: 工作区、租户大厅与通知页共用；账户位置由单实例菜单选择。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import type { ReactNode } from "react";
import { BookOpen } from "lucide-react";
import { AccountSlot } from "@/components/account";
import { useUI } from "@/components/providers";
import { cn } from "@/lib/utils";

export function HeaderTools({ children, notification, workspace = false, glass = false }: {
  children?: ReactNode;
  notification?: ReactNode;
  workspace?: boolean;
  glass?: boolean;
}) {
  const { t } = useUI();
  return (
    <div className={cn("header-tools", workspace && "workspace-tools")} data-glass={glass ? "" : undefined}>
      {children}
      <a className="header-docs" href="/docs" aria-label={t("navigation.docs")} title={t("navigation.docs")}>
        <BookOpen size={18} aria-hidden="true" />
        <span>{t("navigation.docs")}</span>
      </a>
      {notification}
      <AccountSlot placement="header" />
    </div>
  );
}
