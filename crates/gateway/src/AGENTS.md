# gateway/src/
> L2 | Parent: ../AGENTS.md

main.rs: 注册全部必要监听与共享就绪状态，固定日志上限为 info。
config.rs: 校验固定后端、接单开关、内部证书与独立连接预算。
http.rs: 暂停新规划请求，保留事件接收。隔离事件与终端预算，检查下载、拉取令牌与 Manifest。
hooks.rs: 以八秒期限转发原始事件封套。限定提供方头、正文、回执与单次认证写入。
registry.rs: 检查拉取 JWT 的到期时间。最多缓冲四 MiB 正式 Manifest，授权后写入一次。
listener.rs: 用接受回调确认监听已启动，监督任务失败并撤销关闭时的就绪状态。
tcp.rs: 设备和遥测监听独立选后端，透传完整 TLS 字节流。

[PROTOCOL]: Update this header on change, then check AGENTS.md
