/**
 * [INPUT]: 依赖 Radix Dialog、通知焦点与导航边界、UI 词条、输入法按键判断及 cn 工具。
 * [OUTPUT]: 提供 Modal、嵌套层级、关闭控件和应用内草稿确认。
 * [POS]: 选词时忽略关闭弹窗的 Esc。统一焦点恢复与弹窗布局。向导随内容收缩，长正文独立滚动。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useUI } from "@/components/providers";

import * as Dialog from "@radix-ui/react-dialog";
import { TriangleAlert, X } from "lucide-react";
import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { cn, isCompositionKey } from "@/lib/utils";
import { isNotificationTarget } from "@/lib/notify";
import { NotificationFocusBranch } from "@/components/notifications";

const modalClosers = new WeakMap<HTMLElement, () => void>();
const ModalDepth = createContext(0);

export function ModalLayer({ depth, children }: { depth: number; children: ReactNode }) {
  return <ModalDepth.Provider value={depth}>{children}</ModalDepth.Provider>;
}

export const ModalClose = Dialog.Close;

function closeTopModal(event: KeyboardEvent) {
  // Radix 在内容获得焦点后才登记顶层。先阻止默认关闭，再判断是否退出。
  event.preventDefault();
  event.stopImmediatePropagation();
  if (isCompositionKey(event)) return;
  const top = Array.from(document.querySelectorAll<HTMLElement>(
    '[data-app-modal][data-state="open"]',
  )).at(-1);
  if (top) modalClosers.get(top)?.();
}

export function DiscardConfirmation({ open, onKeepEditing, onDiscard, depth }: {
  open: boolean;
  onKeepEditing: () => void;
  onDiscard: () => void;
  depth: number;
}) {
  const { t } = useUI();
  const keepEditing = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const discarded = useRef(false);
  return (
    <Dialog.Root open={open} onOpenChange={next => { if (!next) onKeepEditing(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" style={{ zIndex: 40 + depth * 20 }} />
        <Dialog.Content
          role="alertdialog"
          aria-modal="true"
          data-app-modal=""
          className="modal-panel discard-dialog fixed top-1/2 left-1/2 max-h-[90dvh] w-[calc(100%-2rem)] max-w-[28rem] -translate-x-1/2 -translate-y-1/2 overflow-auto border border-border p-5 sm:p-6"
          style={{ zIndex: 50 + depth * 20 }}
          ref={element => { if (element) modalClosers.set(element, onKeepEditing); }}
          onEscapeKeyDown={closeTopModal}
          onInteractOutside={event => event.preventDefault()}
          onOpenAutoFocus={event => {
            event.preventDefault();
            previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            discarded.current = false;
            keepEditing.current?.focus();
          }}
          onCloseAutoFocus={event => {
            event.preventDefault();
            if (!discarded.current && previousFocus.current?.isConnected) previousFocus.current.focus();
          }}
        >
          <div className="flex items-start gap-4">
            <span className="discard-dialog-icon grid size-10 shrink-0 place-items-center rounded-md text-destructive">
              <TriangleAlert size={20} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <Dialog.Title className="text-dialog font-semibold">{t("dialog.discardTitle")}</Dialog.Title>
              <Dialog.Description className="mt-1.5 text-detail leading-relaxed text-muted-foreground">
                {t("dialog.discardDescription")}
              </Dialog.Description>
            </div>
          </div>
          <div className="mt-5 flex flex-wrap justify-end gap-2 border-t border-border pt-4">
            <Button ref={keepEditing} type="button" variant="secondary" onClick={onKeepEditing}>
              {t("dialog.keepEditing")}
            </Button>
            <Button type="button" variant="destructive" onClick={() => {
              discarded.current = true;
              onDiscard();
            }}>
              {t("dialog.discardChanges")}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  size = "default",
  navigation,
  placement = "center",
  initialFocus,
  onCloseAutoFocus,
  footer,
  dismissible = true,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description: string;
  children: ReactNode;
  size?: "default" | "wide" | "compact" | "wizard";
  navigation?: ReactNode;
  placement?: "center" | "side";
  initialFocus?: RefObject<HTMLElement | null>;
  onCloseAutoFocus?: () => void;
  footer?: ReactNode;
  dismissible?: boolean;
}) {
  const { t } = useUI();
  const scrollBody = size === "wide" || size === "wizard";
  const depth = useContext(ModalDepth);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const previousFocus = useRef<HTMLElement | null>(null);
  const content = useRef<HTMLDivElement | null>(null);
  const requestClose = useRef<() => void>(null);
  const setContent = useCallback((element: HTMLDivElement | null) => {
    content.current = element;
    if (element) modalClosers.set(element, () => requestClose.current?.());
  }, []);
  function change(value: boolean) {
    if (!value && !dismissible) return;
    if (!value && content.current?.querySelector('form[data-dirty="true"], [data-unsaved="true"]')) {
      setConfirmDiscard(true);
      return;
    }
    onOpenChange(value);
  }
  useLayoutEffect(() => {
    requestClose.current = () => change(false);
  });
  return (
    <ModalDepth.Provider value={depth + 1}>
      <Dialog.Root open={open} onOpenChange={change}>
        <Dialog.Portal>
          <Dialog.Overlay
            className="modal-overlay"
            style={{ zIndex: 40 + depth * 20 }}
          />
          <Dialog.Content
            aria-modal="true"
            data-app-modal=""
            style={{ zIndex: 50 + depth * 20 }}
            ref={setContent}
            className={cn(
              "modal-panel fixed z-50 max-h-[90dvh] w-[calc(100%-2rem)] rounded-lg border border-border bg-background shadow-lg",
              placement === "side" ? "drawer-panel" : "top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2",
              scrollBody && "flex flex-col overflow-hidden",
              size === "wide" && "modal-panel-wide h-[90dvh] max-w-[960px] sm:h-[min(760px,90dvh)]",
              size === "wizard" && "max-w-[720px]",
              size === "compact" && "modal-panel-compact",
              size === "default" && "max-w-xl overflow-auto p-6",
            )}
            onInteractOutside={(event) => {
              if (isNotificationTarget(event.target)) event.preventDefault();
            }}
            onEscapeKeyDown={closeTopModal}
            onOpenAutoFocus={(event) => {
              previousFocus.current =
                document.activeElement instanceof HTMLElement
                  ? document.activeElement
                  : null;
              if (initialFocus?.current) {
                event.preventDefault();
                initialFocus.current.focus();
              }
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (previousFocus.current?.isConnected)
                previousFocus.current.focus();
              onCloseAutoFocus?.();
            }}
          >
            <NotificationFocusBranch />
            <div
              data-notification-heading={placement === "side" ? "" : undefined}
              className={cn(
                scrollBody && "modal-wide-heading shrink-0 px-5 pt-5 pb-4 sm:px-6",
                size === "compact" && "modal-compact-heading",
              )}
            >
              <Dialog.Title className="pr-7 text-dialog font-semibold">
                {title}
              </Dialog.Title>
              <Dialog.Description className={size === "compact" ? "sr-only" : "mt-2 pr-5 text-detail leading-relaxed break-words text-muted-foreground"}>
                {description}
              </Dialog.Description>
            </div>
            <Dialog.Close
              disabled={!dismissible}
              className="modal-close absolute top-3 right-3 flex size-8 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground max-md:size-11"
              aria-label={t("dialog.close")}
            >
              <X size={18} />
            </Dialog.Close>
            {navigation && <div data-notification-clearance={placement === "side" ? "" : undefined} className="shrink-0">{navigation}</div>}
            <div
              data-modal-scroll=""
              className={cn(
                scrollBody
                  ? "min-h-0 flex-1 overflow-y-auto overscroll-contain p-5 sm:p-6"
                  : size === "compact" ? "min-h-0" : "mt-6",
              )}
            >
              {children}
            </div>
            {footer && <div className="modal-footer shrink-0 border-t border-border bg-card px-5 py-4 sm:px-6">{footer}</div>}
          </Dialog.Content>
        </Dialog.Portal>
        <DiscardConfirmation open={open && confirmDiscard} depth={depth + 1}
          onKeepEditing={() => setConfirmDiscard(false)}
          onDiscard={() => {
            setConfirmDiscard(false);
            onOpenChange(false);
          }} />
      </Dialog.Root>
    </ModalDepth.Provider>
  );
}
