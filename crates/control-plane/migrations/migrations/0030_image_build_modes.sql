-- [INPUT]: 依赖已有镜像执行和平台心跳表。
-- [OUTPUT]: 标记新版 Control 汇总，持久化汇总租约并支持单 Pod 多平台心跳。
-- [POS]: 双构建模式的兼容追加迁移，旧执行继续使用 Publisher。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md
ALTER TABLE image_executions
    ADD COLUMN control_aggregation boolean NOT NULL DEFAULT false,
    ADD COLUMN aggregation_verified boolean NOT NULL DEFAULT false,
    ADD COLUMN aggregation_token text,
    ADD COLUMN aggregation_generation bigint NOT NULL DEFAULT 0,
    ADD COLUMN aggregation_expires_at timestamptz;
ALTER TABLE image_platforms
    DROP CONSTRAINT image_platforms_platform_check,
    ADD CONSTRAINT image_platforms_platform_check
        CHECK (platform IN ('linux/amd64', 'linux/arm64', 'linux/riscv64', 'linux/arm/v7', 'linux/arm/v6', 'publish', 'multi'));
