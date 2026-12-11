# channels/
> L2 | Parent: ../AGENTS.md

email.rs: 规范邮箱，按绑定与任务派生验证令牌，以总超时发送双格式 TLS 邮件。
webhook.rs: 复核出口地址，固定 DNS 解析并签名 CloudEvents；配置事务委托给 store。
runtime.rs: 在事务外发送通知。CloudEvents 沿用历史事件的去重身份。
[PROTOCOL]: Update this header on change, then check AGENTS.md
