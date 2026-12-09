-- [INPUT]: 依赖租户 slug 唯一索引、删除记录与分配锁。
-- [OUTPUT]: 为非 ASCII 名称和不可生成可读 slug 的名称分配五位随机字符串。
-- [POS]: 先于 route_slug 运行。由 route_slug 校验已分配的 slug。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE FUNCTION assign_random_tenant_slug() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    alphabet constant text := 'abcdefghijklmnopqrstuvwxyz0123456789';
    candidate text;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('tenant-route-slugs', 93));

    FOR attempt IN 1..32 LOOP
        SELECT 'tenant-' || substr(alphabet, random(1, 26), 1)
            || string_agg(substr(alphabet, random(1, char_length(alphabet)), 1), '' ORDER BY position)
        INTO candidate
        FROM generate_series(1, 4) AS characters(position);

        IF NOT EXISTS (
            SELECT 1 FROM tenants WHERE slug = candidate
            UNION ALL
            SELECT 1 FROM deleted_tenants WHERE slug = candidate
        ) THEN
            NEW.slug := candidate;
            RETURN NEW;
        END IF;
    END LOOP;

    RAISE EXCEPTION 'could not allocate a unique tenant slug' USING ERRCODE = '54000';
END;
$$;

CREATE TRIGGER random_tenant_slug
    BEFORE INSERT ON tenants
    FOR EACH ROW
    WHEN (
        NEW.slug IS NULL
        AND (
            octet_length(NEW.name) <> char_length(NEW.name)
            OR NEW.name COLLATE "C" !~ '[a-zA-Z0-9]'
        )
    )
    EXECUTE FUNCTION assign_random_tenant_slug();
