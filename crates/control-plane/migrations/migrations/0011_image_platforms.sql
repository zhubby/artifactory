-- [INPUT]: 依赖已有 image_platforms 表及其平台约束。
-- [OUTPUT]: 接受 RISC-V 64 位、ARM v7 和 ARM v6 镜像任务。
-- [POS]: 镜像平台与发布任务的数据库约束。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

ALTER TABLE image_platforms
    DROP CONSTRAINT image_platforms_platform_check,
    ADD CONSTRAINT image_platforms_platform_check
        CHECK (platform IN ('linux/amd64', 'linux/arm64', 'linux/riscv64', 'linux/arm/v7', 'linux/arm/v6', 'publish'));
