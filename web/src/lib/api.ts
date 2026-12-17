/**
 * [INPUT]: 依赖账户与工作空间作用域、邮箱返回地址校验、CSRF 和前台进度。
 * [OUTPUT]: 提供请求、附件下载与远端读取。APIError 保留服务端错误的 HTTP 状态。
 * [POS]: 控制台远端数据的请求、取消与响应顺序边界。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type SetStateAction,
} from "react";
import { assertWorkspace, currentWorkspace, workspaceHeaders } from "@/lib/workspace";
import { projectFromPath, notificationReturnTo } from "@/lib/routes";
import { asError, LocalizedError, sameError } from "@/lib/errors";
import { beginProgress } from "@/lib/progress";

export type APIInit = RequestInit & { progress?: "foreground" | "background" };

export class APIError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const scopedRequests = new Map<AbortController, string>();
function currentScope() {
  return `${currentWorkspace() || ""}/${typeof window !== "undefined" ? projectFromPath(location.pathname) || "" : ""}`;
}
export function cancelBusinessRequests(scope: string) {
  for (const [controller, key] of scopedRequests) {
    if (key === scope) {
      controller.abort();
      scopedRequests.delete(controller);
    }
  }
}
export async function api<Type>(
  path: string,
  init: APIInit = {},
  format: "json" | "attachment" = "json",
): Promise<Type> {
  const workspace = currentWorkspace();
  const independent = /^\/(?:auth|workspaces|invitations|operations|notifications)(?:\/|\?|$)/.test(
    path,
  );
  const scope = currentScope();
  const controller = new AbortController();
  const signal = init.signal
    ? AbortSignal.any([init.signal, controller.signal])
    : controller.signal;
  const check = () => {
    if (signal.aborted || (!independent && scope !== currentScope()))
      throw new DOMException(
        "Workspace changed or request aborted",
        "AbortError",
      );
  };
  if (!independent) scopedRequests.set(controller, scope);
  const { progress = "foreground", ...requestInit } = init;
  const finish = progress === "foreground" ? beginProgress() : () => {};
  try {
    const headers = independent ? {} : await workspaceHeaders(workspace, signal);
    check();
    let response: Response;
    try {
      response = await fetch(`/api/v1${path}`, {
        ...requestInit,
        signal,
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          ...headers,
          "x-artifactory-csrf": "1",
          ...init.headers,
        },
        cache: "no-store",
      });
    } catch {
      check();
      throw new LocalizedError("common.networkFailed");
    }
    check();
    const body = format === "attachment" && response.ok
      ? {
          blob: await response.blob(),
          filename: /filename="([^"]+)"/i.exec(response.headers.get("Content-Disposition") || "")?.[1] || "download",
        }
      : await response.json().catch(() => undefined);
    check();
    if (!response.ok) {
      if (
        response.status === 401 &&
        !["/auth/login", "/auth/register", "/auth/config"].includes(path) &&
        typeof window !== "undefined" &&
        !window.location.pathname.startsWith("/join/")
      ) {
        const returnTo = notificationReturnTo(window.location.pathname + window.location.search);
        window.location.replace(returnTo ? `/login?returnTo=${encodeURIComponent(returnTo)}` : "/login");
        if (path === "/auth/me") throw new DOMException("Session check redirected to login", "AbortError");
      }
      if (body?.code === "workspace_required" && typeof window !== "undefined")
        window.location.replace("/workspaces");
      if (path === "/auth/config")
        throw new LocalizedError("register.configFailed");
      if (path === "/auth/register") {
        if (response.status === 400) {
          if (body?.error === "username must contain 1..100 bytes")
            throw new LocalizedError("register.invalidUsername");
          if (body?.error === "password must contain 12..256 bytes")
            throw new LocalizedError("register.invalidPassword");
          throw new LocalizedError("register.invalidFields");
        }
        if (response.status === 403)
          throw new LocalizedError("register.forbidden");
        if (response.status === 409)
          throw new LocalizedError("register.usernameTaken");
        if (response.status === 429)
          throw new LocalizedError("register.rateLimited");
        throw new LocalizedError("register.failed");
      }
      if (typeof body?.error === "string" && body.error)
        throw new APIError(response.status, body.error);
      throw new LocalizedError("common.httpFailed", {
        status: response.status,
      });
    }
    return body as Type;
  } finally {
    scopedRequests.delete(controller);
    finish();
  }
}

export async function downloadFile(path: string) {
  const attachment = await api<{blob:Blob;filename:string}>(path, {}, "attachment");
  const url = URL.createObjectURL(new Blob([attachment.blob], {type:"application/octet-stream"}));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = attachment.filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function mutation<Type>(
  path: string,
  body: unknown,
  method = "POST",
) {
  return api<Type>(path, { method, body: JSON.stringify(body) });
}

export function useRemote<Type>(
  path: string | null,
  interval: number | false | ((data?: Type) => number | false) = 10000,
) {
  const [snapshot, setSnapshot] = useState<{
    path: string | null;
    data?: Type;
    error?: Error;
  }>({ path });
  const mounted = useRef(true);
  const requests = useRef(new Set<AbortController>());
  const requestNumber = useRef(0);
  const appliedNumber = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const controller of requests.current) controller.abort();
      requests.current.clear();
    };
  }, []);
  const currentPath = useRef(path);
  currentPath.current = path;
  const setData = useCallback(
    (value: SetStateAction<Type | undefined>) => {
      if (!mounted.current || currentPath.current !== path) return;
      appliedNumber.current = requestNumber.current;
      setSnapshot((previous) => ({
        path,
        data:
          typeof value === "function"
            ? (value as (previous: Type | undefined) => Type | undefined)(
                previous.path === path ? previous.data : undefined,
              )
            : value,
      }));
    },
    [path],
  );
  const reload = useCallback(async (progress: APIInit["progress"] = "foreground") => {
    if (!path) return;
    const number = ++requestNumber.current;
    const controller = new AbortController();
    requests.current.add(controller);
    function isCurrent() {
      return mounted.current && !controller.signal.aborted &&
        currentPath.current === path && number > appliedNumber.current;
    }
    try {
      const data = await api<Type>(path, { signal: controller.signal, progress });
      if (isCurrent()) {
        appliedNumber.current = number;
        setSnapshot({ path, data });
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      if (isCurrent()) {
        appliedNumber.current = number;
        setSnapshot((previous) => {
          const failure = asError(error, "common.requestFailed");
          return {
            path,
            data: previous.path === path ? previous.data : undefined,
            error: previous.path === path && sameError(previous.error, failure)
              ? previous.error : failure,
          };
        });
      }
    } finally {
      requests.current.delete(controller);
    }
  }, [path]);
  useEffect(() => {
    void reload();
    const pending = requests.current;
    return () => {
      for (const controller of pending) controller.abort();
      pending.clear();
    };
  }, [reload]);
  const data = snapshot.path === path ? snapshot.data : undefined;
  const retry = useCallback((options: Pick<APIInit, "progress"> = {}) => {
    if (options.progress !== "background")
      setSnapshot(previous => previous.path === path ? { ...previous, error: undefined } : previous);
    return reload(options.progress);
  }, [path, reload]);
  const delay = typeof interval === "function" ? interval(data) : interval;
  useEffect(() => {
    if (!path || delay === false || delay <= 0) return;
    const timer = setInterval(() => void reload("background"), delay);
    return () => clearInterval(timer);
  }, [reload, path, delay]);
  return {
    data,
    error: snapshot.path === path ? snapshot.error : undefined,
    reload: retry,
    setData,
  };
}
