/**
 * [INPUT]: 依赖真实审计投影与显式调用、提案和分片样本。
 * [OUTPUT]: 验证关联身份、回执优先级、缺失记录、分片完整性、新旧预算提示的原文保留与相似留言的分类。
 * [POS]: 审计数据边界的纯函数回归，不启动模型或请求服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { auditEntries } from "../../src/lib/planning-audit";
import type { ConversationMessage } from "../../src/lib/types";

const msg = (sequence: number, payload: Record<string, unknown>, kind = "message"): ConversationMessage => ({ sequence, kind, payload, created_at: "2026-11-24T00:00:00Z" });

test("same-name calls retain their own result even when the result order is reversed", () => {
  const raw = [msg(1, { role: "assistant", content: [{ type: "toolCall", id: "a", name: "read_file", arguments: { path: "a.md" } }, { type: "toolCall", id: "b", name: "read_file", arguments: { path: "b.md" } }] }),
    msg(2, { role: "toolResult", toolCallId: "b", toolName: "read_file", isError: true, content: "missing b.md" }),
    msg(3, { role: "toolResult", toolCallId: "a", toolName: "read_file", content: JSON.stringify({ path: "a.md", content: "# Source A\nText" }), durationMs: 0 })];
  const rows = auditEntries(raw);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({ callId: "a", arguments: { path: "a.md" }, result: { path: "a.md", content: "# Source A\nText" }, outcome: "completed", durationMs: 0 });
  expect(rows[1]).toMatchObject({ callId: "b", result: "missing b.md", outcome: "failed" });
  expect(rows[0].records).toEqual([raw[0], raw[2]]);
});

test("missing or ambiguous identity never pairs a tool by its name", () => {
  const rows = auditEntries([
    msg(1, { role: "assistant", content: [{ type: "toolCall", name: "read_file", arguments: { path: "a.md" } }, { type: "toolCall", id: "duplicate", name: "read_file" }, { type: "toolCall", id: "duplicate", name: "read_file" }] }),
    msg(2, { role: "toolResult", toolName: "read_file", content: "unbound legacy result" }),
    msg(3, { role: "toolResult", toolCallId: "duplicate", toolName: "read_file", content: "ambiguous result" }),
  ]);
  expect(rows).toHaveLength(5);
  expect(rows.slice(0, 3).map(row => row.outcome)).toEqual([undefined, undefined, undefined]);
  expect(rows[3].result).toBe("unbound legacy result");
  expect(rows[4].result).toBe("ambiguous result");
});

test("submission and receipt join the exact proposal without duplicating the tool action", () => {
  const rows = auditEntries([
    msg(1, { role: "assistant", content: [{ type: "toolCall", id: "call-a", name: "submit_plan", arguments: { plan: { summary: "first" } } }, { type: "toolCall", id: "call-b", name: "submit_plan", arguments: { plan: { summary: "second" } } }] }),
    msg(2, { name: "submit_plan", proposal_id: "proposal-a", tool_call_id: "call-a" }, "proposal_submitted"),
    msg(3, { name: "submit_plan", proposal_id: "proposal-b", tool_call_id: "call-b" }, "proposal_submitted"),
    msg(4, { name: "submit_plan", proposal_id: "proposal-b", result: { accepted: true, plan_revision_id: "plan-b" } }, "proposal_result"),
    msg(5, { name: "submit_plan", proposal_id: "proposal-a", result: { error: "invalid target" } }, "proposal_result"),
  ]);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({ kind: "proposal", outcome: "rejected", result: { error: "invalid target" } });
  expect(rows[1]).toMatchObject({ kind: "proposal", outcome: "accepted", result: { plan_revision_id: "plan-b" } });
});

test("a later tool echo keeps the platform decision and the full evidence for the same proposal", () => {
  for (const accepted of [true, false]) {
    const result = accepted ? { accepted, plan_revision_id: "plan" } : { accepted, error: "invalid target" };
    const messages = [
      msg(1, { role: "assistant", content: [{ type: "toolCall", id: "call", name: "submit_plan" }] }),
      msg(2, { name: "submit_plan", proposal_id: "p", tool_call_id: "call" }, "proposal_submitted"),
      msg(3, { name: "submit_plan", proposal_id: "p", result }, "proposal_result"),
      msg(4, { role: "toolResult", toolCallId: "call", content: "tool echo" }),
    ];
    const rows = auditEntries(messages);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: accepted ? "accepted" : "rejected", result, records: messages });
  }
});

test("only complete consistent chunks become a readable message and keep every source record", () => {
  const chunk = (sequence: number, index: number, text: string, total = 2) => msg(sequence, { message_id: "m", kind: "message", index, total, text }, "message_chunk");
  const a = chunk(1, 0, '{"role":"assistant","content":"Hello '), b = chunk(2, 1, 'world"}');
  expect(auditEntries([a])[0].kind).toBe("partial");
  const complete = auditEntries([a, b])[0];
  expect(complete).toMatchObject({ id: "message/1", kind: "assistant", text: "Hello world" });
  expect(complete.records).toEqual([a, b]);
  expect(auditEntries([a, chunk(2, 1, 'world"}', 3)])[0].kind).toBe("partial");
  expect(auditEntries([a, chunk(2, 0, "conflicting"), b])[0].kind).toBe("partial");
  expect(auditEntries([chunk(1, -1, "invalid")])[0].kind).toBe("partial");
});

test("Worker budget reminders retain their original audit records across task types", () => {
  const plan = "submit_plan with recipe.version=1 or request_input for a necessary question.";
  const prefix = "Planning budget: 18 model calls remain, including the next request; 592 seconds remain. ";
  const last = "Planning budget: 1 model call remains, including the next request; 12 seconds remain. ";
  const hints = [
    prefix + "Reserve calls to finish with " + plan,
    prefix + "Keep source reads focused and reserve calls to finish with " + plan,
    prefix + "Keep node queries focused and reserve calls to finish with submit_placements for unassigned targets, keeping their resource thresholds unchanged.",
    prefix + "Reserve calls to finish with submit_artifact_verification with the supplied artifact_id.",
    last + "Finish now with " + plan,
    last + "Finish now with " + plan + " Use the evidence already gathered and reserve remaining calls for validation corrections. If essential evidence is missing, ask one concrete question; do not invent build commands or keep exploring.",
    last + "Finish with submit_artifact_verification with the supplied artifact_id and the successful task_id when the node has returned a passing receipt. Reserve remaining calls for validation corrections.",
  ];
  for (const text of hints) {
    const extra = text + " Planning is not complete. Prose alone does not submit a plan.";
    const raw = msg(1, { role: "user", content: text });
    const blocks = msg(2, { role: "user", content: [{ type: "text", text: extra }] });
    expect(auditEntries([raw, blocks])).toMatchObject([
      { kind: "runtime", text, records: [raw] },
      { kind: "runtime", text: extra, records: [blocks] },
    ]);
  }
});

test("quoting or extending a budget reminder preserves the speaker", () => {
  const prefix = "Planning budget: 19 model calls remain, including the next request; 596 seconds remain. Reserve calls to finish with ";
  const reminder = prefix + "submit_plan with recipe.version=1 or request_input for a necessary question.";
  const rows = auditEntries([
    msg(1, { role: "user", content: reminder }),
    msg(2, { role: "user", content: "Planning budget: prioritize native builds." }),
    msg(3, { role: "user", content: prefix + "a signed installer." }),
    msg(4, { role: "user", content: reminder + "\n请解释这段提示。" }),
    msg(5, { role: "assistant", content: reminder }),
  ]);
  expect(rows.map(row => row.kind)).toEqual(["runtime", "user", "user", "user", "assistant"]);
});

test("task context and private reasoning retain their original message types", () => {
  const rows = auditEntries([
    msg(1, { role: "user", content: [{ type: "text", text: JSON.stringify({ build_id: "build-a", goal: "Build the application" }) }] }),
    msg(2, { role: "assistant", content: [{ type: "thinking", thinking: "provider-private" }] }),
  ]);
  expect(rows.map(row => row.kind)).toEqual(["context", "assistant"]);
  expect(rows[0].result).toEqual({ build_id: "build-a", goal: "Build the application" });
  expect(rows[1].text).toBe("");
  expect(rows[1].records[0].payload).toEqual({ role: "assistant", content: [{ type: "thinking", thinking: "provider-private" }] });
});
