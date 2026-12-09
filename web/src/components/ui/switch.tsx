/**
 * [INPUT]: 依赖共享主题颜色和原生按钮键盘行为。
 * [OUTPUT]: 提供受控开关，待处理状态保留焦点。
 * [POS]: 供页内布尔设置使用，由调用方确认状态。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ComponentProps } from "react";

export function Switch({ checked, pending, onCheckedChange, ...aria }: {
  checked: boolean;
  pending?: boolean;
  onCheckedChange: (checked: boolean) => void;
} & Pick<ComponentProps<"button">, "aria-label" | "aria-describedby">) {
  return (
    <button
      {...aria}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-disabled={pending || undefined}
      aria-busy={pending || undefined}
      className="group inline-grid min-h-11 min-w-11 place-items-center rounded-md aria-disabled:cursor-wait aria-disabled:opacity-60"
      onClick={() => {
        if (!pending) onCheckedChange(!checked);
      }}
    >
      <span aria-hidden="true" className="flex h-5 w-9 items-center rounded-full border border-foreground/40 bg-muted p-0.5 transition-colors group-aria-checked:border-primary group-aria-checked:bg-primary forced-colors:border-[ButtonText]">
        <span className="size-3.5 rounded-full border border-transparent bg-foreground transition-transform group-aria-checked:translate-x-4 group-aria-checked:bg-primary-foreground forced-colors:border-[ButtonText]" />
      </span>
    </button>
  );
}
