//! [INPUT]: 发行构建内嵌的 Pi ZIP 与设备服务账户的受管根目录。
//! [OUTPUT]: 校验并发布 Pi 组件目录，生成 Node 可识别的读取权限路径。
//! [POS]: 首次安装与 OTA 运行程序共用的本机组件准备入口。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{IsolationLauncher, LocalAdapter};
use crate::config::private_dir;
use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs::{self, File, OpenOptions},
    io::{self, BufWriter, Cursor, Read, Write},
    path::{Component, Path, PathBuf},
};
use zip::ZipArchive;

const MAX_FILES: usize = 20_000;
const MAX_EXPANDED_BYTES: u64 = 512 << 20;
const ENTRYPOINT: &str = "adapter/index.mjs";
const NODE: &str = if cfg!(windows) { "node.exe" } else { "node" };

pub(crate) struct Bundle {
    directory: PathBuf,
}

impl Bundle {
    pub(crate) fn adapter(self) -> Result<LocalAdapter> {
        let canonical = self.directory.canonicalize()?;
        let node = canonical.join(NODE);
        let directory = node_bundle_path(&canonical)?;
        let entrypoint = directory.join(ENTRYPOINT);
        let mut env = std::collections::BTreeMap::new();
        #[cfg(windows)]
        for key in ["SystemRoot", "WINDIR"] {
            if let Ok(value) = std::env::var(key) {
                env.insert(key.into(), value);
            }
        }
        // 运行时使用绝对路径，只继承显式配置的变量。
        env.insert("NODE_NO_WARNINGS".into(), "1".into());
        Ok(LocalAdapter {
            id: "pi".into(),
            executable: node.clone(),
            args: vec![
                entrypoint
                    .to_str()
                    .context("invalid Pi bundle path")?
                    .to_owned(),
            ],
            env,
            model_endpoints: vec!["https://artifactory-managed.invalid".parse()?],
            isolation: IsolationLauncher {
                executable: node,
                args: Vec::new(),
            },
            bundled_pi: Some(directory),
            model_scope: None,
            preflight_mcp: true,
        })
    }
}

fn node_bundle_path(canonical: &Path) -> Result<PathBuf> {
    #[cfg(windows)]
    {
        use std::path::Prefix;
        if matches!(
            canonical.components().next(),
            Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::VerbatimDisk(_))
        ) {
            // Node 在读取时剥离长路径前缀，登记权限时保留前缀。
            let path = canonical.to_str().context("invalid Pi bundle path")?;
            return Ok(PathBuf::from(&path[4..]));
        }
    }
    Ok(canonical.to_owned())
}

pub(crate) fn prepare(root: &Path) -> Result<Option<Bundle>> {
    let Some(bytes) = embedded_bundle() else {
        return Ok(None);
    };
    install(root, bytes)
        .map(Some)
        .context("prepare bundled Pi ACP")
}

fn embedded_bundle() -> Option<&'static [u8]> {
    #[cfg(artifactory_bundled_pi)]
    {
        Some(include_bytes!(env!("ARTIFACTORY_PI_BUNDLE")))
    }
    #[cfg(not(artifactory_bundled_pi))]
    {
        None
    }
}

fn install(root: &Path, bytes: &[u8]) -> Result<Bundle> {
    let parent = root.join("bundled-pi");
    private_dir(&parent)?;
    ensure!(
        plain_directory(&fs::symlink_metadata(&parent)?),
        "invalid Pi component root"
    );
    let directory = parent.join(hex::encode(Sha256::digest(bytes)));
    let previous = match fs::symlink_metadata(&directory) {
        Ok(metadata) => {
            ensure!(plain_directory(&metadata), "invalid Pi component directory");
            true
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => false,
        Err(error) => return Err(error.into()),
    };
    let stage = if previous {
        None
    } else {
        Some(
            tempfile::Builder::new()
                .prefix("stage-")
                .tempdir_in(&parent)?,
        )
    };
    let target = stage
        .as_ref()
        .map_or(directory.as_path(), |stage| stage.path());
    let mut archive = ZipArchive::new(Cursor::new(bytes))?;
    ensure!(archive.len() <= MAX_FILES, "too many Pi component files");
    let mut paths = BTreeSet::new();
    let mut expanded = 0_u64;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index)?;
        let name = entry.name().to_owned();
        let path = Path::new(&name);
        ensure!(
            entry.is_file()
                && !entry.is_symlink()
                && safe_path(&name)
                && paths.insert(name.clone()),
            "invalid Pi component entry"
        );
        expanded = expanded
            .checked_add(entry.size())
            .context("Pi component size overflow")?;
        ensure!(expanded <= MAX_EXPANDED_BYTES, "Pi component is too large");
        let mut parent_path = target.to_owned();
        if let Some(parent) = path.parent() {
            for component in parent.components() {
                parent_path.push(component);
                if !previous {
                    private_dir(&parent_path)?;
                }
                ensure!(
                    plain_directory(&fs::symlink_metadata(&parent_path)?),
                    "invalid Pi entry parent"
                );
            }
        }
        let file = target.join(path);
        if previous {
            let metadata = fs::symlink_metadata(&file)?;
            ensure!(
                metadata.is_file() && !reparse(&metadata) && metadata.len() == entry.size(),
                "invalid cached Pi file"
            );
            ensure!(
                hash(File::open(file)?)? == hash(entry)?,
                "cached Pi component digest mismatch"
            );
        } else {
            let mut options = OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(if name == NODE { 0o700 } else { 0o600 });
            }
            let mut file = BufWriter::with_capacity(128 * 1024, options.open(file)?);
            let size = entry.size();
            ensure!(
                io::copy(&mut entry, &mut file)? == size,
                "invalid Pi entry size"
            );
            file.flush()?;
        }
    }
    ensure!(
        paths.contains(NODE) && paths.contains(ENTRYPOINT),
        "Pi bundle is incomplete"
    );
    if let Some(stage) = stage {
        // 组件可从已签名的程序重新生成。进程启动前校验归档，重启时复核磁盘内容。
        fs::rename(stage.path(), &directory)?;
        #[cfg(unix)]
        File::open(&parent)?.sync_all()?;
    }
    Ok(Bundle { directory })
}

fn safe_path(name: &str) -> bool {
    !name.is_empty()
        && name.split('/').all(|part| {
            !part.is_empty()
                && part != "."
                && part != ".."
                && !part.ends_with(['.', ' '])
                && !part.contains(['\\', ':', '\0'])
                && matches!(
                    Path::new(part).components().next(),
                    Some(Component::Normal(_))
                )
        })
}

fn plain_directory(metadata: &fs::Metadata) -> bool {
    metadata.is_dir() && !reparse(metadata)
}

fn reparse(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        let _ = metadata;
        false
    }
}

fn hash(mut source: impl Read) -> Result<[u8; 32]> {
    let mut digest = Sha256::new();
    io::copy(&mut source, &mut digest)?;
    Ok(digest.finalize().into())
}

#[cfg(test)]
mod tests {
    use super::{ENTRYPOINT, NODE, install};
    use std::{
        fs,
        io::{Cursor, Write},
    };
    use zip::{ZipWriter, write::SimpleFileOptions};

    #[cfg(windows)]
    #[test]
    fn node_bundle_path_matches_windows_permission_lookup() {
        use super::node_bundle_path;
        use std::path::Path;

        let canonical = Path::new(r"\\?\C:\Pi Bundle\verified");
        assert_eq!(
            node_bundle_path(canonical).unwrap(),
            Path::new(r"C:\Pi Bundle\verified")
        );
    }

    fn bundle(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        for (path, bytes) in entries {
            zip.start_file(*path, SimpleFileOptions::default()).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    #[test]
    fn bundle_reuses_only_verified_content() {
        let root = tempfile::tempdir().unwrap();
        let bytes = bundle(&[(NODE, b"node"), (ENTRYPOINT, b"test")]);
        let active = install(root.path(), &bytes).unwrap();
        assert_eq!(
            install(root.path(), &bytes).unwrap().directory,
            active.directory
        );
        fs::write(active.directory.join(ENTRYPOINT), b"oops").unwrap();
        assert!(install(root.path(), &bytes).is_err());
    }

    #[test]
    fn invalid_bundle_leaves_no_installation() {
        let root = tempfile::tempdir().unwrap();
        for name in [
            "../escape",
            "adapter/../escape",
            "/escape",
            "adapter/x:stream",
        ] {
            let bytes = bundle(&[
                (NODE, b"node"),
                (ENTRYPOINT, b"adapter"),
                (name, b"invalid"),
            ]);
            assert!(install(root.path(), &bytes).is_err(), "{name}");
            assert!(
                fs::read_dir(root.path().join("bundled-pi"))
                    .unwrap()
                    .next()
                    .is_none(),
                "{name}"
            );
        }
    }
}
