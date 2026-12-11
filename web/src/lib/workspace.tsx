/**
 * [INPUT]: 依赖工作区 URL、Next 导航状态、未保存保护和前台进度计数。
 * [OUTPUT]: 提供工作空间请求头、账户与工作空间链接与带加载反馈的路由操作。
 * [POS]: 连接工作区地址、授权请求与导航生命周期。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import NextLink, { useLinkStatus } from "next/link";
import { confirmLeave } from "@/lib/unsaved";
import { usePathname, useRouter as useNextRouter } from "next/navigation";
import { useEffect, useTransition, type ComponentProps } from "react";
import { LocalizedError } from "@/lib/errors";
import { workspaceFromPath } from "@/lib/routes";
import { beginProgress } from "@/lib/progress";

export { workspaceFromPath } from "@/lib/routes";
export function currentWorkspace() {
  return typeof window === "undefined"
    ? undefined
    : workspaceFromPath(window.location.pathname);
}
export function workspacePath(path: string, workspace = currentWorkspace()) {
  if (
    !workspace ||
    !path.startsWith("/") ||
    /^\/(?:workspaces|join|login|register|api|docs|notifications)(?:\/|\?|$)/.test(path)
  )
    return path;
  return `/workspaces/${workspace}${path === "/" ? "" : path}`;
}

export function assertWorkspace(
  workspace: string | undefined,
  signal?: AbortSignal | null,
) {
  if (signal?.aborted || workspace !== currentWorkspace())
    throw new DOMException("Workspace changed or request aborted", "AbortError");
}

// Cache only the immutable slug-to-ID mapping. Every business request rechecks authority.
const workspaceIds = new Map<string, Promise<string>>();
async function resolveWorkspace(slug: string): Promise<string> {
  let pending = workspaceIds.get(slug);
  if (!pending) {
    pending = (async () => {
      let response: Response;
      try {
        response = await fetch(`/api/v1/workspaces/${encodeURIComponent(slug)}`, {
          credentials: "same-origin",
          cache: "no-store",
          headers: { Accept: "application/json" },
        });
      } catch {
        throw new LocalizedError("common.networkFailed");
      }
      const body = await response.json().catch(() => undefined);
      assertWorkspace(slug);
      if (!response.ok) {
        if (response.status === 401) window.location.replace("/login");
        if (typeof body?.error === "string") throw new Error(body.error);
        throw new LocalizedError("common.httpFailed", {
          status: response.status,
        });
      }
      if (typeof body?.id !== "string")
        throw new LocalizedError("common.requestFailed");
      return body.id;
    })();
    workspaceIds.set(slug, pending);
    void pending.catch(() => {
      if (workspaceIds.get(slug) === pending) workspaceIds.delete(slug);
    });
  }
  return pending;
}

export async function workspaceHeaders(
  workspace = currentWorkspace(),
  signal?: AbortSignal | null,
): Promise<Record<string, string>> {
  assertWorkspace(workspace, signal);
  if (!workspace) return {};
  const lookup = resolveWorkspace(workspace);
  // 共享解析仍供其他请求复用，单个调用方取消后立即结束自己的等待。
  const id = await (signal ? new Promise<string>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    lookup.then(value => {
      signal.removeEventListener("abort", abort);
      resolve(value);
    }, error => {
      signal.removeEventListener("abort", abort);
      reject(error);
    });
  }) : lookup);
  assertWorkspace(workspace, signal);
  return { "X-Artifactory-Workspace": id };
}
function useNavigationProgress(pending: boolean) {
  useEffect(() => pending ? beginProgress() : undefined, [pending]);
}
function LinkProgress() {
  useNavigationProgress(useLinkStatus().pending);
  return null;
}
export function Link({ href, children, ...props }: ComponentProps<typeof NextLink>) {
  const workspace = workspaceFromPath(usePathname());
  return (
    <NextLink
      {...props}
      href={typeof href === "string" ? workspacePath(href, workspace) : href}
    >
      {children}
      <LinkProgress />
    </NextLink>
  );
}
export function useRouter() {
  const router = useNextRouter();
  const workspace = workspaceFromPath(usePathname());
  const [pending, startTransition] = useTransition();
  useNavigationProgress(pending);
  return {
    ...router,
    push: (path: string, options?: Parameters<typeof router.push>[1]) => {
      confirmLeave(() => startTransition(() => router.push(workspacePath(path, workspace), options)));
    },
    replace: (path: string, options?: Parameters<typeof router.replace>[1]) => {
      confirmLeave(() => startTransition(() => router.replace(workspacePath(path, workspace), options)));
    },
  };
}
