/**
 * [INPUT]: 依赖控制平面模型配置、目标契约和对话分页响应。
 * [OUTPUT]: 提供包含镜像构建模式的规划目标、计划版本、运行记录、提问、正式消息和临时正文类型。
 * [POS]: types.ts 汇出此处类型。构建快照只引用当前问题。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export interface Clarification {
  question: string;
  run_id?: string;
  choices?: string[];
}

export type ApplicationPlatform = "macos" | "ios" | "android" | "linux" | "windows";
export interface TargetPlatform {
  os: string;
  arch: string;
  application_platform: ApplicationPlatform | null;
}

export interface ModelProfile {
  id: string;
  name: string;
  api: string;
  base_url: string;
  model: string;
  has_key: boolean;
  enabled: boolean;
  is_default: boolean;
  max_calls: number;
  timeout_seconds: number;
  revision: number;
  parameters: {
    context_window?: number;
    max_tokens?: number;
    thinking_level?: string;
    temperature?: number;
    requests_per_minute?: number;
    compat?: {
      system_role?: "system" | "developer";
      thinking_format?: "none" | "reasoning_effort" | "enable_thinking" | "thinking";
      max_tokens_field?: "max_tokens" | "max_completion_tokens";
    };
  };
}
export type ImageBuildMode = "distributed" | "single_node";
export interface ImageSpec {
  name: string;
  platforms: string[];
  build_mode?: ImageBuildMode;
  context?: string;
  dockerfile?: string;
  pool?: string;
  allow_emulation?: boolean;
  build_args?: Record<string, string>;
  secrets?: Record<string, string>;
  pull_credentials?: string[];
  tags?: string[];
}
export interface RecipeStep {
  name: string;
  phase: string;
  run: string;
  shell?: string | null;
  timeout_seconds?: number;
}
export interface RecipeTarget extends TargetPlatform {
  executor?: "native" | "buildkit";
  image?: ImageSpec | null;
  timeout_seconds?: number;
  steps: RecipeStep[];
  artifacts?: string[];
  signing_profiles?: string[];
  signing_outputs?: { path: string; bundle?: string | null }[];
  labels?: Record<string, string>;
  capabilities?: string[];
}
export interface PlanRevision {
  id: string;
  revision: number;
  sha256: string;
  created_at: string;
  contents: {
    summary: string;
    evidence: { path: string; reason: string }[];
    scripts: { name: string; content: string }[];
    recipe: {
      version?: number;
      parameters?: Record<string, string>;
      release?: { enabled: boolean };
      targets: Record<string, RecipeTarget>;
    };
  };
}
export interface SourcePreparation {
  run_id: string;
  generation?: number;
  pod_uid?: string;
  pod_name?: string;
  current_stage?: string;
  current_state?: "started" | "completed";
  ready_at?: string;
  started_at?: string;
  updated_at?: string;
  diagnostic?: { stage: string; code: string };
  events?: {
    execution: { generation: number; uid: string; name: string };
    progress: { sequence: number; stage: string; state: "started" | "completed" };
    created_at: string;
  }[];
}
export interface PlanningHistory {
  plans: PlanRevision[];
  runs: {
    id: string;
    state: string;
    purpose: string;
    calls: number;
    error: string | null;
    usage: { totalTokens?: number; cost?: number };
    runtime?: {
      status: string;
      generation: number;
      calls: number;
      usage: { totalTokens?: number; cost?: number };
      preparation?: SourcePreparation;
    };
    runtime_unavailable?: boolean;
  }[];
  events: {
    id: number;
    kind: string;
    payload: Record<string, unknown>;
    created_at: string;
  }[];
}

export interface PlanningConversation {
 run_id:string; generation:number; pod_uid:string; status:string; model:string;
 purpose?:string;
 source_digest:string|null; started_at:string; ended_at:string|null;
}
export interface ConversationMessage {sequence:number;kind:string;payload:Record<string,unknown>;created_at:string}
export interface ConversationPage {
  messages: ConversationMessage[];
  next_cursor: number | null;
  preview?: { text: string; revision: number };
}
