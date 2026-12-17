-- [INPUT]: 业务核验运行与规划消息触发器。
-- [OUTPUT]: 标记 Control 本地核验。只向规划协调器投递远程运行。
-- [POS]: 既有运行保持原执行路径。重试时按当前规则选择执行方。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md
ALTER TABLE planning_runs ADD COLUMN control_verification boolean NOT NULL DEFAULT false
    CHECK (NOT control_verification OR (purpose='artifact_verification' AND model_config='{}'::jsonb));

CREATE OR REPLACE TRIGGER planning_outbox AFTER INSERT OR UPDATE OF state ON planning_runs
    FOR EACH ROW WHEN (NOT NEW.control_verification)
    EXECUTE FUNCTION publish_planning_intent();

CREATE INDEX pending_control_verifications ON planning_runs(created_at,id)
    WHERE control_verification AND state IN ('queued','leased');
