-- [INPUT]: 依赖每代会话的联合主键和已确认的消息序号。
-- [OUTPUT]: 每代只保留一份生成中正文，数据库异常重启时允许丢弃。
-- [POS]: 预览独立于正式审计、预算和恢复数据。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md
CREATE UNLOGGED TABLE planning_reply_previews (
    run_id uuid NOT NULL,
    generation bigint NOT NULL,
    after_sequence bigint NOT NULL,
    revision bigint NOT NULL,
    body text NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 16384),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (run_id, generation),
    FOREIGN KEY (run_id, generation) REFERENCES planning_conversations(run_id, generation) ON DELETE CASCADE
);
