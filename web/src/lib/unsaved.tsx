/**
 * [INPUT]: 依赖应用内确认弹窗和浏览器导航事件。
 * [OUTPUT]: 拦截带草稿的离开操作，并在确认后继续该操作。
 * [POS]: 保护应用链接、程序导航和可拦截的历史遍历。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useEffect, useState } from "react";
import { DiscardConfirmation } from "@/components/ui/dialog";

const dirty = 'form[data-dirty="true"], [data-unsaved="true"]';
type Continue = () => void;
let requestConfirmation: ((proceed: Continue) => void) | undefined;
let replaying = false;

export function confirmLeave(proceed: Continue, scope: ParentNode = document) {
  if (replaying || !scope.querySelector(dirty)) proceed();
  else requestConfirmation?.(proceed);
}

type BrowserNavigation = EventTarget & {
  traverseTo(key: string): { finished: Promise<unknown> };
};
type Traversal = Event & {
  navigationType: string;
  hashChange: boolean;
  destination: { key: string; sameDocument: boolean };
};

export function UnsavedChanges() {
  const [pending, setPending] = useState<{ proceed: Continue } | null>(null);
  useEffect(() => {
    requestConfirmation = proceed => setPending(current => current ?? { proceed });
    const click = (event: MouseEvent) => {
      const link = (event.target as Element)?.closest?.<HTMLAnchorElement>("a[href]");
      if (
        !link || replaying || event.defaultPrevented || event.button !== 0 ||
        event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
        (link.target && link.target !== "_self") || link.hasAttribute("download") ||
        !/^https?:$/.test(link.protocol) || !document.querySelector(dirty)
      ) return;
      const target = new URL(link.href);
      if (target.href === location.href ||
        (target.hash && target.origin === location.origin &&
          target.pathname === location.pathname && target.search === location.search)) return;
      event.preventDefault();
      event.stopPropagation();
      confirmLeave(() => link.isConnected ? link.click() : location.assign(target.href));
    };

    const navigation = (window as Window & { navigation?: BrowserNavigation }).navigation;
    let approvedKey: string | undefined;
    const navigate = (original: Event) => {
      const event = original as Traversal;
      if (event.navigationType !== "traverse" || !event.cancelable ||
        event.hashChange || !event.destination.sameDocument) return;
      const key = event.destination.key;
      if (key === approvedKey) {
        approvedKey = undefined;
        return;
      }
      if (!document.querySelector(dirty)) return;
      event.preventDefault();
      confirmLeave(() => {
        approvedKey = key;
        void navigation?.traverseTo(key).finished.catch(() => {
          if (approvedKey === key) approvedKey = undefined;
        });
      });
    };
    const push = history.pushState;
    const replace = history.replaceState;
    let index = Number(history.state?.artifactoryIndex) || 0;
    let restored: Promise<void> | undefined;
    let finishRestore: Continue | undefined;
    let approvedIndex: number | undefined;
    if (!navigation) {
      replace.call(history, { ...history.state, artifactoryIndex: index }, "");
      history.pushState = function (state, title, url) {
        push.call(this, { ...state, artifactoryIndex: index + 1 }, title, url);
        index += 1;
      };
      history.replaceState = function (state, title, url) {
        replace.call(this, { ...state, artifactoryIndex: index }, title, url);
      };
    }
    const pop = (event: PopStateEvent) => {
      const destination = event.state?.artifactoryIndex;
      if (typeof destination !== "number") return;
      if (destination === index && finishRestore) {
        event.stopImmediatePropagation();
        const resolve = finishRestore;
        finishRestore = undefined;
        restored = undefined;
        resolve();
      } else if (destination === approvedIndex || !document.querySelector(dirty)) {
        approvedIndex = undefined;
        index = destination;
      } else if (destination !== index) {
        event.stopImmediatePropagation();
        const delta = destination - index;
        restored ??= new Promise(resolve => { finishRestore = resolve; });
        const recovery = restored;
        history.go(-delta);
        confirmLeave(() => {
          void recovery.then(() => {
            approvedIndex = destination;
            history.go(delta);
          });
        });
      }
    };
    document.addEventListener("click", click, true);
    navigation?.addEventListener("navigate", navigate);
    if (!navigation) window.addEventListener("popstate", pop, true);
    return () => {
      requestConfirmation = undefined;
      document.removeEventListener("click", click, true);
      navigation?.removeEventListener("navigate", navigate);
      if (!navigation) {
        window.removeEventListener("popstate", pop, true);
        history.pushState = push;
        history.replaceState = replace;
      }
    };
  }, []);
  return <DiscardConfirmation open={!!pending} depth={12}
    onKeepEditing={() => setPending(null)}
    onDiscard={() => {
      const proceed = pending?.proceed;
      setPending(null);
      replaying = true;
      try {
        proceed?.();
      } finally {
        replaying = false;
      }
    }} />;
}
