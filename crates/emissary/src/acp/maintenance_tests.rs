//! [INPUT]: 隔离节点目录、登记资源、受管锁与取消信号。
//! [OUTPUT]: 验证缓存回收、任务重放、项目隔离、依赖完整性与复用统计。
//! [POS]: ACP 维护和原生构建共用的本地缓存回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;

#[cfg(unix)]
#[test]
fn releases_managed_lock_while_descriptor_is_inherited() {
    let root = tempfile::tempdir().unwrap();
    let layout = Layout::open(root.path()).unwrap();
    let locks = layout.directory("locks").unwrap();
    for name in ["journal", "resource-browser"] {
        let owner = lock(&locks, name, layout.device).unwrap();
        let inherited = owner.0.try_clone().unwrap();
        assert!(lock(&locks, name, layout.device).is_err());
        drop(owner);
        let next = lock(&locks, name, layout.device).unwrap();
        drop(inherited);
        assert!(lock(&locks, name, layout.device).is_err());
        drop(next);
    }
}

fn test_policy(root: &Path) -> Settings {
    private_dir(&root.join("maintenance/cache")).unwrap();
    Settings {
        caches: BTreeSet::from(["browser".into()]),
        ..Default::default()
    }
}

#[test]
fn replay_and_active_lock_preserve_new_cache() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let settings = test_policy(root);
    let cache = root.join("maintenance/cache/browser");
    fs::write(&cache, vec![1; 4096]).unwrap();
    let action = Action::ReclaimCache {
        id: "browser".into(),
    };
    let cancel = CancellationToken::new();
    let layout = Layout::open(root).unwrap();
    let locks = layout.directory("locks").unwrap();
    let resource = lock(&locks, "resource-browser", layout.device).unwrap();
    let operation_id = Uuid::new_v4();
    assert!(execute_action(root, &settings, operation_id, action.clone(), &cancel).is_err());
    assert!(cache.exists());
    drop(resource);
    let receipt = execute_action(root, &settings, operation_id, action.clone(), &cancel).unwrap();
    assert!(!cache.exists());
    fs::write(&cache, b"regenerated").unwrap();
    assert_eq!(
        execute_action(root, &settings, operation_id, action, &cancel).unwrap(),
        receipt
    );
    assert_eq!(fs::read(&cache).unwrap(), b"regenerated");
}

#[test]
fn emergency_reclaim_skips_busy_and_unlisted_files() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let layout = Layout::open(root).unwrap();
    let locks = layout.directory("locks").unwrap();
    let cache = layout.directory("cache").unwrap();
    for id in ["busy", "disposable", "unlisted"] {
        cache.write(id, b"cache").unwrap();
    }
    let _busy = lock(&locks, "resource-busy", layout.device).unwrap();
    let allowed = BTreeSet::from(["busy".into(), "disposable".into()]);
    assert_eq!(
        reclaim_emergency(root, &allowed, &CancellationToken::new(), u64::MAX).unwrap(),
        1
    );
    assert!(cache.exists("busy"));
    assert!(!cache.exists("disposable"));
    assert!(cache.exists("unlisted"));
}

#[tokio::test]
async fn only_authorized_attempts_stage_verified_dependencies() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let dependency = Dependency {
        version: "v1".into(),
        sha256: hex::encode(Sha256::digest(b"valid bytes")),
        project_id: Uuid::new_v4(),
    };
    let project_id = dependency.project_id;
    let version = dependency.version.clone();
    let sha256 = dependency.sha256.clone();
    let filename = dependency_filename("formatter", &dependency);
    let settings = Settings {
        dependencies: BTreeMap::from([("formatter".into(), dependency)]),
        ..Default::default()
    };
    let inbox = root.join("maintenance/inbox");
    private_dir(&inbox).unwrap();
    let incoming = inbox.join(&filename);
    fs::write(&incoming, b"invalid bytes").unwrap();
    let action = Action::PrepareDependency {
        id: "formatter".into(),
        project_id,
        version,
        sha256,
    };
    let id = Uuid::new_v4();
    let cancel = CancellationToken::new();
    let prepared = root.join("maintenance/dependencies").join(&filename);
    assert!(execute_action(root, &settings, id, action.clone(), &cancel).is_err());
    assert!(!prepared.exists());
    fs::write(&incoming, b"valid bytes").unwrap();
    execute_action(root, &settings, id, action, &cancel).unwrap();
    assert_eq!(fs::read(&prepared).unwrap(), b"valid bytes");

    let mut cfg = Config {
        root: root.into(),
        acp: super::super::AcpSettings {
            maintenance: settings,
            ..Default::default()
        },
        ..Default::default()
    };
    let attempt = root.join("attempt");
    assert!(
        stage_dependencies(&cfg, &Uuid::new_v4().to_string(), &attempt, &cancel)
            .await
            .unwrap()
            .is_none()
    );
    let project = project_id.to_string();
    let staged = stage_dependencies(&cfg, &project, &attempt, &cancel)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        fs::read(staged.directory.join("formatter")).unwrap(),
        b"valid bytes"
    );
    for id in ["compiler", "sdk"] {
        let entry = cfg.acp.maintenance.dependencies["formatter"].clone();
        fs::copy(
            &prepared,
            root.join("maintenance/dependencies")
                .join(dependency_filename(id, &entry)),
        )
        .unwrap();
        cfg.acp.maintenance.dependencies.insert(id.into(), entry);
    }
    let second = stage_dependencies(&cfg, &project, &root.join("another-attempt"), &cancel)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(second.files, 3);
    assert_eq!(second.bytes, 3 * b"valid bytes".len() as u64);
    for id in ["compiler", "formatter", "sdk"] {
        assert_eq!(fs::read(second.directory.join(id)).unwrap(), b"valid bytes");
    }
    fs::write(second.directory.join("formatter"), b"local edits").unwrap();
    assert_eq!(fs::read(&prepared).unwrap(), b"valid bytes");
    fs::write(&prepared, b"corrupted").unwrap();
    assert!(
        stage_dependencies(&cfg, &project, &root.join("second-attempt"), &cancel)
            .await
            .is_err()
    );
    assert!(
        !root
            .join("second-attempt/managed-dependencies/compiler")
            .exists()
    );
    assert!(
        !root
            .join("second-attempt/managed-dependencies/sdk")
            .exists()
    );
}

#[cfg(unix)]
#[test]
fn cache_symlink_remains_intact() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let settings = test_policy(root);
    let outside = root.join("unmanaged");
    fs::write(&outside, b"private").unwrap();
    let link = root.join("maintenance/cache/browser");
    std::os::unix::fs::symlink(&outside, &link).unwrap();
    assert!(
        execute_action(
            root,
            &settings,
            Uuid::new_v4(),
            Action::ReclaimCache {
                id: "browser".into()
            },
            &CancellationToken::new()
        )
        .is_err()
    );
    assert!(link.is_symlink());
    assert_eq!(fs::read(outside).unwrap(), b"private");
}
