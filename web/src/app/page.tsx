/**
 * [INPUT]: 依赖会话 Cookie、公开首页和工作空间入口。
 * [OUTPUT]: 为访客展示公开首页。有会话 Cookie 时检查会话。
 * [POS]: 根路径连接公开首页与工作空间目录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cookies } from "next/headers";
import { WorkspaceChooser } from "@/components/workspace-chooser";
import { PublicHome } from "./public-home";

export default async function Page() {
  return (await cookies()).get("artifactory_session")?.value
    ? <WorkspaceChooser homeEntry />
    : <PublicHome />;
}
