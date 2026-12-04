/**
 * [INPUT]: 依赖 MCP SDK 与 Planning coordinator 的任务授权 RPC。
 * [OUTPUT]: 提供只读设备查询与失败修订的原生构建诊断。
 * [POS]: 以进程内传输连接模型和设备工具，不开放监听端口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { Rpc } from "./planning.js";
import { diagnosticExcerpts, type SourceRange, type SourceReader } from "./source-tools.js";

const diagnosticKinds = ["sdk", "compiler", "packaging", "dependencies", "architecture"];
const maxDiagnosticRanges = 4;
const maxDiagnosticLines = 40;
const maxDiagnosticInputBytes = 32 * 1024;
export const DIAGNOSTIC_FINALIZE_RESERVE_MS = 15_000;
export interface NativeDiagnostics {
  attempts: ReadonlySet<string>;
  sourceDigest: string;
  readSource: SourceReader;
  deadline: number;
  signal: AbortSignal;
}

const properties = {
  os: { type: "string", enum: ["linux", "darwin", "windows"] },
  arch: { type: "string", enum: ["amd64", "arm64"] },
  metadata: { type: "object", additionalProperties: true, maxProperties: 32 },
  tools: { type: "array", items: { type: "string" }, maxItems: 32 },
  capabilities: { type: "array", items: { type: "string" }, maxItems: 32 },
  limit: { type: "integer", minimum: 1, maximum: 100, default: 50 },
  cursor: { type: "string", format: "uuid" },
};
const definitions = [
  { name: "summarize_nodes", description: "Summarize authorized device capabilities, online status and task slots. Details are available through query_nodes and get_node.", inputSchema: { type: "object" as const, properties: {}, additionalProperties: false } },
  { name: "query_nodes", description: "Find authorized devices by native platform, metadata key/value containment and tools. Returns ordered IDs, metadata digests, fresh resource summaries and a continuation cursor; default 50, max 100.", inputSchema: { type: "object" as const, properties, additionalProperties: false } },
  { name: "get_node", description: "Read one authorized device's complete startup metadata and latest resources. Unknown or stale resources cannot satisfy placement requirements.", inputSchema: { type: "object" as const, properties: { node_id: { type: "string", format: "uuid" } }, required: ["node_id"], additionalProperties: false } },
];
const diagnose = {
  name: "diagnose_native_build",
  description: "Request advisory diagnosis from the device that ran a listed failed native attempt. Optionally share up to four exact ranges from the pinned checkout, each at most 40 lines. Continue with read_logs and local source tools when diagnosis is unavailable.",
  inputSchema: {
    type: "object" as const,
    required: ["attempt_id", "kind"],
    additionalProperties: false,
    properties: {
      attempt_id: { type: "string", format: "uuid" },
      kind: { type: "string", enum: diagnosticKinds },
      source_ranges: {
        type: "array",
        maxItems: maxDiagnosticRanges,
        items: {
          type: "object",
          required: ["path", "first_line", "last_line"],
          additionalProperties: false,
          properties: {
            path: { type: "string", minLength: 1 },
            first_line: { type: "integer", minimum: 1 },
            last_line: { type: "integer", minimum: 1 },
          },
        },
      },
    },
  },
};

function sourceRange(value: unknown): value is SourceRange {
  if (!value || typeof value !== "object") return false;
  const { path, first_line: first, last_line: last } = value as Partial<SourceRange>;
  return Object.keys(value).length === 3
    && typeof path === "string" && path.length > 0
    && typeof first === "number" && Number.isSafeInteger(first) && first > 0
    && typeof last === "number" && Number.isSafeInteger(last) && last >= first
    && last <= 0xffff_ffff && last - first < maxDiagnosticLines;
}

async function runDiagnostic(
  rpc: Rpc,
  diagnostics: NativeDiagnostics,
  args: Record<string, unknown>,
  toolCallId: unknown,
  signal: AbortSignal,
) {
  const { attempt_id, kind, source_ranges = [] } = args;
  if (Object.keys(args).some(key => !["attempt_id", "kind", "source_ranges"].includes(key))
    || typeof attempt_id !== "string" || !diagnostics.attempts.has(attempt_id)
    || typeof kind !== "string" || !diagnosticKinds.includes(kind)
    || !Array.isArray(source_ranges) || source_ranges.length > maxDiagnosticRanges
    || !source_ranges.every(sourceRange)) {
    throw new Error("diagnostic arguments rejected");
  }
  const deadline = diagnostics.deadline - DIAGNOSTIC_FINALIZE_RESERVE_MS;
  if (deadline <= Date.now()) return { state: "unavailable", reason: "insufficient_budget" };
  const excerpts = await diagnosticExcerpts(diagnostics.readSource, source_ranges);
  const input = JSON.stringify({
    attempt_id, kind, source_ranges, source_digest: diagnostics.sourceDigest, excerpts,
  });
  if (Buffer.byteLength(input) > maxDiagnosticInputBytes) throw new Error("diagnostic input exceeds limit");
  return rpc("tool", {
    name: "acp_start_diagnostic", arguments_json: input,
    tool_call_id: typeof toolCallId === "string" ? toolCallId : undefined,
    deadline_ms: deadline,
  }, AbortSignal.any([diagnostics.signal, signal]));
}

/** A real SDK MCP session scoped to one authenticated planning task, without a network listener. */
export async function connectNodeMcp(rpc: Rpc, diagnostics?: NativeDiagnostics) {
  const toolsForTask = diagnostics ? [...definitions, diagnose] : definitions;
  const server = new Server({ name: "artifactory-nodes", version: "1.0.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: toolsForTask }));
  server.setRequestHandler(CallToolRequestSchema, async (request, { signal }) => {
    const { name, arguments: args = {}, _meta } = request.params;
    if (!toolsForTask.some(tool => tool.name === name)) return { content: [{ type: "text", text: "tool not permitted" }], isError: true };
    try {
      const input = JSON.stringify(args);
      if (Buffer.byteLength(input) > 16 * 1024) throw new Error("node filter exceeds limit");
      const result = name === diagnose.name && diagnostics
        ? await runDiagnostic(rpc, diagnostics, args, _meta?.["artifactory/tool-call-id"], signal)
        : await rpc("tool", { name, arguments_json: input });
      const text = JSON.stringify(result);
      if (Buffer.byteLength(text) > 128 * 1024) throw new Error("node response exceeds limit");
      return {
        content: [{ type: "text", text }],
        isError: !!result.error,
        ...(name === diagnose.name ? { structuredContent: result } : {}),
      };
    } catch {
      const text = name === diagnose.name ? "native build diagnostic unavailable" : "authorized node query unavailable";
      return { content: [{ type: "text", text }], isError: true };
    }
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "artifactory-planning-worker", version: "1.0.0" });
  await server.connect(serverTransport);
  try {
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    return { client, tools, close: async () => { await client.close(); await server.close(); } };
  } catch (error) { await server.close(); throw error; }
}
