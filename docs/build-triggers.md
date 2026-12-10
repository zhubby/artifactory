<!--
[INPUT]: 项目 Webhook 配置、事件合同与版本构建规则。
[OUTPUT]: 说明入口设置、规则匹配、版本取得和事件排查。
[POS]: 项目集成配置文档，与 API 和控制台保持一致。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->
# 项目 Webhook 构建触发

项目管理员可以在项目设置中配置构建触发。
每个项目有一个接收入口和多条触发规则。
GitHub、GitLab 和通用 Webhook 共用网关入口。

## 配置入口

打开项目设置中的“构建触发”。
选择提供方，核对仓库地址和可选仓库 ID。
设置验证密钥后启用入口。
将页面显示的地址和密钥填入 GitHub 或 GitLab。

GitHub 使用正文 HMAC-SHA256 签名。
GitHub 的 Push 订阅会同时发送分支与 Tag 推送。配置 Tag 构建时，选择 Push 订阅或独立 Create/Delete 订阅中的一种，避免同一 Tag 创建触发两次。
GitLab 支持 Standard Webhooks 签名。
GitLab 也支持旧式 `X-Gitlab-Token`。
通用入口使用 Standard Webhooks 签名。
密钥长度为 32 到 1024 字节。

密钥只在保存时提交。
再次保存时留空会保留现有密钥。
Control 使用平台主密钥加密事件正文。

## 规则与版本

每条规则选择一种事件类型和至少一个动作。
每条启用的规则独立匹配并创建一次构建。
多条规则可以匹配同一条事件。

支持 `push`、`pr`、`tag` 和 `release`。
GitLab Merge Request 映射为 `pr`。
规则条件以 AND 组合，列表项以 OR 组合。
排除分支、Tag、路径和标签优先。
正文中的字段无法判定条件时，匹配结果为 `condition_unknown`。路径条件使用提供方发送的变更路径。

版本策略支持固定版本、事件字段和模板。
事件字段可读取 Tag 或分支名。
模板支持 `tag_version`、`branch_version`、`pr_number` 和 `commit_sha`。
生成结果必须是平台支持的 SemVer。

规则命中后，平台按项目和版本查找 Release。
版本不存在时创建空说明的草稿 Release。
版本存在时复用该 Release。
封存版本不能再接收新构建。

构建模板保存源码引用、构建目标、目标要求和参数。
原生目标必须有项目授权的对应设备。
镜像目标使用项目当前镜像构建配置。

## 通用事件格式

通用 Webhook 正文使用 JSON。
字段名采用下方 Rust API 使用的 snake_case。
签名覆盖原始正文，不覆盖格式化后的 JSON。

```json
{
  "provider": "generic",
  "repository_url": "https://git.example.com/team/app.git",
  "repository_id": "app-42",
  "event": "release",
  "action": "published",
  "reference": "refs/tags/v1.2.3",
  "tag": "v1.2.3",
  "release_id": "release-42",
  "commit_sha": "0123456789abcdef0123456789abcdef01234567",
  "prerelease": false
}
```

通用事件必须包含仓库地址、事件和动作。提供方可省略，填写时使用 `generic`。
Release 事件还需 Tag 和 Release 身份。
PR 事件还需 PR 编号。
Push 和 Tag 应提供提交或 before/after 字段。
重复的提交、PR 或 Release 应提供 `revision`。

发送方必须提供 `webhook-id`、`webhook-timestamp` 和 `webhook-signature`。
时间戳与 Control 时间相差不能超过五分钟。
相同消息 ID 不能对应不同正文。

## 预览与历史

“预览匹配”接受归一化事件 JSON。
预览显示规则结果、版本动作和构建引用。
它不创建版本或构建。

事件记录显示最近 100 条接收结果。
已结束事件保留 30 天，可以按当前启用配置重试。
重试沿用已保存的事件和当前规则修订。
规则、仓库或授权变更会使旧事件停止构建。

每个入口最多排队 1000 条事件。
待处理正文上限合计为 64 MiB。
每个入口每 24 小时最多接收 10000 条事件。
事件与规则快照写入量每 24 小时最多 64 MiB。
超过限制时网关返回 `429`，并带 `Retry-After`。

验签完成后，原始正文加密保存。
事件处理完成后，Control 清除原始正文密文。
处理后的归一化事件保留 30 天。

已创建的 Build 可从事件详情打开。
版本页面继续负责发布 Release。

HTTP 接口和权限见 [API 目录](api.md)。
版本状态和正式交付见 [项目版本交付](release-delivery.md)。

[PROTOCOL]: Update this header on change, then check AGENTS.md
