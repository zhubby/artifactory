/**
 * [INPUT]: 依赖项目构建目标合同。
 * [OUTPUT]: 定义项目触发配置、规则、预览和事件结果。
 * [POS]: 项目设置与事件记录共用的 API 合同。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { BuildTarget } from "@/lib/types";

export type TriggerProvider = "github" | "gitlab" | "generic";
export type TriggerEvent = "push" | "pr" | "tag" | "release";
export type TriggerConditions = {
  branches?: string[];
  exclude_branches?: string[];
  source_branches?: string[];
  target_branches?: string[];
  tags?: string[];
  exclude_tags?: string[];
  paths?: string[];
  exclude_paths?: string[];
  labels_any?: string[];
  labels_all?: string[];
  exclude_labels?: string[];
  source_repositories?: string[];
  draft?: boolean;
  merged?: boolean;
  prerelease?: boolean;
};
export type TriggerRule = {
  id: string;
  name: string;
  enabled: boolean;
  event: TriggerEvent;
  actions: string[];
  conditions: TriggerConditions;
  version: { mode: "fixed" | "event" | "template"; value: string; prefix?: string };
  build: {
    ref: string;
    goal: string;
    target_requirements: BuildTarget[];
    targets: string[];
    parameters: Record<string, unknown>;
  };
};
export type TriggerEndpoint = {
  id: string;
  provider: TriggerProvider;
  repository_url: string;
  repository_id: string | null;
  enabled: boolean;
  secret_configured: boolean;
  url: string;
};
export type BuildTriggerSettings = {
  revision: number;
  endpoint: TriggerEndpoint | null;
  rules: TriggerRule[];
};
export type BuildTriggerInput = {
  revision: number;
  endpoint: {
    provider: TriggerProvider;
    repository_url: string;
    repository_id?: string;
    enabled: boolean;
    secret?: string;
  };
  rules: TriggerRule[];
};
export type WebhookEvent = {
  id: string;
  event: string;
  action: string;
  status: string;
  reason: string | null;
  received_at: string;
  runs: {
    id?: string;
    rule_id: string;
    rule_name: string;
    status: string;
    reason: string | null;
    version: string | null;
    release_id: string | null;
    build_id: string | null;
  }[];
};
export type TriggerPreviewOutcome = {
  rule_id: string;
  matched: boolean;
  reason: string;
  version?: string | null;
  reference?: string | null;
  version_action?: "create" | "reuse" | null;
};
