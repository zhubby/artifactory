/**
 * [INPUT]: 依赖 MCP SDK、Planning coordinator HTTP 和任务租约。
 * [OUTPUT]: 验证节点工具范围、诊断重试与过期身份拒绝。
 * [POS]: Worker 节点查询的真实协议回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { connectNodeMcp } from "./node-mcp.js";
import { httpPost, planningRpc } from "./transport/planning.js";

test("real MCP initialization, discovery and calls delegate only to the bound task RPC", async () => {
  const calls: unknown[] = [];
  const session = await connectNodeMcp(async (method, payload) => { calls.push([method, payload]); return { nodes: [{ node_id: "authorized" }] }; });
  try {
    assert.equal(session.client.getServerVersion()?.name, "artifactory-nodes");
    assert.deepEqual(session.tools.map(t => t.name), ["summarize_nodes", "query_nodes", "get_node"]);
    const reply = await session.client.callTool({ name: "query_nodes", arguments: { os: "linux", limit: 50 } });
    assert.equal(reply.isError, false);
    assert.deepEqual(calls, [["tool", { name: "query_nodes", arguments_json: '{"os":"linux","limit":50}' }]]);
    const denied = await session.client.callTool({ name: "sql", arguments: {} });
    assert.equal(denied.isError, true);
    assert.equal(calls.length, 1);
  } finally { await session.close(); }
});

test("same MCP session works over HTTP Planning coordinator lease transport and rejects fenced leases", async () => {
  const lease = { run_id: "run", generation: 2, uid: "worker", token: "private" };
  const abort = new AbortController();
  let queries = 0;
  const server = createServer(async (request, response) => {
    let input = "";
    for await (const chunk of request) input += chunk;
    const body = JSON.parse(input);
    assert.equal(request.url, "/v1/tool");
    if (JSON.stringify(body.lease) !== JSON.stringify(lease)) {
      response.writeHead(401); response.end(); return;
    }
    queries++;
    assert.equal(body.name, "get_node");
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ nodes: [] }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const post = httpPost(`http://127.0.0.1:${address.port}`, abort.signal);
  const rpc = planningRpc(lease, post, abort.signal);
  const session = await connectNodeMcp(rpc);
  try {
    const result = await session.client.callTool({ name: "get_node", arguments: { node_id: "00000000-0000-0000-0000-000000000001" } });
    assert.equal(result.isError, false);
    const fenced = await connectNodeMcp(planningRpc({ ...lease, generation: 1 }, post, abort.signal));
    try {
      const rejected = await fenced.client.callTool({ name: "get_node", arguments: { node_id: "00000000-0000-0000-0000-000000000001" } });
      assert.equal(rejected.isError, true);
      assert.equal(queries, 1);
    } finally { await fenced.close(); }
  } finally { await session.close(); server.close(); server.closeAllConnections(); }
});

test("MCP enforces argument and response byte budgets", async () => {
  let calls = 0;
  const session = await connectNodeMcp(async () => { calls++; return { nodes: ["x".repeat(128 * 1024)] }; });
  try {
    const input = await session.client.callTool({ name: "query_nodes", arguments: { metadata: { "custom.large": "x".repeat(16 * 1024) } } });
    assert.equal(input.isError, true);
    assert.equal(calls, 0);
    const output = await session.client.callTool({ name: "query_nodes", arguments: {} });
    assert.equal(output.isError, true);
    assert.equal(calls, 1);
    assert.ok(Buffer.byteLength(JSON.stringify(output)) < 128 * 1024);
  } finally { await session.close(); }
});


const attemptId = "db393ade-154a-4a0d-957a-3b6397069739";
const taskId = "8e8c3b54-8364-491d-ba41-7807d7f4eaab";
const diagnosticArguments = { attempt_id: attemptId, kind: "sdk" };
const testLease = { run_id: "run", generation: 2, uid: "worker", token: "private" };

test("MCP scopes diagnostic attempts and sends only pinned source ranges", async () => {
  const calls: Record<string, unknown>[] = [];
  const reads: Record<string, unknown>[] = [];
  const result = { state: "unavailable", reason: "node_busy" };
  const session = await connectNodeMcp(async (_method, payload) => {
    calls.push(payload);
    return result;
  }, {
    attempts: new Set([attemptId]),
    sourceDigest: "a".repeat(64),
    readSource: async (name: string, args: Record<string, unknown>) => {
      assert.equal(name, "read_file");
      reads.push(args);
      return { content: "sdk = 14\nsdk = 15\n", total_lines: 5 };
    },
    deadline: Date.now() + 80_000,
    signal: new AbortController().signal,
  });
  try {
    assert.ok(session.tools.some(tool => tool.name === "diagnose_native_build"));
    const ranges = [{ path: "build.toml", first_line: 3, last_line: 4 }];
    for (const input of [
      { ...diagnosticArguments, attempt_id: taskId },
      { ...diagnosticArguments, source_ranges: [{ ...ranges[0], last_line: 50 }] },
      { ...diagnosticArguments, source_digest: "model-selected" },
    ]) {
      const reply = await session.client.callTool({ name: "diagnose_native_build", arguments: input });
      assert.equal(reply.isError, true);
    }
    assert.equal(calls.length, 0);
    assert.equal(reads.length, 0);
    const reply = await session.client.callTool({
      name: "diagnose_native_build",
      arguments: { ...diagnosticArguments, source_ranges: ranges },
      _meta: { "artifactory/tool-call-id": "test-call-1" },
    });
    assert.equal(reply.isError, false);
    assert.deepEqual(reply.structuredContent, result);
    assert.deepEqual(reads, [{ path: "build.toml", offset: 2, limit: 2 }]);
    assert.equal(calls[0]?.name, "acp_start_diagnostic");
    assert.equal(calls[0]?.tool_call_id, "test-call-1");
    assert.deepEqual(JSON.parse(String(calls[0]?.arguments_json)), {
      ...diagnosticArguments,
      source_ranges: ranges,
      source_digest: "a".repeat(64),
      excerpts: [{ id: "source-1", text: "build.toml:3-4\nsdk = 14\nsdk = 15\n" }],
    });
  } finally { await session.close(); }
});

test("diagnostic polling retries the same start request and leaves proposal polling independent", async () => {
  const starts: Record<string, unknown>[] = [];
  const paths: string[] = [];
  const status = { task_id: taskId, deadline_ms: Date.now() + 5_000 };
  const result = { summary: "SDK version mismatch", evidence_ids: ["log-1"], recommendations: ["Use the installed SDK"] };
  let gets = 0;
  const rpc = planningRpc(testLease, async (path, body) => {
    paths.push(path);
    if (body.name === "acp_start_diagnostic") {
      starts.push(body);
      if (starts.length === 1) throw new Error("dropped start response");
      return { ...status, state: "queued" };
    }
    if (body.name === "acp_get_diagnostic") {
      assert.deepEqual(body.arguments, { task_id: taskId });
      return ++gets === 1 ? { ...status, state: "running" } : { ...status, state: "succeeded", result };
    }
    assert.equal(body.name, "submit_plan");
    return { accepted: true };
  }, new AbortController().signal);
  assert.deepEqual(await rpc("tool", { name: "acp_start_diagnostic", arguments_json: JSON.stringify(diagnosticArguments), tool_call_id: "pi-diagnosis-1", deadline_ms: Date.now() + 5_000 }), { ...status, state: "succeeded", result });
  assert.equal(starts.length, 2);
  assert.equal(new Set(starts.map(request => request.request_id)).size, 1);
  assert.equal(starts[1]?.tool_call_id, "pi-diagnosis-1");
  assert.deepEqual(await rpc("tool", { name: "submit_plan" }), { accepted: true });
  assert.ok(paths.every(path => path === "/v1/tool"));
});

test("a canceled or expired diagnostic does not issue another request", async () => {
  const controller = new AbortController();
  let requests = 0;
  const rpc = planningRpc(testLease, async () => {
    requests++;
    setTimeout(() => controller.abort(), 10);
    return { task_id: taskId, state: "running", deadline_ms: Date.now() + 5_000 };
  }, controller.signal);
  const payload = { name: "acp_start_diagnostic", arguments_json: JSON.stringify(diagnosticArguments) };
  assert.deepEqual(await rpc("tool", { ...payload, deadline_ms: Date.now() - 1 }), { state: "unavailable", reason: "insufficient_budget" });
  assert.equal(requests, 0);
  assert.deepEqual(await rpc("tool", { ...payload, deadline_ms: Date.now() + 5_000 }), { state: "canceled" });
  assert.equal(requests, 1);
});

test("a fenced diagnostic poll returns unavailability to Pi", async () => {
  let requests = 0;
  const rpc = planningRpc(testLease, async () => {
    if (++requests === 1) return { task_id: taskId, state: "running", deadline_ms: Date.now() + 5_000 };
    return { state: "unavailable", reason: "planning_grant_expired" };
  }, new AbortController().signal);
  const result = await rpc("tool", {
    name: "acp_start_diagnostic",
    arguments_json: JSON.stringify(diagnosticArguments),
    deadline_ms: Date.now() + 5_000,
  });
  assert.deepEqual(result, { state: "unavailable", reason: "planning_grant_expired" });
  assert.equal(requests, 2);
});
