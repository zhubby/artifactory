-- [INPUT]: 原生尝试、镜像构建执行与任务外键。
-- [OUTPUT]: 按任务、创建时间和 ID 定位最近执行。
-- [POS]: 跨构建经验、核验与发布共用顺序，历史记录保持原值。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md
CREATE INDEX attempts_job_history ON attempts(job_id,created_at DESC,id DESC);
CREATE INDEX image_build_job_history ON image_executions(job_id,created_at DESC,id DESC)
    WHERE operation='build';
