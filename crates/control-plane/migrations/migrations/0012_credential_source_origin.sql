-- [INPUT]: 依赖 Git 凭据表和控制平面规范化后的来源。
-- [OUTPUT]: 保存可由项目复用的来源并约束登记后的值。
-- [POS]: 现有凭据保留空来源。已冻结构建使用稳定来源。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

ALTER TABLE credentials ADD COLUMN source_origin text;

CREATE FUNCTION keep_credential_source_origin() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.source_origin IS NOT NULL AND NEW.source_origin IS DISTINCT FROM OLD.source_origin THEN
        RAISE EXCEPTION 'Git credential source origin is already registered' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER credential_source_origin_immutable
BEFORE UPDATE OF source_origin ON credentials
FOR EACH ROW EXECUTE FUNCTION keep_credential_source_origin();
