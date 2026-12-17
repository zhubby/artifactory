/**
 * [INPUT]: 依赖 Planning coordinator 租约和稳定事件身份。
 * [OUTPUT]: 提供幂等提案、工单轮询、审计和终态确认。预览绑定已确认的前序消息。
 * [POS]: Kubernetes Worker 的唯一平台传输。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { safeError, type Rpc, type Task } from "../planning.js";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
export interface Lease { run_id: string; generation: number; uid: string; token: string }
export type Post = (path: string, body: Record<string, unknown>, requestSignal?: AbortSignal) => Promise<Record<string, unknown>>;
const ACP_TASK_MAX_MS = 90_000;
const acpTerminalStates = new Set(["succeeded", "unavailable", "timed_out", "canceled"]);
class PlanningHttpError extends Error {
  constructor(readonly status: number) {
    super(`planning request rejected (${status})`);
  }
}
export async function reportTerminalFailure(error: unknown, task: Task, lease: Lease, post: Post, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return false;
  const message = error instanceof Error ? error.message : String(error);
  // Transport failures may have an unknown outcome. Planning coordinator retries the same
  // logical run under its persisted budget/deadline and bounded generations.
  // Only explicit budget/configuration failures may end it here.
  if (!/model call limit reached|model call budget exhausted|planning (?:deadline|context budget) reached|\b40[0134]\b|model (?:authentication rejected|not found)|invalid (?:model|api key)/i.test(message)) return false;
  try { await planningRpc(lease, post, signal)("report", { kind: "failed", payload_json: JSON.stringify({ error: safeError(error, task.model.api_key) }) }); return true; } catch { return false; }
}
export function httpPost(origin: string, signal: AbortSignal): Post {
  return async (path, body, requestSignal) => {
    const limits = [signal, AbortSignal.timeout(30_000)];
    if (requestSignal) limits.push(requestSignal);
    const response = await fetch(`${origin.replace(/\/$/, "")}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.any(limits) });
    if (!response.ok) throw new PlanningHttpError(response.status);
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > 8 * 1024 * 1024) throw new Error("planning reply exceeds limit");
    return JSON.parse(text) as Record<string, unknown>;
  };
}
async function acpTaskRpc(
  post: Post,
  start: Record<string, unknown>,
  deadline: number,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  deadline = Math.min(Date.now() + ACP_TASK_MAX_MS, deadline);
  if (!Number.isSafeInteger(deadline) || deadline <= Date.now()) {
    return { state: "unavailable", reason: "insufficient_budget" };
  }
  let status: Record<string, unknown> | undefined;
  let taskId: string | undefined;
  const get = { lease: start.lease, name: "acp_get_diagnostic", request_id: randomUUID() };
  try {
    while (!signal.aborted && deadline > Date.now()) {
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(0, deadline - Date.now()))]);
      const request = taskId ? { ...get, arguments: { task_id: taskId } } : start;
      try {
        status = await post("/v1/tool", request, requestSignal);
      } catch (error) {
        if (error instanceof PlanningHttpError && error.status < 500 && error.status !== 429) {
          return { state: "unavailable", reason: "request_rejected" };
        }
        // A transport error can follow a committed admission. Keep the original start request.
        status = undefined;
      }
      if (signal.aborted || deadline <= Date.now()) break;
      if (status) {
        const state = String(status.state);
        if (state === "unavailable" && status.task_id === undefined) return status;
        if (taskId && status.task_id !== taskId) return { state: "unavailable", reason: "invalid_response" };
        if (acpTerminalStates.has(state)) return status;
        if (
          !["queued", "running"].includes(state)
          || typeof status.task_id !== "string"
          || typeof status.deadline_ms !== "number"
          || !Number.isSafeInteger(status.deadline_ms)
        ) return { state: "unavailable", reason: "invalid_response" };
        taskId = status.task_id;
        // Control 持有维护租约。Pi 保留本轮预算来提交选机，下一轮读取回执。
        if (start.name === "acp_start_maintenance") return status;
        deadline = Math.min(deadline, status.deadline_ms);
      }
      const remaining = deadline - Date.now();
      if (remaining > 0) await delay(Math.min(1_000, remaining), undefined, { signal });
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  }
  return signal.aborted ? { state: "canceled" } : { state: "timed_out" };
}
export function planningRpc(lease: Lease, post: Post, signal: AbortSignal): Rpc {
  let sequence = Date.now();
  let lastConversation: string | undefined;
  return async (method, payload, requestSignal) => {
    if (signal.aborted) throw new Error("task canceled");
    if (method === "report") {
      const body = { lease, event_id: randomUUID(), sequence: ++sequence, kind: payload.kind, payload: JSON.parse(String(payload.payload_json || "{}")) };
      if (body.kind === "preview") {
        if (!lastConversation) return {};
        body.payload.after_event = lastConversation;
        const timeout = AbortSignal.timeout(2_000);
        return post("/v1/report", body, requestSignal ? AbortSignal.any([requestSignal, timeout]) : timeout);
      }
      // Retry the same event identity; out-of-order reports cannot replace newer state.
      for (let attempt = 0; ; attempt++) {
        try {
          const result = await post("/v1/report", body);
          if (body.kind === "conversation") lastConversation = body.event_id;
          return result;
        } catch (error) { if (attempt >= 2 || signal.aborted) throw error; await delay(250, undefined, { signal }); }
      }
    }
    const name = String(payload.name);
    const args = JSON.parse(String(payload.arguments_json || "{}")) as Record<string, unknown>;
    const request_id = randomUUID();
    if (["acp_start_diagnostic", "acp_start_preflight", "acp_start_source_trial", "acp_start_maintenance", "acp_start_artifact_smoke"].includes(name)) {
      return acpTaskRpc(
        post,
        { lease, name, arguments: args, request_id, tool_call_id: payload.tool_call_id },
        Number(payload.deadline_ms),
        requestSignal ? AbortSignal.any([signal, requestSignal]) : signal,
      );
    }
    const submission = ["submit_plan", "submit_placements", "submit_artifact_verification", "request_input"].includes(name);
    let result: Record<string, unknown> | undefined;
    try { result = await post("/v1/tool", { lease, name, arguments: args, request_id, tool_call_id:payload.tool_call_id }); }
    catch (error) {
      if (!submission) throw error;
      // The send may have committed. Query and re-send the original ID only.
      while (!result && !signal.aborted) {
        try { result = await post("/v1/proposal", { lease, proposal_id: request_id }); }
        catch {
          try { result = await post("/v1/tool", { lease, name, arguments: args, request_id, tool_call_id:payload.tool_call_id }); } catch { await delay(500, undefined, { signal }); }
        }
      }
    }
    if (!result) throw new Error("task canceled");
    while (result.pending && !signal.aborted) {
      await delay(500, undefined, { signal });
      try { result = await post("/v1/proposal", { lease, proposal_id: request_id }); } catch { /* Durable submission stays pending; never restart inference. */ }
    }
    if (signal.aborted) throw new Error("task canceled");
    return result;
  };
}
