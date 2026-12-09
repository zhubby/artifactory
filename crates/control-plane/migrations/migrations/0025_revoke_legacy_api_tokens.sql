-- [INPUT]: 依赖遗留令牌表和安全通知触发器。
-- [OUTPUT]: 吊销全部遗留令牌并阻止写入有效令牌。
-- [POS]: 个人令牌切换事务，保留原审计引用。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md
LOCK TABLE api_tokens IN ACCESS EXCLUSIVE MODE;
UPDATE api_tokens SET revoked = true WHERE NOT revoked;
ALTER TABLE api_tokens ADD CONSTRAINT legacy_api_tokens_are_revoked CHECK (revoked);
