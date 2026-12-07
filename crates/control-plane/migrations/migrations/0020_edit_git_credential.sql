-- [INPUT]: 依赖 Git 凭据来源约束与密文列。
-- [OUTPUT]: 变更已登记来源或认证方式时要求更新密文。
-- [POS]: 保留已有凭据的单次来源登记，约束完整编辑。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE OR REPLACE FUNCTION keep_credential_source_origin() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF (
        (OLD.source_origin IS NOT NULL AND NEW.source_origin IS DISTINCT FROM OLD.source_origin)
        OR NEW.kind IS DISTINCT FROM OLD.kind
    ) AND NEW.ciphertext IS NOT DISTINCT FROM OLD.ciphertext THEN
        RAISE EXCEPTION 'Git credential scope changes require replacement material' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER credential_source_origin_immutable ON credentials;
CREATE TRIGGER credential_source_origin_immutable
BEFORE UPDATE OF source_origin, kind ON credentials
FOR EACH ROW EXECUTE FUNCTION keep_credential_source_origin();
