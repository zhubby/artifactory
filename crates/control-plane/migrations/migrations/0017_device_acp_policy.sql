-- [INPUT]: 依赖原生设备与工作空间和项目的 ACP 策略。
-- [OUTPUT]: 按设备保存 ACP 委派开关，保留现有授权来源和核验规则。
-- [POS]: 既有设备与新设备默认关闭。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md
ALTER TABLE nodes ADD COLUMN acp_enabled boolean NOT NULL DEFAULT false;
