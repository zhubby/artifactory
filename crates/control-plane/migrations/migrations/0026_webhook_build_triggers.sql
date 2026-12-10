-- [INPUT]: 依赖租户、项目和 Release/Build 外键。
-- [OUTPUT]: 保存项目配置、限额事件、租约和触发结果。
-- [POS]: 入站事件提交后返回回执，保留业务幂等身份。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md
CREATE TABLE project_build_triggers (
    project_id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    endpoint_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    provider text NOT NULL CHECK (provider IN ('github','gitlab','generic')),
    repository_url text NOT NULL,
    repository_id text,
    enabled boolean NOT NULL DEFAULT false,
    secret_ciphertext text NOT NULL,
    secret_version bigint NOT NULL DEFAULT 1 CHECK (secret_version > 0),
    binding_generation bigint NOT NULL DEFAULT 1,
    authorization_generation bigint NOT NULL DEFAULT 1,
    config jsonb NOT NULL DEFAULT '{"rules":[]}'::jsonb CHECK (jsonb_typeof(config)='object'),
    updated_by uuid NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (tenant_id,project_id) REFERENCES projects(tenant_id,id) ON DELETE CASCADE,
    FOREIGN KEY (updated_by) REFERENCES users(id)
);

CREATE TABLE webhook_deliveries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    endpoint_id uuid NOT NULL,
    project_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    provider text NOT NULL CHECK (provider IN ('github','gitlab','generic')),
    delivery_key text NOT NULL CHECK (octet_length(delivery_key) BETWEEN 1 AND 255),
    payload_digest text NOT NULL CHECK (payload_digest ~ '^[0-9a-f]{64}$'),
    payload_ciphertext text NOT NULL,
    payload_bytes integer NOT NULL CHECK (payload_bytes BETWEEN 0 AND 524288),
    retained_bytes integer NOT NULL CHECK (retained_bytes BETWEEN 0 AND 2097152),
    config_revision bigint NOT NULL,
    binding_generation bigint NOT NULL,
    authorization_generation bigint NOT NULL,
    config_snapshot jsonb NOT NULL,
    headers jsonb NOT NULL DEFAULT '{}'::jsonb,
    event jsonb,
    results jsonb NOT NULL DEFAULT '[]'::jsonb,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','processing','completed','failed')),
    reason text,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    generation bigint NOT NULL DEFAULT 0,
    lease_expires_at timestamptz,
    received_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    UNIQUE(endpoint_id,delivery_key),
    FOREIGN KEY (tenant_id,project_id) REFERENCES projects(tenant_id,id) ON DELETE CASCADE
);
CREATE INDEX webhook_deliveries_pending ON webhook_deliveries(received_at,id)
    WHERE status IN ('queued','processing');
CREATE INDEX webhook_deliveries_endpoint_history ON webhook_deliveries(endpoint_id,received_at);
CREATE INDEX webhook_deliveries_project_history ON webhook_deliveries(project_id,received_at DESC,id DESC);
CREATE INDEX webhook_deliveries_expired ON webhook_deliveries(completed_at,id)
    WHERE status IN ('completed','failed');

CREATE TABLE build_trigger_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    delivery_id uuid REFERENCES webhook_deliveries(id) ON DELETE SET NULL,
    rule_id uuid NOT NULL,
    project_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    provider text NOT NULL,
    repository_id text NOT NULL,
    event_key text NOT NULL,
    rule_revision bigint NOT NULL,
    status text NOT NULL CHECK (status IN ('matched','skipped','failed','succeeded')),
    reason text,
    release_id uuid,
    build_id uuid,
    version text,
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (tenant_id,project_id) REFERENCES projects(tenant_id,id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id,project_id,release_id) REFERENCES releases(tenant_id,project_id,id),
    FOREIGN KEY (build_id) REFERENCES builds(id)
);
CREATE INDEX build_trigger_runs_delivery ON build_trigger_runs(delivery_id,created_at,id);
CREATE UNIQUE INDEX build_trigger_success_identity ON build_trigger_runs(project_id,provider,repository_id,event_key,rule_id) WHERE status='succeeded';

CREATE TABLE build_trigger_rule_revisions (
    project_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    revision bigint NOT NULL,
    config jsonb NOT NULL,
    actor_id uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(project_id,revision),
    FOREIGN KEY (tenant_id,project_id) REFERENCES projects(tenant_id,id) ON DELETE CASCADE
);
