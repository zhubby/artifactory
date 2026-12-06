/**
 * [INPUT]: 依赖会话 Cookie、Next.js 路由跳转和工作空间入口。
 * [OUTPUT]: 无会话 Cookie 时跳转到登录页，有 Cookie 时检查会话。
 * [POS]: 在控制台根路径确认会话后才进入工作空间目录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { TenantChooser } from "@/components/tenant-chooser";

export default async function Page() {
  if (!(await cookies()).get("artifactory_session")?.value) redirect("/login");
  return <TenantChooser homeEntry />;
}
