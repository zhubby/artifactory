// [INPUT]: Emissary ACP stdio、授权模型代理及单任务 MCP 工具。
// [OUTPUT]: 运行仅使用授权模型和工具的 Pi Agent。
// [POS]: Emissary 原生发行内的 Pi ACP 入口。
// [PROTOCOL]: Update this header on change, then check AGENTS.md
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { Agent } from '@earendil-works/pi-agent-core';
import { createModels, createProvider } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';

const version = '1.7.0';
const maxFrameBytes = 64 * 1024;
const maxResultBytes = 8 * 1024;
const modelUrl = process.env.ARTIFACTORY_PI_MODEL_URL;
const modelConfig = JSON.parse(process.env.ARTIFACTORY_PI_MODEL_CONFIG ?? '{}');
const token = process.env.ARTIFACTORY_PI_MODEL_TOKEN;
const mcpUrl = process.env.ARTIFACTORY_PI_MCP_URL;
const preflightProbe = process.env.ARTIFACTORY_PI_PREFLIGHT_PROBE === '1';
const providers = new Map([
  ['openai-completions', { createApi: openAICompletionsApi, path: '/chat/completions' }],
  ['openai-responses', { createApi: openAIResponsesApi, path: '/responses' }],
  ['anthropic-messages', { createApi: anthropicMessagesApi, path: '/messages' }],
]);
const toolNames = new Set(['probe_tool', 'run_source_trial', 'execute_maintenance']);

function loopback(address, path) {
  const url = new URL(address);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
      url.pathname !== path || url.username || url.password || url.search || url.hash) {
    throw new Error('invalid local endpoint');
  }
  return url.href;
}

// 所有供应商客户端和 MCP 请求只访问本会话的回环端点。
const base = modelUrl ? loopback(modelUrl, '/v1') : undefined;
const providerApi = providers.get(modelConfig.api);
const modelEndpoint = base && providerApi ? base + providerApi.path : undefined;
const mcpEndpoint = mcpUrl ? loopback(mcpUrl, '/mcp') : undefined;
const sendHttp = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input).href;
  // Anthropic SDK 以 beta 查询访问 Messages。代理使用固定的 Messages 路径。
  if (modelConfig.api === 'anthropic-messages' && modelEndpoint && url === modelEndpoint + '?beta=true') {
    const request = input instanceof Request ? new Request(modelEndpoint, input) : modelEndpoint;
    return sendHttp(request, { ...init, redirect: 'error' });
  }
  if (url !== modelEndpoint && url !== mcpEndpoint) throw new Error('network endpoint denied');
  return sendHttp(input, { ...init, redirect: 'error' });
};

function toolClient(server) {
  if (!mcpUrl || server?.type !== 'http' || server.name !== 'emissary_preflight' ||
      server.url !== mcpUrl || server.headers?.length !== 1 ||
      server.headers[0].name.toLowerCase() !== 'authorization' ||
      !/^Bearer [0-9a-f-]{36}$/.test(server.headers[0].value)) {
    throw new Error('invalid MCP server');
  }
  let counter = 0;
  return async (method, params, signal) => {
    const notification = method === 'notifications/initialized';
    const id = ++counter;
    const response = await fetch(mcpUrl, {
      method: 'POST',
      headers: {
        Authorization: server.headers[0].value,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', ...(notification ? {} : { id }), method, params }),
      signal,
    });
    if (!response.ok) throw new Error('MCP request failed');
    if (notification) return;
    const reply = await response.json();
    if (reply.jsonrpc !== '2.0' || reply.id !== id || !reply.result) {
      throw new Error('invalid MCP response');
    }
    return reply.result;
  };
}

async function discoverTools(rpc, signal) {
  if (!rpc) return [];
  const initialized = await rpc('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'emissary-pi', version },
  }, signal);
  if (initialized.protocolVersion !== '2025-03-26') throw new Error('unsupported MCP version');
  await rpc('notifications/initialized', {}, signal);
  const { tools } = await rpc('tools/list', {}, signal);
  if (!Array.isArray(tools) || tools.length !== 1 || !toolNames.has(tools[0].name)) {
    throw new Error('unexpected MCP tools');
  }
  return tools.map(({ name, description, inputSchema }) => ({
    name: 'emissary_preflight_' + name,
    label: name,
    description,
    parameters: inputSchema,
    async execute(_id, args, toolSignal) {
      const reply = await rpc('tools/call', { name, arguments: args }, toolSignal ?? signal);
      if (reply.isError) throw new Error('native tool request failed');
      return { content: reply.content, details: {} };
    },
  }));
}

async function probe(tools, signal) {
  const tool = tools[0];
  if (!tool || tool.label !== 'probe_tool') throw new Error('missing probe tool');
  const reply = await tool.execute('probe', { id: 'git' }, signal);
  const result = JSON.parse(reply.content[0].text);
  if (result.evidence_id !== 'preflight-tools' || result.probe_id !== 'git' || !result.report) {
    throw new Error('invalid probe result');
  }
  return JSON.stringify({
    summary: 'Git probe status: ' + result.report.status,
    evidence_ids: ['preflight-tools'],
    recommendations: [],
  });
}

async function runPi(prompt, tools, signal) {
  const config = modelConfig;
  if (!base || !token || !providerApi || typeof config.model !== 'string') {
    throw new Error('model unavailable');
  }
  const baseUrl = config.api === 'anthropic-messages' ? new URL(base).origin : base;
  const parameters = config.parameters ?? {};
  const compat = parameters.compat ?? {};
  const chat = config.api === 'openai-completions';
  const thinking = compat.thinking_format ?? 'none';
  const thinkingLevel = parameters.thinking_level ?? 'off';
  const provider = 'artifactory-task';
  const model = {
    id: config.model, name: config.model, api: config.api, provider, baseUrl,
    reasoning: chat ? thinking !== 'none' : thinkingLevel !== 'off',
    input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: parameters.context_window ?? 128000,
    maxTokens: parameters.max_tokens ?? 8192,
  };
  if (chat) {
    model.compat = {
      supportsDeveloperRole: false,
      supportsReasoningEffort: thinking === 'reasoning_effort',
      thinkingFormat: { enable_thinking: 'qwen', thinking: 'deepseek' }[thinking] ?? 'openai',
      maxTokensField: compat.max_tokens_field ?? 'max_tokens',
      supportsStore: false,
      requiresReasoningContentOnAssistantMessages: false,
      sendSessionAffinityHeaders: false,
      supportsLongCacheRetention: false,
      promptCacheKeyMode: 'disabled',
    };
  }
  const models = createModels();
  models.setProvider(createProvider({
    id: provider, baseUrl, models: [model], api: providerApi.createApi(),
    auth: { apiKey: { name: 'Emissary model session', resolve: async () => ({ auth: { apiKey: token } }) } },
  }));
  const agent = new Agent({
    initialState: { model, tools, thinkingLevel },
    streamFn: (selected, context, options) => models.streamSimple(selected, context, {
      ...options, apiKey: token, maxRetries: 0, cacheRetention: 'none', transport: 'sse',
      temperature: parameters.temperature,
    }),
    getApiKey: () => token,
    toolExecution: 'sequential',
  });
  const abort = () => agent.abort();
  signal.throwIfAborted();
  signal.addEventListener('abort', abort, { once: true });
  try {
    await agent.prompt(prompt);
    const message = agent.state.messages.findLast(message => message.role === 'assistant');
    if (!message || message.stopReason !== 'stop') throw new Error('model did not complete the task');
    return message.content.filter(block => block.type === 'text').map(block => block.text).join('');
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

function write(frame) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
}

let initialized = false;
let session;
let running;
let prompted = false;
async function dispatch({ id, method, params }) {
  if (method === 'session/cancel' && session && session.id === params?.sessionId) {
    running?.abort();
    return;
  }
  if (!Number.isSafeInteger(id)) return;
  try {
    let result;
    if (method === 'initialize' && !initialized && params?.protocolVersion === 1) {
      initialized = true;
      result = {
        protocolVersion: 1,
        agentInfo: { name: 'emissary-pi', version },
        agentCapabilities: { mcpCapabilities: { http: true, sse: false } },
      };
    } else if (method === 'session/new' && initialized && !session) {
      const servers = params?.mcpServers ?? [];
      if (!Array.isArray(servers) || servers.length > 1) throw new Error('invalid MCP servers');
      session = { id: randomUUID(), rpc: servers.length ? toolClient(servers[0]) : undefined };
      result = { sessionId: session.id };
    } else if (method === 'session/prompt' && session && params?.sessionId === session.id && !prompted) {
      const parts = params.prompt;
      if (!Array.isArray(parts) || parts.length === 0 ||
          !parts.every(part => part.type === 'text' && typeof part.text === 'string')) {
        throw new Error('invalid ACP prompt');
      }
      prompted = true;
      running = new AbortController();
      const { signal } = running;
      const tools = await discoverTools(session.rpc, signal);
      const output = preflightProbe
        ? await probe(tools, signal)
        : await runPi(parts.map(part => part.text).join('\n'), tools, signal);
      signal.throwIfAborted();
      if (!output || Buffer.byteLength(output) > maxResultBytes) throw new Error('invalid ACP result size');
      write({ method: 'session/update', params: {
        sessionId: session.id,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: output } },
      } });
      result = { stopReason: 'end_turn' };
    } else {
      throw new Error('unsupported ACP request');
    }
    write({ id, result });
  } catch {
    if (method === 'session/prompt' && running?.signal.aborted) {
      write({ id, result: { stopReason: 'cancelled' } });
    } else {
      write({ id, error: { code: -32603, message: 'Pi ACP request failed' } });
    }
  }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
input.on('line', line => {
  if (Buffer.byteLength(line) > maxFrameBytes) {
    input.close();
    return;
  }
  try {
    const frame = JSON.parse(line);
    if (frame?.jsonrpc === '2.0') void dispatch(frame);
  } catch {
    input.close();
  }
});
input.on('close', () => running?.abort());
