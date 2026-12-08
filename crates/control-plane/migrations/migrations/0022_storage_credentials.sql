-- [INPUT]: 依赖工作空间主键和凭据加密契约。
-- [OUTPUT]: 建立租户对象存储凭据目录并约束停用后的密文状态。
-- [POS]: 控制平面对象存储凭据的私有持久化表。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE storage_credentials (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    name text NOT NULL,
    endpoint text NOT NULL,
    region text NOT NULL,
    bucket text NOT NULL,
    ciphertext text,
    enabled boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT storage_credentials_material_matches_status CHECK (enabled = (ciphertext IS NOT NULL))
);

CREATE INDEX storage_credentials_tenant_created_idx ON storage_credentials (tenant_id, created_at, id);
