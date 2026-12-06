-- [INPUT]: 依赖现有 ACP 工单与设备槽位。
-- [OUTPUT]: 保存试跑和受管恢复的动作绑定及测量回执。
-- [POS]: 保留诊断与预检历史，所有工单共用节点槽位。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md
ALTER TABLE acp_diagnostic_tasks
    DROP CONSTRAINT acp_task_scope,
    ADD COLUMN source_trial jsonb,
    ADD COLUMN source_trial_observation jsonb,
    ADD COLUMN maintenance jsonb,
    ADD COLUMN maintenance_observation jsonb,
    ADD CONSTRAINT acp_task_scope CHECK (
        (attempt_id IS NULL) = (preflight_target IS NOT NULL)
        AND (maintenance IS NULL OR (preflight_target IS NOT NULL AND source_trial IS NULL))
    ),
    ADD CONSTRAINT acp_trial_result CHECK (source_trial_observation IS NULL OR (
        source_trial IS NOT NULL AND jsonb_typeof(source_trial_observation)='object'
        AND octet_length(source_trial_observation::text)<=4096
    )),
    ADD CONSTRAINT acp_maintenance_result CHECK (maintenance_observation IS NULL OR (
        maintenance IS NOT NULL AND jsonb_typeof(maintenance_observation)='object'
        AND octet_length(maintenance_observation::text)<=4096
    ));
DROP INDEX acp_single_diagnostic;
CREATE UNIQUE INDEX acp_single_diagnostic ON acp_diagnostic_tasks(run_id)
    WHERE attempt_id IS NOT NULL AND source_trial IS NULL;
DROP INDEX acp_preflight_request;
CREATE UNIQUE INDEX acp_delegation_request ON acp_diagnostic_tasks(run_id,generation,request_id)
    WHERE preflight_target IS NOT NULL OR source_trial IS NOT NULL;
CREATE INDEX acp_reclaim_sample_fence ON acp_diagnostic_tasks(node_id,slot_released_at)
    WHERE maintenance->>'kind'='reclaim_cache' AND expires_at_ms>0
      AND slot_released_at IS NOT NULL;

CREATE TABLE acp_maintenance_requests (
    id uuid PRIMARY KEY,
    task_id uuid NOT NULL REFERENCES acp_diagnostic_tasks(id) ON DELETE CASCADE,
    run_id uuid NOT NULL REFERENCES planning_runs(id) ON DELETE CASCADE,
    build_id uuid NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
    generation bigint NOT NULL,
    execution_uid text NOT NULL,
    request_id uuid NOT NULL,
    request_digest text NOT NULL,
    target text NOT NULL,
    source_digest text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE(run_id,generation,request_id)
);
CREATE INDEX acp_maintenance_requests_task ON acp_maintenance_requests(task_id);
CREATE INDEX acp_maintenance_requests_build ON acp_maintenance_requests(build_id);
