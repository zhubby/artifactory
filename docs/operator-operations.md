<!--
[INPUT]: 独立 Operator、池级出口代理和一次性源码镜像。
[OUTPUT]: 定义执行 Pod 的安装、内部直连和收尾约束。
[POS]: 最低支持 Kubernetes 1.28 的工作负载运维入口。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->
# Kubernetes Planning Operator 运维

Planning Operator 是独立 Rust 服务。它协调 `PlanningPool`、`PlanningRun` 和 `SourceTask`，直接创建临时 Pod。源码任务与规划任务各自按 PlanningPool 预算准入，不创建常驻源码服务、源码 PVC 或源码 S3 对象。

三种 CRD 均使用 `planning.artifactory.dev/v1alpha1`。当前 Chart 只支持新实例，不接管旧 API group 的 CR 或 Pod，也不删除旧 Lease、Deployment、CRD 或 PVC。新旧实例使用独立命名空间和数据库；管理员另行退役旧实例。

Kubernetes 最低支持版本为 1.28。1.28 及以上版本使用同一套 Pod 执行实现。四个 Chart 均声明 `kubeVersion: '>=1.28.0-0'`，不设版本上限。默认将 Planning Operator 与 Control 放在同一命名空间。Operator 的两个副本共享 `artifactory-planning-operator` Lease，只有持有 Lease 的副本修改资源。

## 安装

先准备业务数据库、规划协调器数据库和服务身份。Control 的规划 Secret 包含 `ARTIFACTORY_PLANNING_DATABASE_URL`、`ARTIFACTORY_SERVICE_KEY`、`ARTIFACTORY_SERVICE_TOKEN` 和 `ARTIFACTORY_CONTROL_URL`。Planning Operator 使用相同服务令牌。TLS Secret 包含 `ca.crt`，证书覆盖内部网关 DNS。源码任务仅使用投影的任务身份，不取得业务数据库或 S3 凭据。

```sh
kubectl --context YOUR_CONTEXT apply -f operators/planning-operator/config/crd/resources.yaml
helm upgrade --install native charts/artifactory-planning-operator \
  --kube-context YOUR_CONTEXT -n artifactory -f planning-values.yaml
```

```yaml
coordinator:
  secretName: artifactory-planning
  url: https://artifactory-gateway-internal:8445/internal/planning
controlUrl: https://artifactory-gateway-internal:8445
tls:
  secretName: artifactory-services-tls
planningPool:
  name: default
  maxActive: 8
  maxPerProject: 4
  image: ghcr.io/zhubby/artifactory-planning-worker:0.2.0
  sourcePreparerImage: ghcr.io/zhubby/artifactory-source-preparer:0.2.0
  ephemeralStorage: 10Gi
networkPolicy:
  gitPorts: [443, 80, 22]
```

私有 Git 使用其他端口时，将端口加入 `networkPolicy.gitPorts`。Control 的 `planning.namespace` 与 `planning.pool` 指向此命名空间和池。跨命名空间部署时，规划协调器和 Control 地址须包含命名空间 DNS。Gateway 内部策略只放行主部署及配置的规划、镜像命名空间。`planning.coordinatorUrl` 指向内部网关的 `/internal/planning`；`planning.serviceSecretName` 提供规划数据库和服务身份；`planning.serviceCaSecretName` 提供 `ca.crt`。

## 池级出口代理

外部 Git 或 LFS 需要指定出口时，管理员配置 `planningPool.proxy`。直接创建 CR 时，对应字段为 `PlanningPool.spec.proxy`。该对象只接受 `httpProxy`、`httpsProxy`、`noProxy`，不接受任意环境变量或 Pod 模板。至少提供一个 HTTP(S) 代理 origin，禁止路径、查询串、片段、空白和控制字符。代理 origin 支持 URL 编码的认证信息。

```yaml
planningPool:
  proxy:
    httpProxy: http://artifactory-egress:18443
    httpsProxy: http://artifactory-egress:18443
    noProxy: localhost,127.0.0.1,.svc,.cluster.local,artifactory-gateway-internal,artifactory-registry,kubernetes.default.svc,10.233.0.1
```

`noProxy` 必须由管理员显式提供。将 Control、规划协调器、内建 Registry、内建仓库认证 realm 和 Kubernetes API 的主机加入清单。短服务名与外部发布域名不会被 `.svc` 后缀覆盖，须逐项加入。API Service IP 使用实际 `KUBERNETES_SERVICE_HOST`，示例中的 `10.233.0.1` 只代表一个集群。校验使用不带端口的主机名、IP 和前导点 DNS 后缀；API IP 显式列出，不以 CIDR 代替。不同客户端对 `*.svc` 的解释不同，配置拒绝该语法；使用 `.svc`。

Operator 在创建 Pod 前校验 Control、规划协调器、`kubernetes.default.svc` 和注入的 API Service IP 已直连。内建 Registry 与认证 realm 地址由任务材料提供，因此其直连覆盖由池管理员保证；外部目标仓库保留代理路由。代理不自动修改 `noProxy`。

代理环境同时使用大小写标准变量，传入源码解析 Pod 与规划源码 init。Git 的隔离进程环境保留这些变量。规划 Worker 只访问内网规划协调器，保持原有环境。Planning Operator Chart 自动将已配置代理的 TCP 端口加入出站策略；上层 NetworkPolicy、DNS、代理可达性仍须由部署环境放行。未配置代理的池保持原有网络行为。

镜像构建池使用同结构的 `builderPool.proxy`，详见[镜像构建](image-builds.md)。代理地址不进入 AI 执行计划或业务构建日志；含认证信息的 values 文件按部署凭据保护。

## 源码任务

Control 创建 `SourceTask`，固定 `taskId`、`workspaceId`、`projectId`、`purpose`、`pool` 与 `timeoutSeconds`。Control 在数据库中固定 CR UID，并单调绑定 attempt、Pod 名和 UID。旧 attempt 不能再次领取材料、固定引用或提交结果。`purpose=resolve` 只解析并固定根 commit，默认总期限 900 秒，不检出仓库。`purpose=refs` 查询分支与 tag，由 Control 设置 30 秒总期限。任务取消只能从 false 改为 true。

Operator 在创建 Pod 前，持久化 attempt、唯一 Pod 名和总 deadline。Pod 名包含任务 ID、attempt 与 CR UID 摘要，直接归属 SourceTask，使用 `restartPolicy: Never`。`status.execution` 保存 Pod UID、节点和停止证据。Pod 使用 `artifactory-source-preparer` ServiceAccount，投影 audience 为 `artifactory-source-prepare` 的短期 token。源码准备进程向 `/internal/source/prepare` 领取材料。Control 使用 TokenReview 验证 token，再核对 Pod→SourceTask 的 owner UID、执行台账和业务任务状态。仓库凭据只进入任务进程与内存卷。

解析首次得到的 ref OID 通过 `/internal/source/prepare/pin` 固定。重试读取首次固定值，通过 `/internal/source/prepare/commit` 提交根 commit。规划 Pod 负责生成源码清单。数据库不保存 Git 对象、LFS 对象或工作树。

## 规划任务

`PlanningRun` 固定 `runId`、`projectId`、`generation`、`pool`、`sourceRequired`、`sourceManifestId` 和 `sourceDigest`。Operator 同时限制池和项目的实际执行数；未知和清理中的旧执行仍计费。选机任务没有源码清单，因此不创建源码 init container。

`sourceRequired=true` 或已有清单的规划 Pod 先执行 `artifactory-source-preparer prepare`。初始运行可以尚无清单。init 通过 `/v1/prepare` 领取固定根 commit 与凭据，在最终源码目录检出子模块、冻结 tags 并验证 LFS。Coordinator 与 Control 完成清单绑定后，init 登记当前完整 Pod 身份的本地就绪。新 generation 从原 Git/LFS 上游重建同一固定清单，不共享源码。`/workspace` 是有大小限额的 emptyDir。init 专属 token、SSH key 和 askpass 材料不挂载给主容器。

主容器只读挂载 `/workspace/source` 和 `/workspace/source-manifest.json`，工具在本地读取文件。模型调用、预算、租约和结果仍由规划协调器控制。AI 对话、日志、计划及明确产出的制品允许持久保存。

源码 init 非零退出、Worker 终止或 Pod 失败时，Operator 向规划协调器 `/v1/execution-failed` 提交已登记的完整执行身份。规划协调器以 generation 和 Pod UID 拒绝旧回报。已领取租约的 Worker 以退出码 `75` 报告结果未知，规划协调器使用原预算和截止时间有限重试。其他故障通过持久 outbox 结束业务构建。Worker 已提交的提案和已有终态不被覆盖。源码准备期间任务显示 `Provisioning`，主 Worker acquire 后显示 `Running`。模型 deadline 从首次 acquire 开始；准备期间调用次数保持零。每代 provisioning 最多 900 秒，最多三个 generation。

## 清理与故障

镜像平台 Pod 使用普通源码 init、Runner 和 BuildKit 两个普通容器。它不需要 `SidecarContainers` 功能开关。BuildKit 镜像必须包含 `artifactory-image-buildkit` 监督入口，不能直接替换成上游镜像。Runner 通过本地 Unix socket 维持租约，构建校验完成后等待 BuildKit 进程树停止，再提交平台结果。

任一应用容器非零退出或 OOM，Image Operator 立即进入失败收尾。Published 回报只保存候选摘要。Control 核对原 ImageBuild UID、全部 Pod 成功和任务期限后，才提交业务成功与制品记录。成功要求 Pod 为 Succeeded，且全部声明的 init 和普通容器均以零退出码终止。

源码 init 失败和 Pod 驱逐也进入失败收尾。ImageBuild 保留白名单 Kubernetes reason、容器名和退出码。清理状态不覆盖失败原因。Runner 和 Publisher 的错误先脱敏再写入镜像专用日志，单次诊断有大小上限。Control 只接受当前 CR UID 与 generation 的失败状态，并把原因写入 execution.error。

ImageBuild 的 `status.podOwnership.pods` 保存 Pod 名、UID、平台和 `stopped` 证据。创建 Pod 前，Operator 安装 CR 清理 finalizer；Pod 自身也带停止确认 finalizer。直接删除 ImageBuild 仍须等待实际任务 Pod 收尾。活动、状态未知或尚未确认停止的 Pod 占用容量。所有容器已终止的 Pod 保留诊断证据，但释放执行槽，允许 Publisher 准入。节点失联时保留 `CleanupPending`，不能以 API 逻辑删除代替实际停止。

Pod 不共享仓库或 BuildKit 缓存。任务结束、失败或取消后，Operator 按 UID 删除 Pod，逐容器确认停止，先将 `stopped=true` 写入 CR，再移除 Pod finalizer。Pod 消失后才完成清理。Planning Operator 发出创建请求前先持久化 `createStarted=true`；Image Operator 先在 `podOwnership.creating` 预留唯一 Pod 名。取消时未看到 Pod，但请求可能已发出，也保留预留台账，持续查询迟到的 Pod。API 对象消失但缺少停止证据时，保留未知执行台账和容量，不自动重建执行。清理依赖 Operator 持续协调，不使用 Job TTL。

源码 Pod 非零退出最多执行三次，重试共享首次记录的总截止期限。只有旧 Pod 已停止且对象已消失，Operator 才创建下一 attempt。准备进程已向 Control 提交业务错误时，业务任务直接失败；Control 随后取消 CR，再次领取不会得到源码凭据。取消写回前仍可能出现下一 attempt，但不会重开业务任务。规划 Pod 不在 Kubernetes 内重试，恢复由规划协调器 generation 控制。Pod 丢失先通过 `/v1/execution-lost` 撤销旧授权；未知旧执行仍占容量并阻止同 run 的新 Pod。镜像 Pod 在同一次执行内不自动重建。上游固定 commit 被删除或无法拉取时，任务报源码不可用，不切换当前分支。

缺少停止证据的执行需要保守占槽。恢复节点后让 kubelet 上报退出状态；永久退役节点须先完成隔离和磁盘处置，再由管理员确认执行已停止。不要仅为释放配额而移除 finalizer 或清空执行台账。

任务终态且 Pod 全部清理后，Operator 主动移除 CR 清理 finalizer，保留 CR 审计记录。卸载运行中的实例时，先取消并删除任务 CR，等待 Pod 和清理 finalizer 消失，再卸载 Operator 或删除命名空间。命名空间删除会同时终止 Operator 并删除 Lease，不能代替任务收尾流程。

Operator 重启后按 CRD 执行台账、Pod owner UID 和规划协调器状态继续清理。节点失联时，逻辑删除不能证明节点本地磁盘已经回收；待节点恢复后检查 kubelet 回收，退役节点按设备磁盘策略处置。

```sh
python3 scripts/check_ephemeral_source.py --context YOUR_CONTEXT --namespace artifactory --idle
```

环境验收需覆盖私有 SSH/HTTPS、显式 HTTP、子模块、tag、LFS、任务取消、OOM、节点恢复与 Operator 切主。验证任务结束后没有源码 Pod/PVC，S3 没有新增源码对象，下次任务仍访问原 Git。
