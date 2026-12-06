-- [INPUT]: 依赖持久 ACP 工单和原生构建目标。
-- [OUTPUT]: 为预检工单保存目标与结构化工具观测。
-- [POS]: 诊断和预检共用设备容量围栏。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md
ALTER TABLE acp_diagnostic_tasks
    ALTER COLUMN attempt_id DROP NOT NULL,
    DROP CONSTRAINT acp_diagnostic_tasks_run_id_key,
    ADD COLUMN preflight_target text,
    ADD COLUMN preflight_observation jsonb,
    ADD CONSTRAINT acp_task_scope CHECK ((attempt_id IS NULL) = (preflight_target IS NOT NULL)),
    ADD CONSTRAINT acp_preflight_observation CHECK (preflight_observation IS NULL OR (
        preflight_target IS NOT NULL AND jsonb_typeof(preflight_observation) = 'object'
        AND octet_length(preflight_observation::text) <= 4096
    ));
CREATE UNIQUE INDEX acp_single_diagnostic ON acp_diagnostic_tasks(run_id)
    WHERE attempt_id IS NOT NULL;
CREATE UNIQUE INDEX acp_preflight_request ON acp_diagnostic_tasks(run_id, generation, request_id)
    WHERE preflight_target IS NOT NULL;
CREATE INDEX acp_preflight_run ON acp_diagnostic_tasks(run_id) WHERE preflight_target IS NOT NULL;
