//! [INPUT]: 依赖声明式资源生成器和模拟节点能力。
//! [OUTPUT]: 验证双构建模式、1.28 资源、ARM 变体放置、池代理和 Pod 归属。
//! [POS]: 不连接集群的工作负载契约回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{
    api::{BuilderPool, ImageBuild},
    resources,
};
use serde_json::{Value, json};
fn build() -> ImageBuild {
    serde_json::from_value(json!({"apiVersion":"images.artifactory.dev/v1alpha1","kind":"ImageBuild","metadata":{"name":"test","namespace":"test","uid":"owner-uid"},"spec":{"executionId":"10000000-0000-4000-8000-000000000001","workspaceId":"10000000-0000-4000-8000-000000000002","projectId":"10000000-0000-4000-8000-000000000003","pool":"default","sourceManifestId":"10000000-0000-4000-8000-000000000004","sourceDigest":"a".repeat(64),"taskSecret":"task","platforms":["linux/amd64","linux/arm64"],"allowEmulation":false,"timeoutSeconds":600}})).unwrap()
}
fn pool() -> BuilderPool {
    serde_json::from_value(json!({"metadata":{"name":"default"},"spec":{"workerImage":"worker:1","buildkitImage":"buildkit:1","sourcePreparerImage":"preparer:1","controlUrl":"https://control","maxActive":4,"maxPerProject":2,"emulationNodeSelector":{"build.example.com/binfmt":"ready"},"emulationPlatforms":["linux/arm64"],"buildkitConfigMap":"buildkit-config","caSecret":"ca"}})).unwrap()
}

#[test]
fn pool_proxy_reaches_source_runner_buildkit_and_publisher() {
    let mut pool = pool();
    pool.spec.proxy = Some(
        serde_json::from_value(json!({
            "httpProxy":"http://egress:18443","httpsProxy":"http://egress:18443",
            "noProxy":"localhost,127.0.0.1,.svc,control,registry"
        }))
        .unwrap(),
    );
    for platform in [Some("linux/amd64"), None] {
        let pod = resources::pod(&build(), &pool, platform, Default::default())
            .unwrap()
            .spec
            .unwrap();
        for container in pod
            .containers
            .iter()
            .chain(pod.init_containers.iter().flatten())
        {
            let environment = container.env.as_ref().unwrap();
            for name in ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy"] {
                assert_eq!(
                    environment
                        .iter()
                        .find(|entry| entry.name == name)
                        .unwrap()
                        .value
                        .as_deref(),
                    Some("http://egress:18443"),
                    "container {} requires {name}",
                    container.name
                );
            }
            let no_proxy = environment
                .iter()
                .find(|entry| entry.name == "NO_PROXY")
                .unwrap()
                .value
                .as_ref()
                .unwrap();
            assert!(
                !no_proxy.contains("external-registry.example"),
                "external registries retain the proxy route"
            );
            if container.name == "worker" {
                assert!(
                    environment
                        .iter()
                        .any(|entry| entry.name == "ARTIFACTORY_POOL_PROXY"
                            && entry.value.as_deref() == Some("1"))
                );
            }
        }
    }
    pool.spec.proxy.as_mut().unwrap().http_proxy = Some("http://egress:18443\0hidden".into());
    assert!(resources::pod(&build(), &pool, Some("linux/amd64"), Default::default()).is_err());
    pool.spec.proxy = None;
    let pod = resources::pod(&build(), &pool, Some("linux/amd64"), Default::default()).unwrap();
    assert!(
        !serde_json::to_string(&pod)
            .unwrap()
            .contains("ARTIFACTORY_POOL_PROXY")
    );
}
fn node(arch: &str) -> k8s_openapi::api::core::v1::Node {
    serde_json::from_value(json!({"metadata":{"labels":{"kubernetes.io/os":"linux","kubernetes.io/arch":arch,"build.example.com/binfmt":"ready"}},"status":{"conditions":[{"type":"Ready","status":"True"}]}})).unwrap()
}
#[test]
fn native_architecture_precedes_explicit_emulation() {
    let mut build = build();
    let pool = pool();
    let nodes = vec![node("amd64")];
    assert!(
        resources::placement(&build, &pool, "linux/arm64", &nodes)
            .unwrap()
            .is_none()
    );
    build.spec.allow_emulation = true;
    assert!(
        resources::placement(&build, &pool, "linux/arm64", &nodes)
            .unwrap()
            .unwrap()
            .contains_key("build.example.com/binfmt")
    );
    let native = resources::placement(
        &build,
        &pool,
        "linux/arm64",
        &[node("amd64"), node("arm64")],
    )
    .unwrap()
    .unwrap();
    assert_eq!(native["kubernetes.io/arch"], "arm64");
    assert!(!native.contains_key("build.example.com/binfmt"));
}

#[test]
fn single_node_selects_one_capable_host_architecture_and_prepares_source_once() {
    let mut build = build();
    build.spec.build_mode = artifactory_image_protocol::BuildMode::SingleNode;
    build.spec.control_aggregation = true;
    build.spec.allow_emulation = true;
    let pool = pool();
    let selector = resources::placement(&build, &pool, "multi", &[node("amd64")])
        .unwrap()
        .unwrap();
    assert_eq!(selector["kubernetes.io/arch"], "amd64");
    assert_eq!(selector["build.example.com/binfmt"], "ready");
    let pod = resources::pod(&build, &pool, Some("multi"), selector).unwrap();
    assert!(pod.metadata.name.unwrap().ends_with("-multi"));
    let spec = pod.spec.unwrap();
    assert_eq!(spec.containers.len(), 2);
    let source = spec.init_containers.unwrap();
    assert_eq!(source.len(), 1);
    let identity = source[0]
        .env
        .as_ref()
        .unwrap()
        .iter()
        .find(|env| env.name == "ARTIFACTORY_SOURCE_IDENTITY")
        .unwrap()
        .value
        .as_ref()
        .unwrap();
    let identity: Value = serde_json::from_str(identity).unwrap();
    assert_eq!(identity["platform"], "multi");
    let platform = spec.containers[0]
        .env
        .as_ref()
        .unwrap()
        .iter()
        .find(|env| env.name == "ARTIFACTORY_IMAGE_PLATFORM")
        .unwrap();
    assert_eq!(platform.value.as_deref(), Some("multi"));
}

#[test]
fn single_node_requires_all_target_capabilities_and_explicit_emulation_permission() {
    let mut build = build();
    build.spec.build_mode = artifactory_image_protocol::BuildMode::SingleNode;
    build.spec.control_aggregation = true;
    let mut pool = pool();
    assert!(
        resources::placement(&build, &pool, "multi", &[node("amd64")])
            .unwrap()
            .is_none()
    );
    build.spec.allow_emulation = true;
    pool.spec.emulation_platforms.clear();
    assert!(
        resources::placement(&build, &pool, "multi", &[node("amd64")])
            .unwrap()
            .is_none()
    );
    pool.spec.emulation_platforms.push("linux/arm64".into());
    let mut incapable = node("amd64");
    incapable
        .metadata
        .labels
        .as_mut()
        .unwrap()
        .remove("build.example.com/binfmt");
    assert!(
        resources::placement(&build, &pool, "multi", &[incapable])
            .unwrap()
            .is_none()
    );
    assert!(resources::pod(&build, &pool, Some("linux/amd64"), Default::default()).is_err());
    build.spec.build_mode = artifactory_image_protocol::BuildMode::Distributed;
    assert!(resources::pod(&build, &pool, Some("multi"), Default::default()).is_err());
}

#[test]
fn legacy_image_build_mode_is_omitted_and_new_mode_is_frozen_in_crd() {
    let legacy = serde_json::to_value(build()).unwrap();
    assert!(legacy["spec"].get("buildMode").is_none());
    assert!(legacy["spec"].get("controlAggregation").is_none());
    let crd = crate::api::crds().pop().unwrap();
    let value = serde_json::to_value(crd).unwrap();
    let spec = &value["spec"]["versions"][0]["schema"]["openAPIV3Schema"]["properties"]["spec"];
    assert_eq!(
        spec["properties"]["buildMode"]["enum"],
        json!(["distributed", "single_node"])
    );
    assert!(
        spec["x-kubernetes-validations"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["rule"]
                .as_str()
                .unwrap()
                .contains("oldSelf.buildMode"))
    );
}

#[test]
fn arm_variants_have_distinct_pods_and_require_a_matching_native_or_emulation_pool() {
    let mut build = build();
    let mut pool = pool();
    let mut arm_v6 = node("arm");
    arm_v6
        .metadata
        .labels
        .as_mut()
        .unwrap()
        .insert("images.artifactory.dev/arm-variant".into(), "v6".into());
    let nodes = [arm_v6, node("arm"), node("amd64")];
    let placement = resources::placement(&build, &pool, "linux/arm/v6", &nodes)
        .unwrap()
        .unwrap();
    assert_eq!(placement["images.artifactory.dev/arm-variant"], "v6");
    assert!(
        resources::placement(&build, &pool, "linux/arm/v7", &nodes)
            .unwrap()
            .is_none()
    );

    pool.spec.emulation_platforms.push("linux/arm/v7".into());
    assert!(
        resources::placement(&build, &pool, "linux/arm/v7", &nodes)
            .unwrap()
            .is_none()
    );
    build.spec.allow_emulation = true;
    let placement = resources::placement(&build, &pool, "linux/arm/v7", &nodes[2..])
        .unwrap()
        .unwrap();
    assert_eq!(placement["build.example.com/binfmt"], "ready");
    assert!(
        resources::placement(&build, &pool, "linux/arm/v6", &nodes[2..])
            .unwrap()
            .is_none()
    );

    for (platform, suffix) in [
        ("linux/arm/v6", "arm-v6"),
        ("linux/arm/v7", "arm-v7"),
        ("linux/riscv64", "riscv64"),
    ] {
        build.spec.platforms = vec![platform.into()];
        let pod = resources::pod(&build, &pool, Some(platform), Default::default()).unwrap();
        assert!(pod.metadata.name.unwrap().ends_with(&format!("-{suffix}")));
        assert_eq!(
            pod.metadata.labels.unwrap()["artifactory.dev/platform"],
            suffix
        );
        assert!(
            pod.spec.unwrap().containers[0]
                .env
                .as_ref()
                .unwrap()
                .iter()
                .any(|env| {
                    env.name == "ARTIFACTORY_IMAGE_PLATFORM"
                        && env.value.as_deref() == Some(platform)
                })
        );
    }
}
#[test]
fn kubernetes_128_workers_use_two_regular_containers_and_a_single_source_init() {
    let build = build();
    let pool = pool();
    let build_pod = resources::pod(&build, &pool, Some("linux/amd64"), Default::default()).unwrap();
    assert!(resources::owned(&build, &build_pod));
    assert_eq!(
        build_pod.metadata.finalizers.as_ref().unwrap(),
        &[resources::POD_FINALIZER]
    );
    assert_eq!(
        build_pod.metadata.owner_references.as_ref().unwrap()[0].kind,
        "ImageBuild"
    );
    assert_eq!(
        build_pod.metadata.owner_references.as_ref().unwrap()[0].block_owner_deletion,
        Some(false)
    );
    let mut impostor = build.clone();
    impostor.metadata.uid = Some("other".into());
    assert!(!resources::owned(&impostor, &build_pod));
    let value = serde_json::to_value(build_pod).unwrap();
    let pod = &value["spec"];
    assert_eq!(value["apiVersion"], "v1");
    assert_eq!(value["kind"], "Pod");
    assert_eq!(pod["activeDeadlineSeconds"], 600);
    assert_eq!(pod["restartPolicy"], "Never");
    assert_eq!(pod["automountServiceAccountToken"], false);
    assert_eq!(pod["volumes"][0]["secret"]["items"][0]["key"], "build.json");
    assert_eq!(pod["initContainers"].as_array().unwrap().len(), 1);
    assert_eq!(pod["containers"].as_array().unwrap().len(), 2);
    assert_eq!(pod["terminationGracePeriodSeconds"], 45);
    assert_ne!(pod["shareProcessNamespace"], true);
    assert_eq!(pod["containers"][1]["name"], "buildkit");
    assert_eq!(
        pod["containers"][1]["command"],
        json!(["artifactory-image-buildkit"])
    );
    assert_eq!(
        pod["containers"][1]["args"],
        json!(["--config", "/etc/buildkit/buildkitd.toml"])
    );
    assert!(pod["containers"][1].get("restartPolicy").is_none());
    assert!(
        pod["containers"][1]["securityContext"]
            .get("appArmorProfile")
            .is_none()
    );
    assert_eq!(
        value["metadata"]["annotations"]["container.apparmor.security.beta.kubernetes.io/buildkit"],
        "unconfined"
    );
    assert_eq!(
        pod["containers"][1]["securityContext"]["seccompProfile"]["type"],
        "Unconfined"
    );
    assert_eq!(
        pod["containers"][0]["securityContext"]["allowPrivilegeEscalation"],
        false
    );
    assert_eq!(
        pod["containers"][1]["securityContext"]["allowPrivilegeEscalation"],
        true
    );
    for worker in pod["containers"].as_array().unwrap() {
        assert!(worker["env"].as_array().unwrap().iter().any(|e| e["name"] == "ARTIFACTORY_BUILDKIT_TIMEOUT_SECONDS" && e["value"] == "600"));
        assert!(
            worker["env"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["name"] == "POD_UID")
        );
    }
    let mounts = pod["containers"][1]["volumeMounts"].as_array().unwrap();
    assert!(mounts.iter().all(|m| {
        ![
            "task",
            "workspace",
            "work",
            "source-auth",
            "source-identity",
        ]
        .iter()
        .any(|name| m["name"] == *name)
    }));
    assert_eq!(
        pod["containers"][0]["securityContext"]["readOnlyRootFilesystem"],
        true
    );
    let publisher: Value =
        serde_json::to_value(resources::pod(&build, &pool, None, Default::default()).unwrap())
            .unwrap();
    let pod = &publisher["spec"];
    assert!(pod["initContainers"].is_null());
    assert_eq!(
        pod["volumes"][0]["secret"]["items"][0]["key"],
        "publish.json"
    );
}

#[test]
fn each_pod_role_receives_only_its_own_resource_budget() {
    let mut value = serde_json::to_value(pool()).unwrap();
    value["spec"]["resources"] = json!({
        "source": {"cpu":"300m","memory":"600Mi","ephemeralStorage":"3Gi"},
        "runner": {"cpu":"200m","memory":"256Mi","ephemeralStorage":"1Gi"},
        "buildkit": {"cpu":"2","memory":"4Gi","ephemeralStorage":"30Gi"},
        "publisher": {"cpu":"500m","memory":"768Mi","ephemeralStorage":"6Gi"}
    });
    let pool: BuilderPool = serde_json::from_value(value).unwrap();
    for platform in [Some("linux/amd64"), None] {
        let workload = serde_json::to_value(
            resources::pod(&build(), &pool, platform, Default::default()).unwrap(),
        )
        .unwrap();
        let pod = &workload["spec"];
        let roles = if platform.is_some() {
            vec![
                (&pod["initContainers"][0], "source"),
                (&pod["containers"][0], "runner"),
                (&pod["containers"][1], "buildkit"),
            ]
        } else {
            vec![(&pod["containers"][0], "publisher")]
        };
        for (container, role) in roles {
            let budget = serde_json::to_value(&pool.spec.resources).unwrap();
            for level in ["requests", "limits"] {
                assert_eq!(
                    container["resources"][level]["cpu"], budget[role]["cpu"],
                    "{role} {level}"
                );
                assert_eq!(
                    container["resources"][level]["memory"], budget[role]["memory"],
                    "{role} {level}"
                );
                let expected_storage = match role {
                    "source" => 3_u64 << 30,
                    "runner" => 4_u64 << 30,
                    "buildkit" => 30_u64 << 30,
                    "publisher" => 6_u64 << 30,
                    _ => unreachable!(),
                };
                assert_eq!(
                    container["resources"][level]["ephemeral-storage"],
                    expected_storage.to_string(),
                    "{role} {level}"
                );
            }
        }
        let volume_limit = |name| {
            pod["volumes"]
                .as_array()
                .unwrap()
                .iter()
                .find(|v| v["name"] == name)
                .unwrap()["emptyDir"]["sizeLimit"]
                .clone()
        };
        if platform.is_some() {
            assert_eq!(volume_limit("workspace"), "3Gi");
            assert_eq!(volume_limit("buildkit-state"), "30Gi");
            assert_eq!(volume_limit("work"), "1Gi");
        } else {
            assert_eq!(volume_limit("work"), "6Gi");
        }
    }
}

#[test]
fn default_buildkit_budget_is_not_duplicated_onto_the_runner() {
    let workload = serde_json::to_value(
        resources::pod(&build(), &pool(), Some("linux/amd64"), Default::default()).unwrap(),
    )
    .unwrap();
    let pod = &workload["spec"];
    assert_eq!(pod["containers"][0]["resources"]["requests"]["cpu"], "250m");
    assert_eq!(
        pod["containers"][0]["resources"]["requests"]["memory"],
        "256Mi"
    );
    assert_eq!(pod["containers"][1]["resources"]["requests"]["cpu"], "1");
    assert_eq!(
        pod["containers"][1]["resources"]["requests"]["memory"],
        "2Gi"
    );
    let runner_storage = pod["containers"][0]["resources"]["requests"]["ephemeral-storage"]
        .as_str()
        .unwrap()
        .parse::<u64>()
        .unwrap();
    let buildkit_storage = pod["containers"][1]["resources"]["requests"]["ephemeral-storage"]
        .as_str()
        .unwrap()
        .parse::<u64>()
        .unwrap();
    assert_eq!(buildkit_storage, 20_u64 << 30);
    assert_eq!(
        runner_storage + buildkit_storage,
        31_u64 << 30,
        "running Pod reserves the retained 10Gi workspace plus 1Gi runner work and 20Gi BuildKit state"
    );
}

#[test]
fn invalid_or_overflowing_storage_budgets_never_create_pods() {
    for storage in ["0", "-1Gi", "0.5Gi", "1m", "8Ei", "18446744073709551616Gi"] {
        let mut pool = pool();
        pool.spec.resources.source.ephemeral_storage = storage.into();
        assert!(
            resources::pod(&build(), &pool, Some("linux/amd64"), Default::default()).is_err(),
            "invalid storage {storage}"
        );
    }
    let mut pool = pool();
    pool.spec.resources.source.ephemeral_storage = "5Ei".into();
    pool.spec.resources.runner.ephemeral_storage = "5Ei".into();
    assert!(
        resources::pod(&build(), &pool, Some("linux/amd64"), Default::default()).is_err(),
        "retained workspace addition cannot overflow Kubernetes int64 quantities"
    );
}
#[test]
fn crd_uses_typed_source_manifest_identity() {
    let crds = crate::api::crds();
    let value = serde_json::to_value(&crds[1]).unwrap();
    let properties = &value["spec"]["versions"][0]["schema"]["openAPIV3Schema"]["properties"]["spec"]
        ["properties"];
    assert!(
        properties.get("snapshotId").is_none(),
        "removed snapshot identity must not create an untyped CRD property"
    );
    for name in [
        "executionId",
        "workspaceId",
        "projectId",
        "sourceManifestId",
    ] {
        assert_eq!(properties[name]["type"], "string", "identity {name}");
        assert_eq!(properties[name]["format"], "uuid", "identity {name}");
    }
}

#[test]
fn crd_fences_publication_mode_and_cancellation() {
    let crds = crate::api::crds();
    let value = serde_json::to_value(&crds[1]).unwrap();
    let platforms = &value["spec"]["versions"][0]["schema"]["openAPIV3Schema"]["properties"]["spec"]
        ["properties"]["platforms"];
    assert!(platforms.get("uniqueItems").is_none());
    assert_eq!(platforms["x-kubernetes-list-type"], "set");
    let rules=value["spec"]["versions"][0]["schema"]["openAPIV3Schema"]["properties"]["spec"]["x-kubernetes-validations"].as_array().unwrap();
    assert!(
        rules
            .iter()
            .any(|r| r["rule"] == "self.publishOnly == oldSelf.publishOnly")
    );
    assert!(
        rules
            .iter()
            .any(|r| r["rule"] == "!oldSelf.cancelRequested || self.cancelRequested")
    );
}

#[test]
fn source_init_has_exclusive_auth_and_no_persistent_cache() {
    let value = serde_json::to_value(
        resources::pod(&build(), &pool(), Some("linux/arm64"), Default::default()).unwrap(),
    )
    .unwrap();
    let pod = &value["spec"];
    assert_eq!(pod["initContainers"][0]["name"], "source");
    assert_eq!(pod["initContainers"].as_array().unwrap().len(), 1);
    assert_eq!(pod["containers"][1]["name"], "buildkit");
    assert!(
        value["spec"].get("ttlSecondsAfterFinished").is_none(),
        "platform history survives a slower architecture"
    );
    let source_mounts = pod["initContainers"][0]["volumeMounts"].as_array().unwrap();
    assert!(
        source_mounts.iter().all(|v| v["name"] != "task"),
        "Git initializer never reads push credentials"
    );
    let runner_mounts = pod["containers"][0]["volumeMounts"].as_array().unwrap();
    assert!(
        runner_mounts
            .iter()
            .all(|v| v["name"] != "source-auth" && v["name"] != "source-identity")
    );
    assert!(
        runner_mounts
            .iter()
            .any(|v| v["name"] == "workspace" && v["readOnly"] == true)
    );
    assert!(
        pod["volumes"]
            .as_array()
            .unwrap()
            .iter()
            .all(|v| v.get("persistentVolumeClaim").is_none())
    );
}

#[test]
fn trust_volume_projects_only_public_ca_for_build_and_publish() {
    for platform in [Some("linux/amd64"), None] {
        let workload = resources::pod(&build(), &pool(), platform, Default::default()).unwrap();
        let pod = workload.spec.unwrap();
        let secret = pod
            .volumes
            .unwrap()
            .into_iter()
            .find(|volume| volume.name == "ca")
            .unwrap()
            .secret
            .unwrap();
        assert_eq!(secret.secret_name.as_deref(), Some("ca"));
        let items = secret
            .items
            .expect("shared TLS Secrets require a public CA allowlist");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].key, "ca.crt");
        assert_eq!(items[0].path, "ca.crt");
        assert_ne!(secret.optional, Some(true));
    }
}

#[test]
fn image_status_owns_a_bounded_pod_uid_ledger() {
    let crds = crate::api::crds();
    let crd = serde_json::to_value(&crds[1]).unwrap();
    let ledger = &crd["spec"]["versions"][0]["schema"]["openAPIV3Schema"]["properties"]["status"]["properties"]
        ["podOwnership"];
    assert_eq!(ledger["properties"]["imageBuildUid"]["type"], "string");
    assert_eq!(ledger["properties"]["pods"]["maxItems"], 6);
    for field in ["name", "uid", "platform", "stopped"] {
        assert!(
            ledger["properties"]["pods"]["items"]["properties"]
                .get(field)
                .is_some(),
            "missing {field}"
        );
    }
}

#[test]
fn publisher_blob_staging_has_a_writable_disk_volume() {
    let workload = resources::pod(&build(), &pool(), None, Default::default()).unwrap();
    let pod = workload.spec.unwrap();
    let worker = &pod.containers[0];
    let staging = worker
        .volume_mounts
        .as_ref()
        .unwrap()
        .iter()
        .find(|mount| mount.mount_path == crate::publisher::TEMPORARY_DIRECTORY)
        .expect("publisher blob staging directory has a volume mount");
    assert!(
        !staging.read_only.unwrap_or(false),
        "publisher must create blob verification files on a writable volume"
    );
    let volume = pod
        .volumes
        .as_ref()
        .unwrap()
        .iter()
        .find(|volume| volume.name == staging.name)
        .unwrap();
    let disk = volume
        .empty_dir
        .as_ref()
        .expect("publication staging is task-local storage");
    assert!(
        disk.medium.as_deref().is_none_or(str::is_empty),
        "large image blobs must use disk rather than the bounded memory volume"
    );
    assert_eq!(
        worker
            .security_context
            .as_ref()
            .unwrap()
            .read_only_root_filesystem,
        Some(true)
    );
    let source = worker
        .volume_mounts
        .as_ref()
        .unwrap()
        .iter()
        .find(|mount| mount.name == "workspace")
        .unwrap();
    assert_eq!(source.read_only, Some(true));
}
