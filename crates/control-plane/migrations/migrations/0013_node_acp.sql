-- [INPUT]: 依赖租户、规划运行和原生构建身份。
-- [OUTPUT]: 保存诊断策略、工单租约和有界结果。
-- [POS]: ACP 调度与诊断审计的持久边界。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md
ALTER TABLE tenants ADD COLUMN acp_policy jsonb NOT NULL DEFAULT '{}';
ALTER TABLE projects ADD COLUMN acp_policy jsonb NOT NULL DEFAULT '{}';

CREATE TABLE acp_diagnostic_tasks (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    run_id uuid NOT NULL UNIQUE REFERENCES planning_runs(id) ON DELETE CASCADE,
    build_id uuid NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
    attempt_id uuid NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
    node_id uuid NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    startup_id uuid NOT NULL,
    control_session uuid NOT NULL,
    grant_id uuid NOT NULL,
    generation bigint NOT NULL,
    execution_uid text NOT NULL,
    request_id uuid NOT NULL,
    request_digest text NOT NULL,
    adapter_id text NOT NULL,
    source_digest text NOT NULL,
    input_digest text NOT NULL,
    input_ciphertext text,
    state text NOT NULL DEFAULT 'queued'
        CHECK (state IN ('queued','running','succeeded','unavailable','timed_out','canceled')),
    reason text,
    result jsonb CHECK (result IS NULL OR octet_length(result::text) <= 16384),
    sequence bigint NOT NULL DEFAULT 0,
    update_digest text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    started_at timestamptz,
    finished_at timestamptz,
    slot_released_at timestamptz,
    deadline_ms bigint NOT NULL,
    expires_at_ms bigint NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX acp_active_node_slot ON acp_diagnostic_tasks(node_id)
    WHERE slot_released_at IS NULL;
CREATE INDEX acp_build_history ON acp_diagnostic_tasks(build_id, created_at, id);
