/**
 * [INPUT]: 依赖 Pi 的公开文本块、任务密钥和租约报告通道。
 * [OUTPUT]: 合并生成中的正文，限频上报当前快照，丢弃跨块密钥前缀。
 * [POS]: 预览只用于阅读。完成消息仍由规划核心单独确认。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { Rpc } from "./planning.js";

const intervalMs = 350;
const limitBytes = 16 * 1024;

export function replyPreview(rpc: Rpc, secret: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: AbortController | undefined;
  let text = "";
  let block = -1;
  let dirty = false;
  let full = false;

  function schedule() {
    if (!dirty || timer || pending) return;
    timer = setTimeout(() => {
      timer = undefined;
      dirty = false;
      let visible = secret ? text.replaceAll(secret, "[redacted]") : text;
      // 密钥可能在下一次增量中才结束。未匹配的尾段留在本地。
      for (let n = Math.min(secret.length - 1, visible.length); n > 0; n--) {
        if (!visible.endsWith(secret.slice(0, n))) continue;
        visible = visible.slice(0, -n);
        break;
      }
      if (!visible.trim() || Buffer.byteLength(visible) > limitBytes) return;
      const request = new AbortController();
      pending = request;
      void rpc("report", { kind: "preview", payload_json: JSON.stringify({ text: visible }) }, request.signal)
        .catch(() => { /* 预览丢失不阻塞正式审计。 */ })
        .finally(() => {
          if (pending !== request) return;
          pending = undefined;
          schedule();
        });
    }, intervalMs);
  }

  return {
    append(index: number, delta: string) {
      if (full || !delta) return;
      const addition = block === -1 || block === index ? delta : "\n\n" + delta;
      block = index;
      if (Buffer.byteLength(text) + Buffer.byteLength(addition) > limitBytes) {
        full = true;
        return;
      }
      text += addition;
      dirty = true;
      schedule();
    },
    reset() {
      clearTimeout(timer);
      timer = undefined;
      pending?.abort();
      pending = undefined;
      text = "";
      block = -1;
      dirty = false;
      full = false;
    },
  };
}
