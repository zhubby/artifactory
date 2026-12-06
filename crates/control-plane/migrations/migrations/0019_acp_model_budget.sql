-- [INPUT]: 依赖设备会话与现有 ACP 工单。
-- [OUTPUT]: 持久限制设备探测频率和每个工单的推理调用次数。
-- [POS]: 多副本共同使用的 ACP 模型预算。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md
ALTER TABLE nodes ADD COLUMN acp_model_next_probe_at timestamptz;
ALTER TABLE acp_diagnostic_tasks ADD COLUMN model_calls integer NOT NULL DEFAULT 0
    CHECK (model_calls >= 0);
