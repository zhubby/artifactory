# crates/planning-coordinator/migrations/migrations/
> L2 | Parent: ../AGENTS.md

0000_baseline.sql: 创建运行、预算、提案、对话和项目撤销门禁。
0001_source_preparation.sql: 追加清单候选、冻结 tags、跨库绑定与本代就绪证据。
0002_workspace_vocabulary.sql: 原位改名项目工作空间绑定及运行归属，保留复合外键。
0003_reply_previews.sql: 用 UNLOGGED 表隔离生成中正文。每代保留一行，删除会话时级联清除。

[PROTOCOL]: Update this header on change, then check AGENTS.md
