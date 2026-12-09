/**
 * [INPUT]: 依赖 MCP SDK 与 Planning coordinator 的任务授权 RPC。
 * [OUTPUT]: 提供设备查询及诊断、预检、试跑、排队恢复和制品核验委派。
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
const maxPreflightObjectiveBytes = 2048;
const maxPreflightProbes = 4;
export const DIAGNOSTIC_FINALIZE_RESERVE_MS = 15_000;
export interface NativeDiagnostics {
  attempts: ReadonlySet<string>;
  sourceDigest: string;
  readSource: SourceReader;
  deadline: number;
  signal: AbortSignal;
}

export interface NativePreflight {
  targets: ReadonlySet<string>;
  sourceDigest: string;
  deadline: number;
  signal: AbortSignal;
}

export const nativePreflightTool = "preflight_native_node";
export const nativeTrialTool = "trial_native_source";
export const nativeMaintenanceTool = "recover_native_node";
export const nativeArtifactTool = "verify_native_artifact";

export interface NativeActions {
  trial?: { targets: ReadonlySet<string>; attempts: ReadonlyMap<string, string>; sourceDigest: string };
  maintenance?: ReadonlySet<string>;
  artifactId?: string;
  deadline: number;
  signal: AbortSignal;
}

const uuid = { type: "string", format: "uuid" };
const recipeFields = {
  recipe: { type: "string" },
  recipe_sha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
};
const nodeAndTarget = { node_id: uuid, target: { type: "string" } };
const trialTool = {
  name: nativeTrialTool,
  description: "Run an advertised native source trial recipe on pinned source. In a revision, supply the listed failed attempt, complete candidate plan and one build step matching the registered recipe.",
  inputSchema: {
    type: "object" as const, additionalProperties: false,
    required: ["node_id", "target", "recipe", "recipe_sha256"],
    properties: {
      ...nodeAndTarget, ...recipeFields,
      revision: { type: "object", additionalProperties: false,
        required: ["attempt_id", "candidate_plan", "step"], properties: {
          attempt_id: { type: "string", format: "uuid" }, candidate_plan: { type: "object" }, step: { type: "string" },
        },
      },
    },
  },
};
const artifactTool = {
  name: nativeArtifactTool,
  description: "Delegate a check of the supplied candidate artifact to an authorized native device. Use a recipe and digest from the device's acp.artifact_smoke_recipes.",
  inputSchema: {
    type: "object" as const,
    additionalProperties: false,
    required: ["node_id", "recipe", "recipe_sha256", "artifact_id"],
    properties: { node_id: uuid, ...recipeFields, artifact_id: uuid },
  },
};
const maintenanceTool = {
  name: nativeMaintenanceTool,
  description: "Delegate one typed action from the selected device's acp.maintenance_actions for a queued placement target. Re-query the target's resources after completion.",
  inputSchema: {
    type: "object" as const, additionalProperties: false, required: ["node_id", "target", "action"],
    properties: { ...nodeAndTarget, action: { type: "object", additionalProperties: false,
      required: ["kind", "id"], properties: {
        kind: { type: "string", enum: ["reclaim_cache", "prepare_dependency"] }, id: { type: "string" },
        project_id: { type: "string", format: "uuid" }, version: { type: "string" }, sha256: { type: "string" },
      },
    } },
  },
};

function runAction(rpc: Rpc, scope: NativeActions, name: string, args: Record<string, unknown>, toolCallId: unknown, signal: AbortSignal) {
  const { node_id, target } = args;
  if (typeof node_id !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(node_id)) {
    throw new Error("invalid native action node");
  }
  let input = args;
  let tool: string;
  if (name === nativeArtifactTool) {
    const { artifact_id, recipe, recipe_sha256 } = args;
    if (!scope.artifactId || artifact_id !== scope.artifactId || Object.keys(args).length !== 4
      || typeof recipe !== "string"
      || typeof recipe_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(recipe_sha256)) {
      throw new Error("artifact check outside verification run");
    }
    tool = "acp_start_artifact_smoke";
  } else if (typeof target !== "string") {
    throw new Error("invalid native action target");
  } else if (name === nativeTrialTool) {
    const trial = scope.trial;
    const revision = args.revision as { attempt_id?: string } | undefined;
    if (!trial?.targets.has(target) || (trial.attempts.size
      ? typeof revision?.attempt_id !== "string" || trial.attempts.get(revision.attempt_id) !== target
      : args.revision !== undefined)) throw new Error("trial target outside planning run");
    input = { ...args, source_digest: trial.sourceDigest };
    tool = "acp_start_source_trial";
  } else {
    if (!scope.maintenance?.has(target)) throw new Error("maintenance target outside placement round");
    tool = "acp_start_maintenance";
  }
  const deadline = scope.deadline - DIAGNOSTIC_FINALIZE_RESERVE_MS;
  if (deadline <= Date.now()) return { state: "unavailable", reason: "insufficient_budget" };
  return rpc("tool", {
    name: tool,
    arguments_json: JSON.stringify(input), deadline_ms: deadline,
    tool_call_id: typeof toolCallId === "string" ? toolCallId : undefined,
  }, AbortSignal.any([scope.signal, signal]));
}

const properties = {
  os: { type: "string", enum: ["linux", "darwin", "windows", "android"] },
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

const preflight = {
  name: nativePreflightTool,
  description: "Delegate read-only toolchain preflight to an authorized native device with acp-preflight-v1. Use query_nodes to discover devices, and check its ACP readiness before delegating. Use a listed native target and specific tool IDs. The returned assessment is advisory.",
  inputSchema: {
    type: "object" as const,
    required: ["node_id", "target", "objective", "probes"],
    additionalProperties: false,
    properties: {
      node_id: { type: "string", format: "uuid" },
      target: { type: "string", minLength: 1 },
      objective: { type: "string", minLength: 1, maxLength: maxPreflightObjectiveBytes },
      probes: { type: "array", items: { type: "string", minLength: 1 }, minItems: 1, maxItems: maxPreflightProbes, uniqueItems: true },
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

function runPreflight(
  rpc: Rpc,
  scope: NativePreflight,
  args: Record<string, unknown>,
  toolCallId: unknown,
  signal: AbortSignal,
) {
  const { node_id, target, objective, probes } = args;
  if (Object.keys(args).some(key => !preflight.inputSchema.required.includes(key))
    || typeof node_id !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(node_id)
    || typeof target !== "string" || !scope.targets.has(target)
    || typeof objective !== "string" || !objective.trim() || Buffer.byteLength(objective) > maxPreflightObjectiveBytes
    || !Array.isArray(probes) || !probes.length || probes.length > maxPreflightProbes
    || !probes.every(probe => typeof probe === "string" && probe.length > 0)
    || new Set(probes).size !== probes.length) {
    throw new Error("preflight arguments rejected");
  }
  const deadline = scope.deadline - DIAGNOSTIC_FINALIZE_RESERVE_MS;
  if (deadline <= Date.now()) return { state: "unavailable", reason: "insufficient_budget" };
  return rpc("tool", {
    name: "acp_start_preflight",
    arguments_json: JSON.stringify({ node_id, target, objective, probes, source_digest: scope.sourceDigest }),
    tool_call_id: typeof toolCallId === "string" ? toolCallId : undefined,
    deadline_ms: deadline,
  }, AbortSignal.any([scope.signal, signal]));
}

/** A real SDK MCP session scoped to one authenticated planning task, without a network listener. */
export async function connectNodeMcp(rpc: Rpc, diagnostics?: NativeDiagnostics, preflightScope?: NativePreflight, placement = false, actions?: NativeActions) {
  const nodeTools = definitions.map(tool => {
    if (!placement || tool.name === "summarize_nodes") return tool;
    return {
      ...tool,
      inputSchema: {
        ...tool.inputSchema,
        properties: {
          ...tool.inputSchema.properties,
          placement_target: { type: "string", description: "Target key from placement_task.targets. Returns each node's status against the target's frozen resource thresholds." },
        },
      },
    };
  });
  const toolsForTask = actions?.artifactId
    ? [...nodeTools.filter(tool => tool.name !== "summarize_nodes"), artifactTool]
    : [...nodeTools, ...(diagnostics ? [diagnose] : []), ...(preflightScope ? [preflight] : []),
      ...(actions?.trial ? [trialTool] : []), ...(actions?.maintenance?.size ? [maintenanceTool] : [])];
  const server = new Server({ name: "artifactory-nodes", version: "1.0.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: toolsForTask }));
  server.setRequestHandler(CallToolRequestSchema, async (request, { signal }) => {
    const { name, arguments: args = {}, _meta } = request.params;
    if (!toolsForTask.some(tool => tool.name === name)) return { content: [{ type: "text", text: "tool not permitted" }], isError: true };
    const toolCallId = _meta?.["artifactory/tool-call-id"];
    const nativeAction = [nativeTrialTool, nativeMaintenanceTool, nativeArtifactTool].includes(name);
    const delegated = nativeAction || name === diagnose.name || name === preflight.name;
    try {
      const input = JSON.stringify(args);
      if (Buffer.byteLength(input) > 16 * 1024) throw new Error("node filter exceeds limit");
      let result: Record<string, unknown>;
      if (name === diagnose.name && diagnostics) {
        result = await runDiagnostic(rpc, diagnostics, args, toolCallId, signal);
      } else if (name === preflight.name && preflightScope) {
        result = await runPreflight(rpc, preflightScope, args, toolCallId, signal);
      } else if (nativeAction && actions) {
        result = await runAction(rpc, actions, name, args, toolCallId, signal);
      } else {
        result = await rpc("tool", { name, arguments_json: input });
      }
      const text = JSON.stringify(result);
      if (Buffer.byteLength(text) > 128 * 1024) throw new Error("node response exceeds limit");
      return {
        content: [{ type: "text", text }],
        isError: !!result.error,
        ...(delegated ? { structuredContent: result } : {}),
      };
    } catch {
      const text = name === diagnose.name
        ? "native build diagnostic unavailable"
        : name === preflight.name
          ? "native node preflight unavailable"
          : name === nativeArtifactTool ? "native artifact check unavailable" : "authorized node query unavailable";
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
