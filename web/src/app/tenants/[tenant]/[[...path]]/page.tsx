/**
 * [INPUT]: 依赖 Next 异步路由参数与共享租户路由校验。
 * [OUTPUT]: 校验工作区地址，将旧版本创建地址重定向至版本目录。
 * [POS]: 保留服务端路由边界；工作区由上层租户布局持续渲染。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { notFound, redirect } from "next/navigation";
import { isSlug, projectPath, validTenantRoute } from "@/lib/routes";

export default async function Page({ params }: {
  params: Promise<{ tenant: string; path?: string[] }>;
}) {
  const { tenant, path = [] } = await params;
  if (!isSlug(tenant) || !validTenantRoute(path)) notFound();
  if (path[0] === "projects" && path[2] === "releases" && path[3] === "new")
    redirect(`/tenants/${tenant}${projectPath(path[1])}/releases`);
  return null;
}
