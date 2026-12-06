-- [INPUT]: 依赖构建、候选原生制品与规划运行。
-- [OUTPUT]: 保存版本化的候选制品核验记录与运行身份。
-- [POS]: 每个构建目标及制品摘要在同一规则下仅登记一个核验记录。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md
ALTER TABLE planning_runs
    DROP CONSTRAINT planning_runs_purpose_check,
    ADD CONSTRAINT planning_runs_purpose_check CHECK (
        purpose IN ('initial', 'revision', 'clarification', 'placement', 'artifact_verification')
    );
DROP INDEX one_pending_planning_run;
CREATE UNIQUE INDEX one_pending_planning_run ON planning_runs(build_id)
    WHERE state IN ('queued', 'leased') AND purpose <> 'artifact_verification';

CREATE TABLE artifact_verifications (
    id uuid PRIMARY KEY,
    build_id uuid NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
    artifact_id uuid NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    target text NOT NULL,
    sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
    rule text NOT NULL CHECK (rule IN ('identity-v1', 'native-smoke-v1')),
    run_id uuid NOT NULL UNIQUE REFERENCES planning_runs(id) ON DELETE CASCADE,
    evidence jsonb CHECK (
        evidence IS NULL OR (jsonb_typeof(evidence)='object'
            AND octet_length(evidence::text)<=4096)
    ),
    UNIQUE(build_id, target, artifact_id, sha256, rule)
);
