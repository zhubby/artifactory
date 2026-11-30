<!--
[INPUT]: 平台与 Emissary 版本文件、发布标签和构建输入。
[OUTPUT]: 定义独立升版、签名发行与部署验证边界。
[POS]: 平台和节点运行程序的版本治理入口。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->
# 独立版本与发布

| 发布线 | 版本来源 | 拆分基线 | Git 标签 |
| --- | --- | --- | --- |
| Artifactory 平台 | 仓库根目录的 `VERSION` | `0.2.6` | `v<version>` |
| Emissary | `crates/emissary/VERSION` | `0.2.5` | `emissary-v<version>` |

平台版本覆盖 Control、Telemetry、Gateway、Operator、Web、规划 Worker、Helm Chart 和平台镜像。Emissary 版本覆盖设备二进制、签名 manifest 与 Emissary 镜像。用户项目的 Release 采用自己的版本。见[项目版本交付](release-delivery.md)。

## 各自升版

正式发布时，先确认该发布线相对前一个标签有可交付改动，再按改动选择 major、minor 或 patch。只动一条发布线时，只更新这条线的版本文件及其清单。共享运行时依赖、协议或构建输入同时影响两条线时，两边可分别发布。测试、发布说明及版本元数据的单独改动不触发升版。平台 Web 镜像随包提供的使用文档可以独立维护，文档编辑本身不要求升版。普通提交保留当前版本，候选镜像用源码 SHA 区分。

```sh
python3 scripts/version.py --set 0.2.7
python3 scripts/version.py --set-emissary 0.2.6
python3 scripts/version.py --check
python3 scripts/version.py --check --tag v0.2.7
python3 scripts/version.py --check --emissary-tag emissary-v0.2.6
python3 -m unittest scripts.test_version scripts.test_release_changes -v
cargo metadata --locked --no-deps --format-version 1 > /dev/null
```

按要发布的组件选用其中一条 `--set` 命令。脚本只写指定发布线的版本元数据，接受稳定 `major.minor.patch`。Cargo.lock 中的第三方依赖和协议版本各自维护。正式发布检查比较同线标签间的有效改动，忽略仅用于同步版本号的差异。出现共享依赖更新时，按各自的 Cargo 依赖闭包检查锁文件。

## 发布流程

1. 运行版本检查和组件测试，提交源码。为要发布的组件创建指向该提交的注释标签。推送前运行 `python3 scripts/check_release_changes.py --tag <标签>`。
2. 平台使用同标签 GitHub Release。`release-images` 发布九类 Linux amd64 / arm64 镜像及四个 Helm 包，并提供 `VERSION`、`SOURCE_COMMIT` 和 `SHA256SUMS`。
3. Emissary 推送 `emissary-v<version>` 后由 `emissary-release` 构建六平台二进制并签名。该流程使用独立的签名 Secret 和发布环境。同一流水线使用 `emissary-v<version>` 发布 Linux 双架构镜像，并写入 Emissary 版本及源码提交标识。
4. 部署时核对镜像摘要及制品校验和。使用独立的 Emissary 目标版本配置首次安装和手动升级。见 [Emissary OTA](emissary-ota.md)。

尚未发布的候选镜像按源码 SHA 交付。历史平台标签的镜像可通过 `release-images` 手动指定原标签恢复。已有 Helm 资产时使用 `images_only=true`。历史 Emissary 标签的签名流程使用该标签所在源码的版本文件。

## 隔离的 Kubernetes 试部署

`deploy/kubernetes-trial.yaml` 只创建 `artifactory` 命名空间及其内部的资源配额、部署身份和网络策略。仅在命名空间尚不存在、确认无他人资源时执行初始化；不要把文件中的 Namespace 用于接管已有命名空间。

```sh
kubectl --kubeconfig "$PRIVATE_KUBECONFIG" apply -f deploy/kubernetes-trial.yaml
kubectl --kubeconfig "$PRIVATE_KUBECONFIG" \
  --as system:serviceaccount:artifactory:artifactory-deployer \
  auth can-i patch deployments -n default
```

最后一条必须返回 `no`；同样检查该身份不能创建 CRD 或修改节点。初始化后，Secret 和 Helm 安装均使用该受限身份，而不是管理员身份。

```sh
python3 scripts/init-helm.py --namespace artifactory --release artifactory \
  --grpc-host 127.0.0.1 --output .local/artifactory-trial-secrets
kubectl --kubeconfig "$PRIVATE_KUBECONFIG" -n artifactory \
  --as system:serviceaccount:artifactory:artifactory-deployer apply \
  -f .local/artifactory-trial-secrets/credentials.json \
  -f .local/artifactory-trial-secrets/pki.json
helm upgrade --install artifactory charts/artifactory \
  --kubeconfig "$PRIVATE_KUBECONFIG" --namespace artifactory \
  --kube-as-user system:serviceaccount:artifactory:artifactory-deployer \
  -f charts/artifactory/values-trial.yaml --atomic --wait --timeout 15m
```

该 profile 为三副本控制平面、独立单副本 Source、PostgreSQL 和 S3；不是数据库 / 对象存储的全栈 HA。所有服务为 ClusterIP，不创建 Ingress、NodePort、CRD、ClusterRole 或 StorageClass。HTTP 仅用于明确批准的内网试验；正式上线需另行配置可信 HTTPS、备份和外部 HA 数据服务。

配额限定 4 CPU / 6 GiB requests、12 CPU / 12 GiB limits、40 GiB PVC 申请量。试部署不设置 PriorityClass，安装前必须确认集群没有默认高优先级类、非目标 Pod 的优先级均不低于 0；这样默认优先级 0 的新 Pod 无法抢占现有工作负载。若该检查不满足，停止部署，不创建或修改集群级 PriorityClass。不能直接在 Pod 上设置 `preemptionPolicy: Never`：目标集群的 Priority admission 会要求它匹配所选 PriorityClass。不要通过提高优先级、驱逐他人 Pod 或修改存储组件来满足调度。网络策略只允许本命名空间、DNS 与公网 HTTP(S)；接入私有 Git / 模型前应另行批准精确出口。网络策略是否实际执行还需核对现有 CNI，不得为此替换集群网络。

已发布的 0.2.0 Helm 包保持不可变，其中 `values-trial.yaml` 包含上述不兼容的逐 Pod 设置。使用该包时额外传入 `--set-string podPreemptionPolicy=` 清空它，并执行相同的优先级审计；当前源码 profile 已移除此设置。不得通过修改集群 admission 或创建新 PriorityClass 来绕过检查。

若集群无法直连镜像源，仅在本次 Helm values 中使用经过上游摘要核对的镜像传输端点，并用 `tag@sha256:<digest>` 固定内容；不要修改节点 DNS、containerd registry 配置或集群网络。可手动运行 `trial-image-mirrors`，为已发布版本复制三个固定摘要的依赖镜像。缓存标签为现有公开 `artifactory-control-plane` 镜像仓库内的 `<release-tag>-trial-<component>-<upstream-tag>`，明确不是控制平面版本；复制保留原始所有架构、配置、许可证与内容摘要，且拒绝覆盖不同内容的已有标签。第一方版本标签、`latest` 和原始 Release 资产均不改变。

`deploy/releases/0.2.0-trial-values.yaml` 固定本次 0.2.0 试部署的第一方与依赖摘要，选择已核对内容的南大传输端点，并包含旧包 admission 兼容设置。用已下载且校验通过的 `artifactory-0.2.0.tgz` 安装时，在 trial profile 之后额外传入此 values 文件；它不包含凭据，不替代优先级、容量、权限或 CNI 的现场检查。该文件是历史版本快照，保留原始版本与摘要。

```sh
kubectl --kubeconfig "$PRIVATE_KUBECONFIG" -n artifactory \
  port-forward --address 127.0.0.1 service/artifactory-gateway 38100:80
kubectl --kubeconfig "$PRIVATE_KUBECONFIG" -n artifactory \
  port-forward --address 127.0.0.1 service/artifactory-seaweedfs 38333:8333
```

当前源码 Chart 的公开入口为 `artifactory-gateway`；历史 0.2.0 Helm 包的入口仍为 `artifactory-web`，使用历史包时按其 manifest 选择 Service。控制台为 `http://127.0.0.1:38100`，文档为同域 `/docs`。验收包含每个控制副本的 `/readyz`、实际登录、CSRF、项目读取和文档；未经 Agent 注册及构建 / 下载验证，不得称为设备或完整构建链路验收。

失败时只使用本命名空间内的 Helm 历史与回滚；不得删除其他命名空间或集群组件。PVC 与外部 Secret 保留，禁止以删除整个命名空间作为例行回滚。保留初始非目标工作负载规格摘要并在部署后复核，区分他人的并发变更与本次操作。
