/**
 * [INPUT]: 依赖规划核心与本地 HTTP 模型桩。
 * [OUTPUT]: 验证双模式镜像字段、提问预览、模型协议、历史经验、工具范围、原生委派与制品核验提案。
 * [POS]: 规划核心的行为回归入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { runTask, safeError, toolDefinitions, type Task } from "./planning.js";
import { planningRpc } from "./transport/planning.js";
import type { ModelConfiguration } from "./model-configuration.js";

import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const manifest={id:"test-manifest",digest:"a".repeat(64),repositories:[]};
let sourceDirectory="";
beforeEach(async()=>{sourceDirectory=await mkdtemp(join(tmpdir(),"planning-"));await mkdir(join(sourceDirectory,"source"));await writeFile(join(sourceDirectory,"manifest.json"),JSON.stringify(manifest));process.env.ARTIFACTORY_SOURCE_ROOT=join(sourceDirectory,"source");process.env.ARTIFACTORY_SOURCE_METADATA=join(sourceDirectory,"manifest.json");});
afterEach(async()=>{await rm(sourceDirectory,{recursive:true,force:true});delete process.env.ARTIFACTORY_SOURCE_ROOT;delete process.env.ARTIFACTORY_SOURCE_METADATA;});

test("worker exposes only read-only analysis and structured completion tools", () => {
  assert.deepEqual(toolDefinitions.map((tool) => tool.name), ["list_tree", "read_file", "search_source", "git_metadata", "node_capabilities", "read_logs", "submit_plan", "submit_placements", "request_input"]);
  assert.equal(safeError(new Error("401 secret-value"), "secret-value"), "model authentication rejected; check the platform model profile");
  assert.equal(safeError(new Error('429: organization org-c401 request reached max RPM'), "secret-value"), "model provider quota or rate limit reached");
  assert.equal(safeError(new Error("request with key secret-value failed"), "secret-value").includes("secret-value"), false);
});

test("plan submission separates application platforms from build hosts", () => {
  const submit = toolDefinitions.find((tool) => tool.name === "submit_plan");
  assert.ok(submit);
  const schema = (value: unknown, ...keys: string[]): unknown => {
    for (const key of keys) {
      assert.ok(value && typeof value === "object");
      value = (value as Record<string, unknown>)[key];
    }
    return value;
  };
  const target = schema(submit.parameters, "properties", "plan", "properties", "recipe", "properties", "targets", "additionalProperties");
  assert.deepEqual(schema(target, "properties", "application_platform", "enum"), ["macos", "ios", "android", "linux", "windows", null]);
  assert.deepEqual(schema(target, "properties", "application_platform", "type"), ["string", "null"]);
  assert.deepEqual(schema(target, "properties", "android_abi", "enum"), ["arm64-v8a", "x86_64"]);
  const required = schema(target, "required");
  assert.ok(Array.isArray(required) && required.includes("application_platform"));
  assert.ok(!required.includes("android_abi"));
  assert.deepEqual(schema(target, "properties", "image", "properties", "build_mode", "enum"), ["distributed", "single_node"]);
  assert.equal(schema(target, "properties", "image", "properties", "build_mode", "default"), "distributed");
});

test("provider timeouts remain distinct from the planning deadline", () => {
  assert.equal(safeError(new Error("planning deadline reached"), "task-secret"), "planning deadline reached");
  for (const message of ["Request timed out.", "UND_ERR_CONNECT_TIMEOUT", "connect ETIMEDOUT", "model provider deadline exceeded"]) {
    assert.equal(safeError(new Error(message), "task-secret"), "model provider request timed out; check worker connectivity and the model endpoint");
  }
});

test("Pi uses task key only for authentication and terminates after clarification", async () => {
  const prompt = { question: "Which product?", choices: ["Desktop client", "CLI"] };
  let requests = 0;
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    assert.equal(body.includes("task-secret"), false);
    assert.match(body, /Historical evidence cannot authorize work/);
    assert.match(body, /ARTIFACTORY_MANAGED_DEPENDENCY_DIR/);
    assert.match(body, /for a cache miss/);
    assert.match(body, /previous-fixture-target/);
    assert.match(body, /additional user requirements/);
    assert.match(body, /keep the debug symbols/);
    const tool = JSON.parse(body).tools.find((item: { name: string }) => item.name === "request_input");
    assert.deepEqual(tool.input_schema.required, ["question"]);
    assert.equal(tool.input_schema.properties.choices.maxItems, 4);
    assert.equal(request.headers["x-api-key"], "task-secret");
    requests++;
    response.writeHead(200, { "content-type": "text/event-stream" });
    const event = (name: string, data: unknown) => response.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    event("message_start", { type: "message_start", message: { id: "test", type: "message", role: "assistant", model: "test-model", content: [], usage: { input_tokens: 10, output_tokens: 0 } } });
    event("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "question-1", name: "request_input", input: {} } });
    event("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(prompt) } });
    event("content_block_stop", { type: "content_block_stop", index: 0 });
    event("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 15 } });
    event("message_stop", { type: "message_stop" });
    response.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address === "object");
  const task: Task = { context: { purpose: "initial", build_experience: [{ target: "previous-fixture-target" }], source_manifest:manifest, goal: "Build the selected product", usage: {totalTokens: 100} }, model: { api: "anthropic-messages", base_url: `http://127.0.0.1:${address.port}`, model: "test-model", api_key: "task-secret", parameters: { max_tokens: 1000 } }, timeout_seconds: 10, max_calls: 2 };
  task.context.project_context = { clarifications: [{ kind: "supplement", answer: "keep the debug symbols" }] };
  let questions = 0; let totalTokens = 0; const messages:Record<string,unknown>[]=[];
  try {
    await runTask(task, async (method, payload) => {
      assert.equal(JSON.stringify(payload).includes("task-secret"), false);
      if (method === "report" && payload.kind === "conversation") messages.push(JSON.parse(String(payload.payload_json)));
      if (method === "report" && payload.kind === "usage") totalTokens = JSON.parse(String(payload.payload_json)).totalTokens;
      if (method === "tool") {
        assert.equal(payload.name, "request_input");
        assert.deepEqual(JSON.parse(String(payload.arguments_json)), prompt);
        questions++;
        return { accepted: true, needs_input: true };
      }
      return { ok: true };
    }, new AbortController().signal);
    assert.equal(requests, 1); assert.equal(questions, 1);
    assert.equal(messages[0]?.kind,"system");
    assert.ok(messages.some(value=>(value.content as Record<string,unknown>)?.role==="user"));
    assert.ok(messages.some(value=>(value.content as Record<string,unknown>)?.role==="assistant"));
    assert.ok(totalTokens > 100, "resumed usage must include the previous worker's tokens");
  } finally { server.close(); server.closeAllConnections(); }
});

test("Pi previews only visible text before completion and tolerates a lost preview", async () => {
  const previews: Record<string, unknown>[] = [];
  const history: Record<string, unknown>[] = [];
  let releaseFirst!: () => void, releaseSecond!: () => void;
  const first = new Promise<void>(resolve => { releaseFirst = resolve; });
  const second = new Promise<void>(resolve => { releaseSecond = resolve; });
  const server = createServer(async (request, response) => {
    request.resume();
    response.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta: unknown, finish_reason: string | null = null) => response.write(
      `data: ${JSON.stringify({ id: "preview", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
    );
    chunk({ role: "assistant", reasoning_content: "private reasoning" });
    chunk({ content: "正在检查 task-sec" });
    await first;
    chunk({ content: "ret" });
    chunk({ content: "，准备打包。" });
    chunk({ tool_calls: [{ index: 0, id: "ask", type: "function", function: { name: "request_input", arguments: JSON.stringify({ question: "Which product?" }) } }] });
    await second;
    chunk({}, "tool_calls");
    response.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address === "object");
  const task: Task = { context: { purpose: "initial", source_manifest: manifest, goal: "Build" },
    model: { api: "openai-completions", base_url: `http://127.0.0.1:${address.port}/v1`, model: "fixture",
      api_key: "task-secret", parameters: {} }, timeout_seconds: 8, max_calls: 1 };
  const signal = new AbortController().signal;
  const rpc = planningRpc({ run_id: "run", generation: 1, uid: "pod", token: "task-secret" }, async (path, body) => {
    if (path === "/v1/tool") return { accepted: true, needs_input: true };
    if (body.kind === "conversation") history.push(body);
    if (body.kind === "preview") {
      previews.push(body.payload as Record<string, unknown>);
      if (previews.length === 1) {
        releaseFirst();
        throw new Error("preview unavailable");
      }
      releaseSecond();
    }
    return { ok: true };
  }, signal);
  try {
    await runTask(task, rpc, signal);
    const after_event = history.find(row => (row.payload as {content: { role?: string }}).content.role === "user")?.event_id;
    assert.ok(after_event);
    assert.deepEqual(previews, [{ after_event, text: "正在检查 " }, { after_event, text: "正在检查 [redacted]，准备打包。" }]);
    const complete = history.map(row => row.payload).filter(payload => JSON.stringify(payload).includes("准备打包"));
    assert.equal(complete.length, 1);
    assert.ok(!JSON.stringify(complete).includes("task-secret"));
  } finally {
    releaseFirst(); releaseSecond();
    server.close(); server.closeAllConnections();
  }
});

test("Chat Completions request fields follow explicit capabilities for any model name", async (t) => {
  const fixtures: {
    model: string; level: string;
    compat?: NonNullable<ModelConfiguration["parameters"]["compat"]>;
    thinking?: boolean; nestedThinking?: string; effort?: string; role?: string;
  }[] = [
    { model: "qwen3.8-max", level: "off" },
    { model: "qwen4-max", level: "medium" },
    { model: "arbitrary-private-model", level: "high" },
    { model: "qwen4-max", level: "medium", compat: { thinking_format: "enable_thinking" }, thinking: true },
    { model: "renamed-model", level: "off", compat: { thinking_format: "enable_thinking" }, thinking: false },
    { model: "any-model", level: "medium", compat: { thinking_format: "thinking" }, nestedThinking: "enabled" },
    { model: "any-model", level: "off", compat: { thinking_format: "thinking" }, nestedThinking: "disabled" },
    { model: "any-model", level: "medium", compat: { system_role: "system", thinking_format: "reasoning_effort", max_tokens_field: "max_completion_tokens" }, effort: "medium" },
    { model: "any-model", level: "off", compat: { system_role: "developer" }, role: "developer" },
    { model: "any-model", level: "off", compat: { thinking_format: "reasoning_effort" } },
  ];
  for (const [index,fixture] of fixtures.entries()) await t.test(`${index}: ${fixture.model} ${fixture.level}`, async () => {
    let sent: Record<string, unknown> | undefined;
    const server = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      sent = JSON.parse(body);
      response.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (delta: unknown, finish_reason: string | null = null) => response.write(`data: ${JSON.stringify({ id: "compat-test", object: "chat.completion.chunk", created: 1, model: fixture.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
      chunk({ role: "assistant", tool_calls: [{ index: 0, id: "question-1", type: "function", function: { name: "request_input", arguments: JSON.stringify({ question: "Which product?" }) } }] });
      chunk({}, "tool_calls");
      response.end("data: [DONE]\n\n");
    });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const address = server.address(); assert.ok(address && typeof address === "object");
    const task: Task = { context: { source_manifest:manifest, goal: "Build the selected product" }, model: { api: "openai-completions", base_url: `http://127.0.0.1:${address.port}/v1`, model: fixture.model, api_key: "task-secret", parameters: { thinking_level: fixture.level, ...(fixture.compat ? {compat:fixture.compat} : {}) } }, timeout_seconds: 10, max_calls: 1 };
    try {
      await runTask(task, async (method, payload) => {
        if (method === "tool") { assert.equal(payload.name, "request_input"); return { accepted: true, needs_input: true }; }
        return { ok: true };
      }, new AbortController().signal);
      assert.ok(sent);
      assert.equal(sent.model,fixture.model);
      assert.equal(sent.enable_thinking, fixture.thinking);
      assert.deepEqual(sent.thinking, fixture.nestedThinking ? {type:fixture.nestedThinking} : undefined);
      assert.equal(sent.reasoning_effort, fixture.effort);
      assert.equal((sent.messages as { role: string }[])[0]?.role, fixture.role || "system");
      const tokenField=fixture.compat?.max_tokens_field || "max_tokens";
      assert.equal(sent[tokenField],8192);
      assert.equal(sent[tokenField === "max_tokens" ? "max_completion_tokens" : "max_tokens"],undefined);
      assert.equal(sent.store,undefined);
      assert.equal(JSON.stringify(sent).includes("task-secret"), false);
    } finally { server.close(); server.closeAllConnections(); }
  });
});

test("Chat Completions does not infer second-turn fields from endpoint names", async (t) => {
  for (const endpoint of ["generic", "deepseek.com", "openrouter.ai"]) await t.test(endpoint, async () => {
    const requests: Record<string, unknown>[] = [];
    const server = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      requests.push(JSON.parse(body));
      response.writeHead(200, { "content-type": "text/event-stream" });
      const first = requests.length === 1;
      const delta = first ? { role: "assistant", content: "I will inspect this source." } : {
        role: "assistant", tool_calls: [{ index: 0, id: "question", type: "function", function: { name: "request_input", arguments: JSON.stringify({ question: "Which product?" }) } }],
      };
      for (const [value, finish] of [[delta, null], [{}, first ? "stop" : "tool_calls"]]) {
        response.write(`data: ${JSON.stringify({ id: "endpoint-test", object: "chat.completion.chunk", created: 1, model: "private-alias", choices: [{ index: 0, delta: value, finish_reason: finish }] })}\n\n`);
      }
      response.end("data: [DONE]\n\n");
    });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const address = server.address(); assert.ok(address && typeof address === "object");
    const task: Task = { context: { source_manifest: manifest, goal: "Build this product" }, model: { api: "openai-completions", base_url: `http://127.0.0.1:${address.port}/${endpoint}/v1`, model: "private-alias", api_key: "task-secret", parameters: { thinking_level: "medium", compat: { thinking_format: "reasoning_effort" } } }, timeout_seconds: 10, max_calls: 2 };
    try {
      await runTask(task, async (method) => method === "tool" ? { accepted: true, needs_input: true } : { ok: true }, new AbortController().signal);
      assert.equal(requests.length, 2);
      const next = requests[1]; assert.ok(next);
      const history = (next.messages as Record<string, unknown>[]).find(message => message.role === "assistant");
      assert.ok(history);
      assert.equal(history.reasoning_content, undefined);
      assert.equal(next.reasoning_effort, "medium");
      assert.equal(next.prompt_cache_key, undefined);
      assert.equal(next.prompt_cache_retention, undefined);
    } finally { server.close(); server.closeAllConnections(); }
  });
});

test("planning deadline interrupts an awaited rate-limit delay", async () => {
  let requests = 0;
  const server = createServer(async (request, response) => {
    for await (const _ of request) { /* consume request */ }
    requests++;
    response.writeHead(200, {"content-type": "text/event-stream"});
    const event = (name: string, data: unknown) => response.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    event("message_start", {type:"message_start", message:{id:"loop", type:"message",role:"assistant",model:"test-model",content:[],usage:{input_tokens:1,output_tokens:0}}});
    event("content_block_start", {type:"content_block_start",index:0,content_block:{type:"text",text:""}});
    event("content_block_delta", {type:"content_block_delta",index:0,delta:{type:"text_delta",text:"I will inspect the repository."}});
    event("content_block_stop", {type:"content_block_stop",index:0});
    event("message_delta", {type:"message_delta",delta:{stop_reason:"end_turn"},usage:{output_tokens:5}});
    event("message_stop", {type:"message_stop"});response.end();
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address && typeof address === "object");
  const task:Task={context:{source_manifest:manifest,goal:"Inspect and build"},model:{api:"anthropic-messages",base_url:`http://127.0.0.1:${address.port}`,model:"test-model",api_key:"test-secret",parameters:{requests_per_minute:1}},timeout_seconds:1,max_calls:20};
  const started=Date.now();
  try {
    await assert.rejects(runTask(task,async()=>({ok:true}),new AbortController().signal),/deadline/);
    assert.ok(Date.now()-started<3000,"deadline must not wait for the 60-second call throttle");
    assert.equal(requests,1);
  } finally {server.close();server.closeAllConnections();}
});

test("successful tool turns expose the remaining budget and preserve a validation correction", async () => {
  const requests: { messages: { role: string; content: unknown }[] }[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push(JSON.parse(body));
    const name = ["git_metadata", "submit_plan", "request_input"][requests.length - 1];
    const args = name === "submit_plan" ? { plan: { summary: "Candidate", recipe: { version: 1, targets: {} } } }
      : name === "request_input" ? { question: "Where is the required runtime archive?" } : {};
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const [delta, finish_reason] of [[{ role: "assistant", tool_calls: [{ index: 0, id: `budget-${requests.length}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, null], [{}, "tool_calls"]]) {
      response.write(`data: ${JSON.stringify({ id: "budget-test", object: "chat.completion.chunk", created: 1, model: "private-alias", choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    }
    response.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address === "object");
  const task: Task = { context: { source_manifest: manifest, goal: "Build the application" }, model: { api: "openai-completions", base_url: `http://127.0.0.1:${address.port}/v1`, model: "private-alias", api_key: "test-secret", parameters: {} }, timeout_seconds: 10, max_calls: 3 };
  const tools: string[] = [];
  try {
    await runTask(task, async (method, payload) => {
      if (method !== "tool") return { ok: true };
      tools.push(String(payload.name));
      if (payload.name === "submit_plan") return { error: "required targets missing" };
      assert.equal(payload.name, "request_input"); return { accepted: true, needs_input: true };
    }, new AbortController().signal);
    assert.equal(requests.length, 3);
    assert.deepEqual(tools, ["submit_plan", "request_input"]);
    assert.match(JSON.stringify(requests[0]?.messages[0]?.content), /3 model calls.*10 seconds/);
    for (const [index, remaining] of [[1, 2], [2, 1]] as const) {
      const reminder = JSON.stringify(requests[index]?.messages.findLast(message => message.role === "user")?.content);
      assert.match(reminder, new RegExp(`${remaining} model calls? remain`));
      assert.match(reminder, /submit_plan.*request_input/);
      assert.match(reminder, /evidence|validation/);
    }
    assert.match(JSON.stringify(requests[2]?.messages), /required targets missing/);
  } finally { server.close(); server.closeAllConnections(); }
});

test("budget reminders do not extend the configured call limit", async () => {
  let requests = 0;
  const server = createServer(async (request, response) => {
    for await (const _ of request) { /* consume request */ }
    requests++;
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const [delta, finish_reason] of [[{ role: "assistant", tool_calls: [{ index: 0, id: `loop-${requests}`, type: "function", function: { name: "git_metadata", arguments: "{}" } }] }, null], [{}, "tool_calls"]]) {
      response.write(`data: ${JSON.stringify({ id: "limit-test", object: "chat.completion.chunk", created: 1, model: "private-alias", choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    }
    response.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address === "object");
  const task: Task = { context: { source_manifest: manifest }, model: { api: "openai-completions", base_url: `http://127.0.0.1:${address.port}/v1`, model: "private-alias", api_key: "test-secret", parameters: {} }, timeout_seconds: 10, max_calls: 2 };
  try {
    await assert.rejects(runTask(task, async () => ({ ok: true }), new AbortController().signal), /model call limit reached/);
    assert.equal(requests, 2);
  } finally { server.close(); server.closeAllConnections(); }
});

test("Pi can submit a revision after a successful or unavailable ACP diagnosis", async (t) => {
  for (const state of ["succeeded", "unavailable"]) {
    await t.test(state, () => submitAfterDiagnostic(state));
  }
});

async function submitAfterDiagnostic(state: string) {
  const attempt_id = "db393ade-154a-4a0d-957a-3b6397069739";
  const plan = { summary: "Select the installed SDK", recipe: { version: 1, targets: {} } };
  const task_id = "8e8c3b54-8364-491d-ba41-7807d7f4eaab";
  const evidence_ids = ["node-tools"];
  const submission = state === "succeeded" ? { plan, diagnostic_evidence: { task_id, evidence_ids } } : { plan };
  const requests: Record<string, unknown>[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    requests.push(JSON.parse(body));
    const name = requests.length === 1 ? "diagnose_native_build" : "submit_plan";
    const args = requests.length === 1 ? { attempt_id, kind: "sdk" } : submission;
    const chunk = (delta: unknown, finish_reason: string | null = null) => response.write(
      `data: ${JSON.stringify({ id: "diag", object: "chat.completion.chunk", created: 1, model: "gpt-4.1", choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
    );
    response.writeHead(200, { "content-type": "text/event-stream" });
    chunk({ role: "assistant", tool_calls: [{ index: 0, id: `diag-${requests.length}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
    chunk({}, "tool_calls");
    response.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const task: Task = {
    context: { purpose: "revision", source_manifest: manifest, acp_diagnostics: [{ attempt_id, target: "macos", summary: "SDK mismatch" }] },
    model: { api: "openai-completions", base_url: `http://127.0.0.1:${address.port}/v1`, model: "gpt-4.1", api_key: "test-secret", parameters: {} },
    timeout_seconds: 60,
    max_calls: 3,
  };
  const calls: string[] = [];
  try {
    await runTask(task, async (method, payload) => {
      if (method !== "tool") return { ok: true };
      calls.push(String(payload.name));
      if (payload.name === "acp_start_diagnostic") {
        assert.equal(payload.tool_call_id, "diag-1");
        return state === "succeeded"
          ? { state, task_id, deadline_ms: Date.now() + 20_000, result: { summary: "Use SDK 15", evidence_ids, recommendations: [] } }
          : { state, reason: "node_busy" };
      }
      assert.equal(payload.name, "submit_plan");
      assert.deepEqual(JSON.parse(String(payload.arguments_json)), submission);
      return { accepted: true };
    }, new AbortController().signal);
    assert.deepEqual(calls, ["acp_start_diagnostic", "submit_plan"]);
    assert.match(JSON.stringify(requests[0]?.tools), /diagnose_native_build/);
    assert.match(JSON.stringify(requests[1]?.messages), state === "succeeded" ? /Use SDK 15/ : /node_busy/);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

test("Pi uses direct discovery and delegated native preflight in the same initial planning run", async () => {
  const directNode = "00000000-0000-0000-0000-000000000001";
  const acpNode = "00000000-0000-0000-0000-000000000002";
  const taskId = "00000000-0000-0000-0000-000000000003";
  const directDevice = { node_id: directNode, execution_path: "mcp" };
  const acpDevice = { node_id: acpNode, execution_path: "acp", acp: { preflight_supported: true, preflight_ready: true } };
  const preflight = { node_id: acpNode, target: "macos", objective: "Check the Xcode version.", probes: ["xcodebuild"] };
  const plan = { summary: "Use the measured Xcode toolchain", recipe: { version: 1, targets: {} } };
  const steps = [
    { name: "query_nodes", args: { os: "darwin" } },
    { name: "get_node", args: { node_id: directNode } },
    { name: "preflight_native_node", args: preflight },
    { name: "submit_plan", args: { plan, preflight_task_ids: [taskId] } },
  ];
  const requests: Record<string, unknown>[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    const step = steps[requests.length];
    requests.push(JSON.parse(body));
    assert.ok(step);
    response.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta: unknown, finish_reason: string | null = null) => response.write(
      `data: ${JSON.stringify({ id: "preflight", object: "chat.completion.chunk", created: 1, model: "gpt-4.1", choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
    );
    chunk({ role: "assistant", tool_calls: [{ index: 0, id: `preflight-${requests.length}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] });
    chunk({}, "tool_calls");
    response.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const task: Task = {
    context: { purpose: "initial", source_manifest: manifest, acp_preflight: { targets: ["macos"] } },
    model: { api: "openai-completions", base_url: `http://127.0.0.1:${address.port}/v1`, model: "gpt-4.1", api_key: "test-secret", parameters: {} },
    timeout_seconds: 60,
    max_calls: 5,
  };
  const calls: string[] = [];
  try {
    await runTask(task, async (method, payload) => {
      if (method !== "tool") return { ok: true };
      const name = String(payload.name);
      calls.push(name);
      const args = JSON.parse(String(payload.arguments_json));
      switch (name) {
        case "query_nodes":
          assert.deepEqual(args, { os: "darwin" });
          return { nodes: [directDevice, acpDevice] };
        case "get_node":
          assert.deepEqual(args, { node_id: directNode });
          return { nodes: [directDevice] };
        case "acp_start_preflight":
          assert.deepEqual(args, { ...preflight, source_digest: manifest.digest });
          assert.equal(payload.tool_call_id, "preflight-3");
          return { state: "succeeded", task_id: taskId, result: { summary: "Xcode 26 measured", evidence_ids: ["preflight-tools"], recommendations: [] } };
        default:
          assert.equal(name, "submit_plan");
          assert.deepEqual(args, { plan, preflight_task_ids: [taskId] });
          return { accepted: true };
      }
    }, new AbortController().signal);
    assert.deepEqual(calls, ["query_nodes", "get_node", "acp_start_preflight", "submit_plan"]);
    assert.match(JSON.stringify(requests[0]?.tools), /preflight_native_node/);
    assert.match(JSON.stringify(requests[2]?.messages), /preflight_ready/);
    assert.match(JSON.stringify(requests[3]?.messages), /Xcode 26 measured/);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test("Pi submits the appropriate evidence for each artifact verification rule", async (t) => {
  const nodeId = "00000000-0000-0000-0000-000000000001";
  const artifactId = "00000000-0000-0000-0000-000000000002";
  const taskId = "00000000-0000-0000-0000-000000000003";
  const recipeDigest = "a".repeat(64);
  const artifactCheck = { node_id: nodeId, artifact_id: artifactId, recipe: "smoke", recipe_sha256: recipeDigest };
  for (const rule of ["identity-v1", "native-smoke-v1"]) await t.test(rule, async () => {
    const native = rule === "native-smoke-v1";
    const submission = { artifact_id: artifactId, ...(native ? { task_id: taskId } : {}) };
    const steps = [
      ...(native ? [
        { name: "query_nodes", rpc: "query_nodes", args: { os: "linux", arch: "amd64" },
          reply: { nodes: [{ node_id: nodeId, acp: { artifact_smoke_ready: true, artifact_smoke_recipes: { smoke: recipeDigest } } }] } },
        { name: "verify_native_artifact", rpc: "acp_start_artifact_smoke", args: artifactCheck,
          reply: { state: "succeeded", task_id: taskId, source_trial_observation: { exit_code: 0 } } },
      ] : []),
      { name: "submit_artifact_verification", rpc: "submit_artifact_verification", args: submission, reply: { accepted: true } },
    ];
    const requests: { tools: { function: { name: string } }[]; messages: unknown[] }[] = [];
    const server = createServer(async (request, response) => {
      let body = "";
      for await (const part of request) body += part;
      const step = steps[requests.length];
      requests.push(JSON.parse(body));
      assert.ok(step);
      response.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (delta: unknown, finish_reason: string | null = null) => response.write(
        `data: ${JSON.stringify({ id: "verification", object: "chat.completion.chunk", created: 1, model: "gpt-4.1", choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
      );
      chunk({ role: "assistant", tool_calls: [{ index: 0, id: `verification-${requests.length}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] });
      chunk({}, "tool_calls");
      response.end("data: [DONE]\n\n");
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const task: Task = {
      context: { purpose: "artifact_verification", artifact: { rule, artifact_id: artifactId, os: "linux", arch: "amd64" } },
      model: { api: "openai-completions", base_url: `http://127.0.0.1:${address.port}/v1`, model: "gpt-4.1", api_key: "test-secret", parameters: {} },
      timeout_seconds: 60,
      max_calls: 5,
    };
    let toolCalls = 0;
    try {
      await runTask(task, async (method, payload) => {
        if (method !== "tool") return { ok: true };
        const step = steps[toolCalls++];
        assert.ok(step);
        assert.equal(payload.name, step.rpc);
        assert.deepEqual(JSON.parse(String(payload.arguments_json)), step.args);
        return step.reply;
      }, new AbortController().signal);
      assert.equal(toolCalls, steps.length);
      assert.deepEqual(requests[0]?.tools.map(tool => tool.function.name).sort(),
        native ? ["get_node", "query_nodes", "submit_artifact_verification", "verify_native_artifact"] : ["submit_artifact_verification"]);
      if (native) assert.match(JSON.stringify(requests.at(-1)?.messages), new RegExp(taskId));
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });
});

test("placement inference resumes and corrects prose using only placement completion tools", async () => {
  const node = "00000000-0000-0000-0000-000000000001";
  const placements = { app: { candidates: [{ node_id: node, metadata_digest: "a".repeat(64), reason: "native toolchain and available resources" }], resources: { min_available_memory_bytes: 4096 } } };
  let requests = 0;
  const reminders: string[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const sent = JSON.parse(body);
    const names = sent.tools.map((tool: { function: { name: string } }) => tool.function.name);
    assert.ok(names.includes("query_nodes") && names.includes("submit_placements"));
    const query = sent.tools.find((tool: { function: { name: string } }) => tool.function.name === "query_nodes");
    assert.equal(query.function.parameters.properties.placement_target.type, "string");
    for (const forbidden of ["submit_plan", "request_input", "read_file"]) assert.ok(!names.includes(forbidden));
    requests++;
    if (requests <= 3) reminders.push(JSON.stringify(sent.messages.findLast((message: { role: string }) => message.role === "user").content));
    response.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta: unknown, finish_reason: string | null = null) => response.write(`data: ${JSON.stringify({ id: "placement-test", object: "chat.completion.chunk", created: 1, model: "gpt-4.1", choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    if (requests === 1) {
      chunk({ role: "assistant", content: "I will find suitable replacement devices." });
      chunk({}, "stop");
      response.end("data: [DONE]\n\n");
      return;
    }
    const name = requests === 2 ? "query_nodes" : "submit_placements";
    const args = requests === 2 ? { os: "linux", tools: ["cargo"], placement_target: "app" } : { placements };
    chunk({ role: "assistant", tool_calls: [{ index: 0, id: `tool-${requests}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
    chunk({}, "tool_calls");
    response.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address === "object");
  const task: Task = { context: { purpose: "placement", placement_task: { targets: { app: { version: 1 } }, current_placements: placements } }, model: { api: "openai-completions", base_url: `http://127.0.0.1:${address.port}/v1`, model: "gpt-4.1", api_key: "test-secret", parameters: {} }, timeout_seconds: 10, max_calls: 5 };
  const calls: string[] = [];
  try {
    await runTask(task, async (method, payload) => {
      if (method !== "tool") return { ok: true };
      calls.push(String(payload.name));
      if (payload.name === "query_nodes") {
        assert.equal(JSON.parse(String(payload.arguments_json)).placement_target, "app");
        return { nodes: [{
          node_id: node, metadata_digest: "a".repeat(64), resources_fresh: true,
          placement_resources: { sample_status: "fresh", meets_requirements: true, checks: { available_memory_bytes: "satisfied" } },
        }] };
      }
      assert.equal(payload.name, "submit_placements");
      assert.deepEqual(JSON.parse(String(payload.arguments_json)), { placements });
      return { accepted: true };
    }, new AbortController().signal);
    assert.deepEqual(calls, ["query_nodes", "submit_placements"]);
    assert.equal(requests, 3);
    assert.equal(reminders.length, 3);
    assert.match(reminders[1]!, /4 model calls remain/);
    assert.match(reminders[2]!, /3 model calls remain.*Finish now/);
    for (const reminder of reminders.slice(1)) {
      assert.match(reminder, /submit_placements/);
      assert.doesNotMatch(reminder, /submit_plan\b|request_input|source read/);
    }
  } finally { server.close(); server.closeAllConnections(); }
});
