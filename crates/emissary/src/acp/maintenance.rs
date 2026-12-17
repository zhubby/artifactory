//! [INPUT]: 依赖节点管理员的资源目录、已授权动作 ID 与会话撤销。
//! [OUTPUT]: 按项目并发复验受管依赖。完整交付后报告命中文件数与字节数。
//! [POS]: ACP 受管维护工具的本机文件与回执边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::config::{Config, atomic_json, private_dir};
use anyhow::{Context, Result, ensure};
use artifactory_emissary_protocol::maintenance::{
    Action, MAX_DEPENDENCY_BYTES, MAX_RESOURCES, Receipt, valid_resource_id,
};
use artifactory_emissary_protocol::ota::valid_digest;
use cap_fs_ext::{DirExt, FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
use cap_std::fs::{Dir, DirBuilder, OpenOptions};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const EMERGENCY_WRITE_RESERVE: u64 = 8 << 20;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Settings {
    pub caches: BTreeSet<String>,
    pub dependencies: BTreeMap<String, Dependency>,
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    pub emergency_caches: BTreeSet<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Dependency {
    pub version: String,
    pub sha256: String,
    pub project_id: Uuid,
}

impl Settings {
    pub(crate) fn catalog(&self) -> Vec<Action> {
        self.caches
            .iter()
            .map(|id| Action::ReclaimCache { id: id.clone() })
            .chain(
                self.dependencies
                    .iter()
                    .map(|(id, entry)| Action::PrepareDependency {
                        id: id.clone(),
                        project_id: entry.project_id,
                        version: entry.version.clone(),
                        sha256: entry.sha256.clone(),
                    }),
            )
            .collect()
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.caches.is_empty() && self.dependencies.is_empty()
    }

    pub(crate) fn validate(&self) -> Result<()> {
        ensure!(
            self.caches.len() + self.dependencies.len() <= MAX_RESOURCES,
            "too many managed maintenance resources"
        );
        ensure!(
            self.emergency_caches.is_subset(&self.caches),
            "emergency cache must be registered"
        );
        ensure!(
            self.caches
                .iter()
                .chain(self.dependencies.keys())
                .all(|id| valid_resource_id(id)),
            "invalid managed maintenance resource ID"
        );
        ensure!(
            self.dependencies
                .values()
                .all(|entry| valid_resource_id(&entry.version)
                    && valid_digest(&entry.sha256)
                    && !entry.project_id.is_nil()),
            "invalid managed dependency version or digest"
        );
        Ok(())
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Record {
    action: Action,
    before_bytes: u64,
    retired: bool,
    receipt: Option<Receipt>,
}

struct Layout {
    root: PathBuf,
    base: PathBuf,
    dir: Dir,
    device: u64,
}

impl Layout {
    fn open(root: &Path) -> Result<Self> {
        let root = fs::canonicalize(root)?;
        let dir = Dir::open_ambient_dir(&root, cap_std::ambient_authority())?;
        let device = dir.dir_metadata()?.dev();
        match dir.open_dir_nofollow("work") {
            Ok(work) => ensure!(
                work.dir_metadata()?.dev() == device,
                "managed cache is on another volume than build work"
            ),
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        let base = root.join("maintenance");
        let dir = managed_directory(&dir, "maintenance", device)?;
        Ok(Self {
            root,
            base,
            dir,
            device,
        })
    }

    fn directory(&self, name: &str) -> Result<Dir> {
        managed_directory(&self.dir, name, self.device)
    }
}

fn managed_directory(parent: &Dir, name: &str, device: u64) -> Result<Dir> {
    let dir = match parent.open_dir_nofollow(name) {
        Ok(dir) => dir,
        Err(error) if error.kind() == ErrorKind::NotFound => {
            let builder = DirBuilder::new();
            #[cfg(unix)]
            let builder = {
                use cap_std::fs::DirBuilderExt;
                let mut builder = builder;
                builder.mode(0o700);
                builder
            };
            match parent.create_dir_with(name, &builder) {
                Ok(()) => {}
                Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error.into()),
            }
            parent.open_dir_nofollow(name)?
        }
        Err(error) => return Err(error.into()),
    };
    ensure!(
        dir.dir_metadata()?.dev() == device,
        "managed resource is on another volume"
    );
    Ok(dir)
}

fn regular_file(dir: &Dir, path: &str, device: u64) -> Result<fs::File> {
    let metadata = dir.symlink_metadata(path)?;
    ensure!(
        metadata.is_file(),
        "managed resource must be a regular file"
    );
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    let file = dir.open_with(path, &options)?;
    let metadata = file.metadata()?;
    ensure!(
        metadata.is_file() && metadata.dev() == device && metadata.nlink() == 1,
        "invalid managed file identity"
    );
    Ok(file.into_std())
}

struct ManagedLock(fs::File);

impl Drop for ManagedLock {
    fn drop(&mut self) {
        // 并行 fork 可暂时继承描述符，关闭本句柄前先释放独占权。
        let _ = fs2::FileExt::unlock(&self.0);
    }
}

fn lock(dir: &Dir, name: &str, device: u64) -> Result<ManagedLock> {
    let mut options = OpenOptions::new();
    options
        .read(true)
        .write(true)
        .create(true)
        .follow(FollowSymlinks::No);
    #[cfg(unix)]
    {
        use cap_std::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = dir.open_with(name, &options)?;
    let metadata = file.metadata()?;
    ensure!(
        metadata.is_file() && metadata.dev() == device && metadata.nlink() == 1,
        "invalid managed lock file"
    );
    let file = file.into_std();
    fs2::FileExt::try_lock_exclusive(&file).context("managed resource is busy")?;
    Ok(ManagedLock(file))
}

fn check_canceled(cancel: &CancellationToken) -> Result<()> {
    ensure!(!cancel.is_cancelled(), "maintenance authorization ended");
    Ok(())
}

fn sync_directory(dir: &Dir) -> Result<()> {
    #[cfg(unix)]
    dir.open(".")?.sync_all()?;
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

pub(crate) async fn restore_write_reserve(cfg: &Config, cancel: &CancellationToken) {
    if cfg.acp.maintenance.emergency_caches.is_empty() {
        return;
    }
    let root = cfg.root.clone();
    let settings = cfg.acp.maintenance.clone();
    let cancel = cancel.clone();
    let result = tokio::task::spawn_blocking(move || {
        settings.validate()?;
        reclaim_emergency(
            &root,
            &settings.emergency_caches,
            &cancel,
            EMERGENCY_WRITE_RESERVE,
        )
    })
    .await;
    match result {
        Ok(Ok(_)) => {}
        Ok(Err(error)) => eprintln!("ACP emergency cache recovery failed: {error}"),
        Err(error) => eprintln!("ACP emergency cache recovery worker failed: {error}"),
    }
}

fn reclaim_emergency(
    root: &Path,
    allowed: &BTreeSet<String>,
    cancel: &CancellationToken,
    reserve: u64,
) -> Result<usize> {
    if cancel.is_cancelled() || fs2::available_space(root)? >= reserve {
        return Ok(0);
    }
    let layout = Layout::open(root)?;
    let locks = layout.directory("locks")?;
    let cache = layout.directory("cache")?;
    let mut reclaimed = 0;
    for id in allowed {
        let before = fs2::available_space(root)?;
        if before >= reserve || cancel.is_cancelled() {
            break;
        }
        let Ok(_resource) = lock(&locks, &format!("resource-{id}"), layout.device) else {
            continue;
        };
        let Ok(file) = regular_file(&cache, id, layout.device) else {
            continue;
        };
        drop(file);
        check_canceled(cancel)?;
        // 完整满盘时只删除本机预授权的缓存。此路径无需写入新工单。
        cache.remove_file(id)?;
        sync_directory(&cache)?;
        let after = fs2::available_space(root)?;
        reclaimed += 1;
        eprintln!("ACP emergency cache recovered: {id}, free bytes {before} -> {after}");
    }
    Ok(reclaimed)
}

pub(crate) async fn execute(
    cfg: &Config,
    operation_id: Uuid,
    action: &Action,
    cancel: &CancellationToken,
) -> Result<Receipt> {
    let root = cfg.root.clone();
    let settings = cfg.acp.maintenance.clone();
    let action = action.clone();
    let cancel = cancel.clone();
    tokio::task::spawn_blocking(move || {
        execute_action(&root, &settings, operation_id, action, &cancel)
    })
    .await?
}

fn execute_action(
    root: &Path,
    settings: &Settings,
    operation_id: Uuid,
    action: Action,
    cancel: &CancellationToken,
) -> Result<Receipt> {
    ensure!(
        !operation_id.is_nil(),
        "maintenance operation ID is required"
    );
    settings.validate()?;
    let id = match &action {
        Action::ReclaimCache { id } => {
            ensure!(settings.caches.contains(id), "cache ID is unavailable");
            id
        }
        Action::PrepareDependency {
            id,
            project_id,
            version,
            sha256,
        } => {
            ensure!(
                settings.dependencies.get(id).is_some_and(|entry| {
                    entry.project_id == *project_id
                        && entry.version == *version
                        && entry.sha256 == *sha256
                }),
                "dependency ID is unavailable"
            );
            id
        }
    };
    check_canceled(cancel)?;
    let layout = Layout::open(root)?;
    let locks = layout.directory("locks")?;
    let _journal_lock = lock(&locks, "journal", layout.device)?;
    let _resource_lock = lock(&locks, &format!("resource-{id}"), layout.device)?;
    let journal = layout.directory("journal")?;
    let filename = format!("{operation_id}.json");
    let record_path = layout.base.join("journal").join(&filename);
    let mut record = match regular_file(&journal, &filename, layout.device) {
        Ok(file) => {
            ensure!(
                file.metadata()?.len() <= 4096,
                "maintenance record exceeds limit"
            );
            let record: Record = serde_json::from_reader(file)?;
            ensure!(
                record.action == action,
                "maintenance request input conflict"
            );
            if let Some(receipt) = record.receipt {
                return Ok(receipt);
            }
            record
        }
        Err(error) if missing(&error) => {
            let record = Record {
                action: action.clone(),
                before_bytes: fs2::available_space(&layout.root)?,
                retired: false,
                receipt: None,
            };
            atomic_json(&record_path, &record)?;
            record
        }
        Err(error) => return Err(error),
    };
    check_canceled(cancel)?;
    let receipt = match &action {
        Action::ReclaimCache { id } => {
            reclaim(&layout, operation_id, id, &mut record, &record_path, cancel)?
        }
        Action::PrepareDependency { id, .. } => {
            prepare(&layout, id, &settings.dependencies[id], cancel)?
        }
    };
    record.receipt = Some(receipt.clone());
    atomic_json(&record_path, &record)?;
    Ok(receipt)
}

fn missing(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<std::io::Error>()
        .is_some_and(|error| error.kind() == ErrorKind::NotFound)
}

fn reclaim(
    layout: &Layout,
    operation_id: Uuid,
    id: &str,
    record: &mut Record,
    record_path: &Path,
    cancel: &CancellationToken,
) -> Result<Receipt> {
    let cache = layout.directory("cache")?;
    let retired = layout.directory("retired")?;
    let tombstone = operation_id.to_string();
    if !record.retired {
        match regular_file(&retired, &tombstone, layout.device) {
            Ok(_) => {}
            Err(error) if missing(&error) => match regular_file(&cache, id, layout.device) {
                Ok(file) => {
                    drop(file);
                    check_canceled(cancel)?;
                    cache.rename(id, &retired, &tombstone)?;
                }
                Err(error) if missing(&error) => {}
                Err(error) => return Err(error),
            },
            Err(error) => return Err(error),
        }
        sync_directory(&cache)?;
        sync_directory(&retired)?;
        // 先持久记录转移，再删除。重放时保留新写入同名缓存。
        record.retired = true;
        atomic_json(record_path, record)?;
    }
    match retired.remove_file(&tombstone) {
        Ok(()) => {}
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    sync_directory(&retired)?;
    Ok(Receipt::ReclaimCache {
        id: id.to_owned(),
        before_bytes: record.before_bytes,
        after_bytes: fs2::available_space(&layout.root)?,
    })
}

fn dependency_filename(id: &str, entry: &Dependency) -> String {
    format!(
        "{id}-{}-{}-{}",
        entry.project_id, entry.version, entry.sha256
    )
}

fn prepare(
    layout: &Layout,
    id: &str,
    entry: &Dependency,
    cancel: &CancellationToken,
) -> Result<Receipt> {
    let ready = layout.directory("dependencies")?;
    let filename = dependency_filename(id, entry);
    let size_bytes = match regular_file(&ready, &filename, layout.device) {
        Ok(file) => verified_copy(file, &mut std::io::sink(), &entry.sha256, cancel)?,
        Err(error) if missing(&error) => {
            let inbox = layout.directory("inbox")?;
            let file = regular_file(&inbox, &filename, layout.device)?;
            let mut staging = tempfile::NamedTempFile::new_in(layout.base.join("dependencies"))?;
            let size = verified_copy(file, &mut staging, &entry.sha256, cancel)?;
            staging.as_file().sync_all()?;
            check_canceled(cancel)?;
            staging.persist_noclobber(layout.base.join("dependencies").join(&filename))?;
            sync_directory(&ready)?;
            size
        }
        Err(error) => return Err(error),
    };
    Ok(Receipt::PrepareDependency {
        id: id.to_owned(),
        version: entry.version.clone(),
        sha256: entry.sha256.clone(),
        size_bytes,
    })
}

fn verified_copy(
    file: fs::File,
    destination: &mut impl Write,
    expected: &str,
    cancel: &CancellationToken,
) -> Result<u64> {
    let size = file.metadata()?.len();
    ensure!(
        size <= MAX_DEPENDENCY_BYTES,
        "managed dependency exceeds limit"
    );
    let mut file = file.take(MAX_DEPENDENCY_BYTES + 1);
    let mut digest = Sha256::new();
    let mut bytes = 0;
    let mut buffer = vec![0; 64 * 1024];
    loop {
        check_canceled(cancel)?;
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        bytes += count as u64;
        ensure!(bytes <= size, "managed dependency changed while reading");
        digest.update(&buffer[..count]);
        destination.write_all(&buffer[..count])?;
    }
    ensure!(
        bytes == size && hex::encode(digest.finalize()) == expected,
        "managed dependency digest mismatch"
    );
    Ok(bytes)
}

pub(crate) struct StagedDependencies {
    pub directory: PathBuf,
    pub files: usize,
    pub bytes: u64,
}

pub(crate) async fn stage_dependencies(
    cfg: &Config,
    project: &str,
    attempt: &Path,
    cancel: &CancellationToken,
) -> Result<Option<StagedDependencies>> {
    if project.is_empty() || cfg.acp.maintenance.dependencies.is_empty() {
        return Ok(None);
    }
    let project = Uuid::parse_str(project).context("invalid dependency project ID")?;
    let entries: Vec<_> = cfg
        .acp
        .maintenance
        .dependencies
        .iter()
        .filter(|(_, entry)| entry.project_id == project)
        .map(|(id, entry)| (id.clone(), entry.clone()))
        .collect();
    if entries.is_empty() || !cfg.root.join("maintenance/dependencies").try_exists()? {
        return Ok(None);
    }
    let root = cfg.root.clone();
    let destination = attempt.join("managed-dependencies");
    let cancel = cancel.clone();
    let ready_files = tokio::task::spawn_blocking(move || {
        let layout = Layout::open(&root)?;
        let ready = layout.directory("dependencies")?;
        let mut files = Vec::new();
        for (id, entry) in entries {
            let filename = dependency_filename(&id, &entry);
            let file = match regular_file(&ready, &filename, layout.device) {
                Ok(file) => file,
                Err(error) if missing(&error) => continue,
                Err(error) => return Err(error),
            };
            files.push((id, entry.sha256, file));
        }
        Ok::<_, anyhow::Error>(files)
    })
    .await??;
    if ready_files.is_empty() {
        return Ok(None);
    }
    check_canceled(&cancel)?;
    private_dir(&destination)?;
    // 每个构建最多两个复制任务。全部复验后才将临时文件改为登记名。
    let mut workers = tokio::task::JoinSet::new();
    let mut staged = Vec::new();
    let mut bytes = 0;
    let mut files = ready_files.into_iter();
    let cancellation = cancel.child_token();
    loop {
        while workers.len() < 2 {
            let Some((id, digest, file)) = files.next() else {
                break;
            };
            let directory = destination.clone();
            let token = cancellation.clone();
            workers.spawn_blocking(move || {
                let mut staging = tempfile::NamedTempFile::new_in(&directory)?;
                let size = verified_copy(file, &mut staging, &digest, &token)?;
                Ok::<_, anyhow::Error>((id, staging, size))
            });
        }
        let Some(result) = workers.join_next().await else {
            break;
        };
        match result
            .map_err(anyhow::Error::from)
            .and_then(|result| result)
        {
            Ok((id, file, size)) => {
                staged.push((id, file));
                bytes += size;
            }
            Err(error) => {
                // 等待同一任务的阻塞复制退出，避免清理与写入并发。
                cancellation.cancel();
                while workers.join_next().await.is_some() {}
                return Err(error);
            }
        }
    }
    check_canceled(&cancel)?;
    let count = staged.len();
    for (id, file) in staged {
        file.persist_noclobber(destination.join(id))?;
    }
    Ok(Some(StagedDependencies {
        directory: destination,
        files: count,
        bytes,
    }))
}

#[cfg(test)]
#[path = "maintenance_tests.rs"]
mod tests;
