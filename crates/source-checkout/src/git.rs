//! [INPUT]: 依赖短期凭据、系统路径、标准代理环境和私有临时目录。
//! [OUTPUT]: 在同一仓库授权范围内依次尝试凭据，对象传输按空闲计时。
//! [POS]: 检出引擎的唯一 Git 进程入口。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::diagnostics::{GitDiagnostic, GitFailure, GitFailureKind, classify_stderr};
use crate::{
    GitCredential, SourceCredential, repository_credential_origin, same_origin, validate_repository,
};
use anyhow::{Context, Result, bail, ensure};
use process_wrap::tokio::{CommandWrap, KillOnDrop};
use std::{
    collections::BTreeMap,
    ffi::OsString,
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{ExitStatus, Stdio},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::Instant,
};
use tokio_util::sync::CancellationToken;

pub const NULL: &str = if cfg!(windows) { "NUL" } else { "/dev/null" };
const OUTPUT_LIMIT: u64 = 16 * 1024 * 1024;

#[derive(Clone, Debug)]
pub struct Options {
    pub git: String,
    pub ca_file: PathBuf,
    pub auth_root: PathBuf,
    /// 拉取的空闲时限。其他 Git 命令使用总时限。
    pub timeout: Duration,
}
impl Default for Options {
    fn default() -> Self {
        Self {
            git: "git".into(),
            ca_file: PathBuf::new(),
            auth_root: std::env::temp_dir(),
            timeout: Duration::from_secs(120),
        }
    }
}

pub fn build_environment() -> BTreeMap<OsString, OsString> {
    [
        "PATH",
        "HOME",
        "USER",
        "LOGNAME",
        "SHELL",
        "LANG",
        "LC_ALL",
        "TZ",
        "TMPDIR",
        "TMP",
        "TEMP",
        "SystemRoot",
        "SYSTEMROOT",
        "SystemDrive",
        "WINDIR",
        "COMSPEC",
        "PATHEXT",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "JAVA_HOME",
        "ANDROID_HOME",
        "ANDROID_SDK_ROOT",
        "DEVELOPER_DIR",
        "SDKROOT",
        "CARGO_HOME",
        "RUSTUP_HOME",
        "GOPATH",
        "GOCACHE",
        "CC",
        "CXX",
        "PKG_CONFIG_PATH",
        "HTTP_PROXY",
        "http_proxy",
        "HTTPS_PROXY",
        "https_proxy",
        "ALL_PROXY",
        "all_proxy",
        "NO_PROXY",
        "no_proxy",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
        "NODE_EXTRA_CA_CERTS",
    ]
    .into_iter()
    .filter_map(|key| std::env::var_os(key).map(|value| (key.into(), value)))
    .collect()
}
pub fn private_dir(path: &Path) -> Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path)?;
    Ok(())
}
fn private_write(path: &Path, data: &[u8]) -> Result<()> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)?.write_all(data)?;
    Ok(())
}
pub fn askpass() -> bool {
    if std::env::var("ARTIFACTORY_GIT_ASKPASS").as_deref() != Ok("1") {
        return false;
    }
    let prompt = std::env::args().skip(1).collect::<Vec<_>>().join(" ");
    let expected = std::env::var("ARTIFACTORY_GIT_AUTH_ORIGIN").ok();
    let actual = prompt
        .split('\'')
        .nth(1)
        .and_then(|s| url::Url::parse(s).ok())
        .map(|u| u.origin().ascii_serialization());
    if expected.is_none() || expected != actual {
        println!();
        return true;
    }
    println!(
        "{}",
        std::env::var(if prompt.to_ascii_lowercase().contains("username") {
            "ARTIFACTORY_GIT_USERNAME"
        } else {
            "ARTIFACTORY_GIT_PASSWORD"
        })
        .unwrap_or_default()
    );
    true
}
fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

enum TransferProgress {
    PackDirectory(PathBuf),
    LfsLog(PathBuf),
}

impl TransferProgress {
    async fn bytes(&self) -> u64 {
        match self {
            Self::PackDirectory(path) => {
                let mut bytes: u64 = 0;
                if let Ok(mut entries) = tokio::fs::read_dir(path).await {
                    while let Ok(Some(entry)) = entries.next_entry().await {
                        let name = entry.file_name();
                        let name = name.to_string_lossy();
                        if (name.starts_with("tmp_pack_") || name.ends_with(".pack"))
                            && let Ok(metadata) = entry.metadata().await
                        {
                            bytes = bytes.saturating_add(metadata.len());
                        }
                    }
                }
                bytes
            }
            Self::LfsLog(path) => tokio::fs::metadata(path)
                .await
                .map_or(0, |metadata| metadata.len()),
        }
    }

    async fn wait_for_idle(&self, timeout: Duration, mut previous: u64) {
        let sample_interval = (timeout / 4).min(Duration::from_secs(1));
        let mut deadline = Instant::now() + timeout;
        loop {
            tokio::time::sleep_until(deadline.min(Instant::now() + sample_interval)).await;
            let current = self.bytes().await;
            let now = Instant::now();
            if current > previous {
                deadline = now + timeout;
            } else if now >= deadline {
                break;
            }
            previous = current;
        }
    }
}

pub(crate) struct Git<'a> {
    directory: tempfile::TempDir,
    options: Options,
    environment: BTreeMap<OsString, OsString>,
    repository: &'a str,
    credentials: Vec<&'a GitCredential>,
}
impl<'a> Git<'a> {
    pub(crate) fn isolate_index(&mut self) {
        self.environment.insert(
            "GIT_INDEX_FILE".into(),
            self.directory.path().join("index").into_os_string(),
        );
        let config = [
            ("core.sparseCheckout", OsString::from("false")),
            ("index.sparse", OsString::from("false")),
            ("core.splitIndex", OsString::from("false")),
            ("core.fsmonitor", OsString::from("false")),
            (
                "lfs.storage",
                self.directory.path().join("lfs").into_os_string(),
            ),
        ];
        self.environment
            .insert("GIT_CONFIG_COUNT".into(), config.len().to_string().into());
        for (index, (name, value)) in config.into_iter().enumerate() {
            self.environment
                .insert(format!("GIT_CONFIG_KEY_{index}").into(), name.into());
            self.environment
                .insert(format!("GIT_CONFIG_VALUE_{index}").into(), value);
        }
    }
    pub(crate) fn new(
        options: &Options,
        repository: &'a str,
        credentials: &'a [SourceCredential],
        inherited: Option<&str>,
    ) -> Result<Self> {
        validate_repository(repository)?;
        private_dir(&options.auth_root)?;
        let directory = tempfile::Builder::new()
            .prefix("git-auth-")
            .tempdir_in(&options.auth_root)?;
        let mut environment = build_environment();
        for key in [
            "HOME",
            "USERPROFILE",
            "XDG_CONFIG_HOME",
            "TMPDIR",
            "TMP",
            "TEMP",
            "APPDATA",
            "LOCALAPPDATA",
        ] {
            environment.insert(key.into(), directory.path().as_os_str().to_owned());
        }
        for (key, value) in [
            ("GIT_TERMINAL_PROMPT", "0"),
            ("GIT_CONFIG_NOSYSTEM", "1"),
            ("GIT_CONFIG_GLOBAL", NULL),
            ("GIT_LFS_SKIP_SMUDGE", "1"),
            ("GIT_ATTR_NOSYSTEM", "1"),
        ] {
            environment.insert(key.into(), value.into());
        }
        environment.insert("GIT_SSH_COMMAND".into(),format!("ssh -F {} -o BatchMode=yes -o IdentitiesOnly=yes -o IdentityFile=none -o IdentityAgent=none -o StrictHostKeyChecking=yes -o UserKnownHostsFile={} -o GlobalKnownHostsFile={}",quote(NULL),quote(NULL),quote(NULL)).into());
        if !options.ca_file.as_os_str().is_empty() {
            environment.insert(
                "GIT_SSL_CAINFO".into(),
                options.ca_file.as_os_str().to_owned(),
            );
        }
        Ok(Self {
            directory,
            options: options.clone(),
            environment,
            repository,
            credentials: select_credentials(repository, credentials, inherited),
        })
    }

    fn authenticate(
        &self,
        command: &mut Command,
        credential: &GitCredential,
    ) -> Result<Option<tempfile::TempDir>> {
        let repository = self.repository;
        match credential.kind.as_str() {
            "https" => {
                ensure!(
                    repository.starts_with("http://") || repository.starts_with("https://"),
                    "HTTPS credential does not match repository transport"
                );
                command
                    .env(
                        "ARTIFACTORY_GIT_AUTH_ORIGIN",
                        url::Url::parse(repository)?.origin().ascii_serialization(),
                    )
                    .env("GIT_ASKPASS", std::env::current_exe()?)
                    .env("ARTIFACTORY_GIT_ASKPASS", "1")
                    .env("ARTIFACTORY_GIT_USERNAME", &credential.username)
                    .env("ARTIFACTORY_GIT_PASSWORD", &credential.secret);
                Ok(None)
            }
            "ssh" => {
                ensure!(
                    !repository.starts_with("http://") && !repository.starts_with("https://"),
                    "SSH credential does not match repository transport"
                );
                ensure!(
                    !credential.known_hosts.trim().is_empty(),
                    "SSH host trust is required"
                );
                let directory = tempfile::Builder::new()
                    .prefix("ssh-")
                    .tempdir_in(self.directory.path())?;
                let key = directory.path().join("identity");
                let hosts = directory.path().join("known_hosts");
                private_write(&key, credential.secret.as_bytes())?;
                private_write(&hosts, credential.known_hosts.as_bytes())?;
                let trusted = format!(
                    "UserKnownHostsFile=\"{}\"",
                    hosts
                        .to_string_lossy()
                        .replace('\\', "/")
                        .replace('"', "\\\"")
                        .replace('%', "%%")
                );
                command.env("GIT_SSH_COMMAND",format!("ssh -F {} -i {} -o BatchMode=yes -o IdentitiesOnly=yes -o IdentityAgent=none -o StrictHostKeyChecking=yes -o GlobalKnownHostsFile={} -o {}",quote(NULL),quote(&key.to_string_lossy()),quote(NULL),quote(&trusted)));
                Ok(Some(directory))
            }
            _ => bail!("unsupported Git credential"),
        }
    }
    pub(crate) async fn output(
        &self,
        directory: &Path,
        args: &[&str],
        cancel: &CancellationToken,
    ) -> Result<(ExitStatus, Vec<u8>)> {
        self.output_with_input(directory, args, None, cancel).await
    }
    pub(crate) async fn output_with_input(
        &self,
        directory: &Path,
        args: &[&str],
        input: Option<&[u8]>,
        cancel: &CancellationToken,
    ) -> Result<(ExitStatus, Vec<u8>)> {
        let (status, bytes, _) = self
            .diagnosed_output(directory, args, input, None, cancel)
            .await?;
        Ok((status, bytes))
    }
    async fn diagnosed_output(
        &self,
        directory: &Path,
        args: &[&str],
        input: Option<&[u8]>,
        credential: Option<&GitCredential>,
        cancel: &CancellationToken,
    ) -> Result<(ExitStatus, Vec<u8>, GitDiagnostic)> {
        if cancel.is_cancelled() {
            return Err(GitFailure(GitFailureKind::Canceled).into());
        }
        let mut command = Command::new(&self.options.git);
        command
            .current_dir(directory)
            .env_clear()
            .envs(&self.environment)
            .arg("-c")
            .arg(format!("core.hooksPath={NULL}"))
            .args([
                "-c",
                "credential.helper=",
                "-c",
                "protocol.file.allow=never",
                "-c",
                "protocol.ext.allow=never",
                "-c",
                "http.followRedirects=false",
            ]);
        let _auth = match credential {
            Some(credential) => self.authenticate(&mut command, credential)?,
            None => None,
        };
        let progress = match args {
            ["fetch", ..] => {
                // 保留小 pack，使所有对象传输使用同一套进度采样。
                command.args(["-c", "fetch.unpackLimit=1"]);
                Some(TransferProgress::PackDirectory(
                    directory.join(".git").join("objects").join("pack"),
                ))
            }
            ["lfs", "fetch", ..] => {
                let log = self.directory.path().join("lfs-progress");
                command.env("GIT_LFS_PROGRESS", &log);
                Some(TransferProgress::LfsLog(log))
            }
            _ => None,
        };
        let initial = match &progress {
            Some(transfer) => transfer.bytes().await,
            None => 0,
        };
        command
            .args(args)
            .stdin(if input.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut wrap = CommandWrap::from(command);
        wrap.wrap(KillOnDrop);
        #[cfg(unix)]
        wrap.wrap(process_wrap::tokio::ProcessGroup::leader());
        #[cfg(windows)]
        wrap.wrap(process_wrap::tokio::JobObject);
        let mut child = wrap.spawn().context("start Git process")?;
        let stdout = child.stdout().take().context("Git stdout missing")?;
        let mut stderr = child.stderr().take().context("Git stderr missing")?;
        let stdin = child.stdin().take();
        let read = async {
            let mut bytes = Vec::new();
            stdout
                .take(OUTPUT_LIMIT + 1)
                .read_to_end(&mut bytes)
                .await?;
            ensure!(
                bytes.len() as u64 <= OUTPUT_LIMIT,
                "Git output exceeds limit"
            );
            Ok::<_, anyhow::Error>(bytes)
        };
        let write = async {
            if let (Some(mut stdin), Some(input)) = (stdin, input) {
                stdin.write_all(input).await?;
                stdin.shutdown().await?;
            }
            Ok::<_, anyhow::Error>(())
        };
        let diagnose = async {
            let mut retained = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                let count = stderr.read(&mut chunk).await?;
                if count == 0 {
                    break;
                }
                let keep = count.min((64 * 1024usize).saturating_sub(retained.len()));
                retained.extend_from_slice(&chunk[..keep]);
            }
            Ok::<_, anyhow::Error>(classify_stderr(&retained))
        };
        let operation = async {
            let (status, bytes, (), diagnostic) = tokio::try_join!(
                async { Ok::<_, anyhow::Error>(child.wait().await?) },
                read,
                write,
                diagnose
            )?;
            Ok::<_, anyhow::Error>((status, bytes, diagnostic))
        };
        let timeout = async {
            if let Some(transfer) = progress {
                transfer.wait_for_idle(self.options.timeout, initial).await;
            } else {
                tokio::time::sleep(self.options.timeout).await;
            }
        };
        let result = tokio::select! {
            result = operation => result,
            _ = cancel.cancelled() => Err(GitFailure(GitFailureKind::Canceled).into()),
            _ = timeout => Err(GitFailure(GitFailureKind::Timeout).into()),
        };
        if result.is_err() {
            let _ = child.start_kill();
            let _ = child.wait().await;
        }
        result
    }
    pub(crate) async fn run(
        &self,
        directory: &Path,
        args: &[&str],
        cancel: &CancellationToken,
    ) -> Result<Vec<u8>> {
        // 只有访问上游的命令需要凭据。每次启动只传入一个候选。
        let mut credentials: &[_] = match args {
            ["ls-remote" | "fetch", ..] | ["lfs", "fetch", ..] => &self.credentials,
            _ => &[],
        };
        loop {
            let credential = credentials.split_off_first().copied();
            let (status, bytes, diagnostic) = self
                .diagnosed_output(directory, args, None, credential, cancel)
                .await?;
            if status.success() {
                return Ok(bytes);
            }
            if !diagnostic.retry_credentials || credentials.is_empty() {
                return Err(GitFailure(diagnostic.kind).into());
            }
        }
    }
    pub(crate) fn directory(&self) -> &Path {
        self.directory.path()
    }
    pub(crate) fn close(self) -> Result<()> {
        self.directory
            .close()
            .context("remove Git authentication directory")
    }
}

fn select_credentials<'a>(
    repository: &str,
    credentials: &'a [SourceCredential],
    inherited: Option<&str>,
) -> Vec<&'a GitCredential> {
    let matching = |scope: &str| {
        credentials
            .iter()
            .filter(|entry| entry.upstream_url == scope)
            .map(|entry| &entry.credential)
            .collect::<Vec<_>>()
    };
    let mut candidates = matching(repository);
    if let Some(origin) = repository_credential_origin(repository) {
        candidates.extend(matching(&format!("origin:{origin}")));
    }
    if candidates.is_empty()
        && let Some(parent) = inherited.filter(|parent| same_origin(parent, repository))
    {
        candidates = matching(parent);
    }
    candidates
}

#[cfg(test)]
mod tests {
    use super::{GitCredential, SourceCredential, build_environment, select_credentials};
    use std::{ffi::OsStr, process::Command};

    fn credential(scope: &str, username: &str) -> SourceCredential {
        SourceCredential {
            upstream_url: scope.to_owned(),
            credential: GitCredential {
                kind: "https".into(),
                username: username.into(),
                secret: String::new(),
                known_hosts: String::new(),
            },
        }
    }

    #[test]
    fn credentials_select_explicit_then_server_then_same_origin_inheritance() {
        let root = "https://git.example/root.git";
        let explicit = "https://git.example/explicit.git";
        let origin = "origin:https://git.example";
        let entries = [
            credential(root, "parent-first"),
            credential(root, "parent-second"),
            credential(origin, "server-first"),
            credential(origin, "server-second"),
            credential(explicit, "explicit-first"),
            credential(explicit, "explicit-second"),
        ];
        let lookup = |url, scope| {
            select_credentials(url, scope, Some(root))
                .into_iter()
                .map(|entry| entry.username.as_str())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            lookup(explicit, &entries),
            [
                "explicit-first",
                "explicit-second",
                "server-first",
                "server-second"
            ]
        );
        assert_eq!(
            lookup("https://git.example/library.git", &entries),
            ["server-first", "server-second"]
        );
        assert_eq!(
            lookup("https://git.example/library.git", &entries[..2]),
            ["parent-first", "parent-second"]
        );
        for url in [
            "https://other.example/library.git",
            "https://git.example:8443/library.git",
            "http://git.example/library.git",
        ] {
            assert!(
                lookup(url, &entries).is_empty(),
                "{url} received a credential"
            );
        }
    }

    #[cfg(unix)]
    async fn run_transfer(
        args: &[&str],
        script: &str,
        credentials: &[SourceCredential],
    ) -> anyhow::Result<Vec<u8>> {
        use super::{Git, Options};
        use std::{fs, os::unix::fs::PermissionsExt, time::Duration};
        use tokio_util::sync::CancellationToken;

        let workspace = tempfile::tempdir()?;
        let executable = workspace.path().join("git");
        fs::write(&executable, format!("#!/bin/sh\nset -eu\n{script}"))?;
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o700))?;
        let git = Git::new(
            &Options {
                git: executable.to_string_lossy().into_owned(),
                auth_root: workspace.path().join("auth"),
                timeout: Duration::from_millis(500),
                ..Default::default()
            },
            "https://example.com/source.git",
            credentials,
            None,
        )?;
        let result = tokio::time::timeout(
            Duration::from_secs(5),
            git.run(workspace.path(), args, &CancellationToken::new()),
        )
        .await?;
        git.close()?;
        assert_eq!(fs::read_dir(workspace.path().join("auth"))?.count(), 0);
        result
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn remote_commands_try_the_next_credential_only_on_access_failure() -> anyhow::Result<()>
    {
        use crate::{GitFailure, GitFailureKind};

        let scope = "origin:https://example.com";
        let candidates = [credential(scope, "first"), credential(scope, "second")];
        for (args, stderr) in [
            (&["ls-remote"][..], "remote: Repository not found."),
            (
                &["fetch", "origin"][..],
                "The requested URL returned error: 403",
            ),
            (
                &["lfs", "fetch", "origin"][..],
                "batch response: Authorization error: fixture",
            ),
        ] {
            let script = format!(
                "case \"$ARTIFACTORY_GIT_USERNAME\" in\nfirst) printf '%s\\n' '{stderr}' >&2; exit 128;;\nsecond) printf 'fetched';;\nesac\n"
            );
            assert_eq!(run_transfer(args, &script, &candidates).await?, b"fetched");
        }
        for (stderr, expected) in [
            (
                "fatal: couldn't find remote ref main",
                GitFailureKind::Reference,
            ),
            ("Host key verification failed.", GitFailureKind::Tls),
            ("Connection refused", GitFailureKind::Connection),
        ] {
            let script = format!(
                "[ \"$ARTIFACTORY_GIT_USERNAME\" = first ]\ncat >&2 <<'DIAGNOSTIC'\n{stderr}\nDIAGNOSTIC\nexit 128\n"
            );
            let failure = run_transfer(&["fetch", "origin"], &script, &candidates)
                .await
                .expect_err("non-access failure must stop checkout");
            assert_eq!(
                failure.downcast_ref::<GitFailure>().map(GitFailure::kind),
                Some(expected)
            );
        }
        Ok(())
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn fetching_continues_while_git_pack_or_lfs_progress_grows() -> anyhow::Result<()> {
        for (args, setup) in [
            (
                &["fetch", "origin"][..],
                "mkdir -p .git/objects/pack\nfile=.git/objects/pack/tmp_pack_fixture",
            ),
            (&["lfs", "fetch", "origin"][..], "file=$GIT_LFS_PROGRESS"),
        ] {
            let script = format!(
                "{setup}\nfor step in 1 2 3 4 5 6; do\n  printf '%s\\n' \"$step\" >> \"$file\"\n  sleep 0.15\ndone\n"
            );
            run_transfer(args, &script, &[]).await?;
        }
        Ok(())
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn fetching_times_out_after_transfer_stalls_despite_stderr() -> anyhow::Result<()> {
        use crate::{GitFailure, GitFailureKind};

        let error = run_transfer(
            &["fetch", "origin"],
            "mkdir -p .git/objects/pack\nprintf data > .git/objects/pack/tmp_pack_fixture\nwhile :; do\n  printf 'waiting\\n' >&2\n  sleep 0.1\ndone\n",
            &[],
        )
        .await
        .expect_err("stalled fetch must stop");
        assert_eq!(
            error.downcast_ref::<GitFailure>().map(GitFailure::kind),
            Some(GitFailureKind::Timeout)
        );
        Ok(())
    }

    #[test]
    fn build_environment_keeps_system_drive_and_excludes_secrets() {
        const MARKER: &str = "ARTIFACTORY_ENVIRONMENT_TEST_CHILD";
        if std::env::var_os(MARKER).is_some() {
            let environment = build_environment();
            assert_eq!(
                environment.get(OsStr::new("SystemDrive")),
                Some(&"C:".into())
            );
            assert!(!environment.contains_key(OsStr::new("ARTIFACTORY_MASTER_KEY")));
            return;
        }
        let output = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "git::tests::build_environment_keeps_system_drive_and_excludes_secrets",
                "--nocapture",
            ])
            .env(MARKER, "1")
            .env("SystemDrive", "C:")
            .env("ARTIFACTORY_MASTER_KEY", "must-not-reach-build")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
    }
}
