# crates/execution-support/tests/
> L2 | Parent: ../AGENTS.md

process_tree.rs: 验证输入 EOF、试跑退出、取消和超时后的进程回收与日志截止。
private_files.rs: 验证独占写入、覆盖截断与 Unix 文件权限。
terminal_process.rs: 验证 Shell 启动回退、满队列取消、真实SIGINT、PTY输入、ConPTY握手、退出码与回收。
terminal_process/: 隔离 Windows ConPTY 输出停顿后的取消回归。

[PROTOCOL]: Update this header on change, then check AGENTS.md
