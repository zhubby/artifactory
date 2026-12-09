-- [INPUT]: 依赖全局账户表。
-- [OUTPUT]: 保存个人访问令牌的摘要、有效期和吊销时间。
-- [POS]: 账户级认证数据，不使用工作空间或项目外键。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md
CREATE TABLE personal_access_tokens (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id),
    name text NOT NULL CHECK (octet_length(name) BETWEEN 1 AND 100),
    token_hash text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
    revoked_at timestamptz
);

CREATE INDEX personal_access_tokens_owner
    ON personal_access_tokens (user_id, created_at DESC, id DESC);
