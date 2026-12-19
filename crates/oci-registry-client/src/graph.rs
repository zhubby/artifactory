//! [INPUT]: 依赖认证 OCI 请求、Manifest 描述符与配置 Blob。
//! [OUTPUT]: 验证完整 Index 平台集合、原始摘要、Release 元数据和镜像图，再按摘要复制。
//! [POS]: 构建报告与镜像发布之间的内容校验边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::Registry;
use anyhow::{Context, Result, ensure};
use artifactory_image_protocol::{
    INDEX_MEDIA_TYPE, ImagePlatform, MANIFEST_MEDIA_TYPE, PlatformResult, digest, sha256,
};
use serde_json::Value;
use std::{collections::BTreeSet, path::Path};

impl Registry {
    /// 保留原始 Index 字节的摘要，并要求可运行平台精确覆盖本次目标。
    pub async fn verify_index(
        &self,
        repo: &str,
        root: &str,
        expected: &[String],
    ) -> Result<Vec<PlatformResult>> {
        ensure!(digest(root), "image index requires an immutable digest");
        let unique: BTreeSet<_> = expected.iter().collect();
        ensure!(
            !expected.is_empty() && unique.len() == expected.len(),
            "expected unique image platforms"
        );
        let platforms = expected
            .iter()
            .map(|platform| ImagePlatform::parse(platform))
            .collect::<Result<Vec<_>>>()?;
        let bytes = self.manifest(repo, root).await?;
        let value: Value = serde_json::from_slice(&bytes)?;
        ensure!(
            value["schemaVersion"] == 2 && value["mediaType"] == INDEX_MEDIA_TYPE,
            "expected OCI image index"
        );
        let manifests = value["manifests"]
            .as_array()
            .context("image index manifests missing")?;
        ensure!(
            manifests.len() == expected.len(),
            "image index must exactly cover requested platforms"
        );
        let mut results = vec![None; expected.len()];
        for descriptor in manifests {
            ensure!(
                descriptor["mediaType"] == MANIFEST_MEDIA_TYPE,
                "index entries must be platform image manifests"
            );
            let matches = platforms
                .iter()
                .enumerate()
                .filter(|(_, platform)| platform.matches(&descriptor["platform"]))
                .map(|(position, _)| position)
                .collect::<Vec<_>>();
            ensure!(
                matches.len() == 1 && results[matches[0]].is_none(),
                "image index platform missing, duplicated or unexpected"
            );
            let id = descriptor["digest"]
                .as_str()
                .context("platform manifest digest missing")?;
            ensure!(digest(id), "invalid platform manifest digest");
            let size = descriptor["size"]
                .as_u64()
                .context("platform manifest size missing")?;
            ensure!(
                size > 0 && size <= 4 * 1024 * 1024,
                "invalid platform manifest size"
            );
            let result = self
                .verify_platform(repo, id, &expected[matches[0]])
                .await?;
            ensure!(
                result.digest == id && result.size == size,
                "platform manifest descriptor differs from registry content"
            );
            results[matches[0]] = Some(result);
        }
        results
            .into_iter()
            .map(|result| result.context("image index platform missing"))
            .collect()
    }

    pub async fn verify_platform(
        &self,
        repo: &str,
        id: &str,
        platform: &str,
    ) -> Result<PlatformResult> {
        Ok(self.platform_content(repo, id, platform).await?.0)
    }

    /// 读回镜像配置中的平台强制版本与源码标签。
    pub async fn verify_release_metadata(
        &self,
        repo: &str,
        id: &str,
        platform: &str,
        version: &str,
        revision: &str,
    ) -> Result<()> {
        let (_, config) = self.platform_content(repo, id, platform).await?;
        ensure!(
            config["config"]["Labels"]["org.opencontainers.image.version"] == version,
            "OCI version label differs from Release"
        );
        ensure!(
            config["config"]["Labels"]["org.opencontainers.image.revision"] == revision,
            "OCI revision label differs from pinned source"
        );
        Ok(())
    }

    async fn platform_content(
        &self,
        repo: &str,
        id: &str,
        platform: &str,
    ) -> Result<(PlatformResult, Value)> {
        let expected = ImagePlatform::parse(platform)?;
        let mut bytes = self.manifest(repo, id).await?;
        let mut value: Value = serde_json::from_slice(&bytes)?;
        if let Some(manifests) = value["manifests"].as_array() {
            ensure!(
                value["schemaVersion"] == 2 && value["mediaType"] == INDEX_MEDIA_TYPE,
                "expected OCI image index"
            );
            let matches: Vec<_> = manifests
                .iter()
                .filter(|m| expected.matches(&m["platform"]))
                .collect();
            ensure!(matches.len() == 1, "platform manifest missing or ambiguous");
            let id = matches[0]["digest"]
                .as_str()
                .context("manifest digest missing")?;
            bytes = self.manifest(repo, id).await?;
            ensure!(
                matches[0]["size"].as_u64() == Some(bytes.len() as u64),
                "platform descriptor size mismatch"
            );
            value = serde_json::from_slice(&bytes)?;
        }
        ensure!(
            value["schemaVersion"] == 2 && value["mediaType"] == MANIFEST_MEDIA_TYPE,
            "expected OCI image manifest"
        );
        let config = value["config"]["digest"]
            .as_str()
            .context("configuration digest missing")?;
        let config_bytes = self.small_blob(repo, config).await?;
        ensure!(
            value["config"]["size"].as_u64() == Some(config_bytes.len() as u64),
            "configuration descriptor size mismatch"
        );
        let config: Value = serde_json::from_slice(&config_bytes)?;
        ensure!(
            expected.matches(&config),
            "image configuration does not match requested platform"
        );
        let result = PlatformResult {
            platform: platform.into(),
            digest: sha256(&bytes),
            size: bytes.len() as u64,
            media_type: MANIFEST_MEDIA_TYPE.into(),
        };
        result.validate()?;
        Ok((result, config))
    }

    /// 校验根 Index 引用的全部 Manifest，并返回其完整摘要集合。
    pub async fn manifest_graph(&self, repo: &str, root: &str) -> Result<BTreeSet<String>> {
        ensure!(digest(root), "image graph requires an immutable digest");
        let mut pending = vec![(root.to_owned(), 0usize, None)];
        let mut seen = BTreeSet::new();
        while let Some((id, depth, size)) = pending.pop() {
            ensure!(depth <= 8 && seen.len() < 4096, "image graph exceeds limit");
            if !seen.insert(id.clone()) {
                continue;
            }
            let bytes = self.manifest(repo, &id).await?;
            ensure!(
                size.is_none_or(|s| s == bytes.len() as u64),
                "manifest descriptor size mismatch"
            );
            let value: Value = serde_json::from_slice(&bytes)?;
            ensure!(value["schemaVersion"] == 2, "unsupported manifest version");
            if let Some(children) = value["manifests"].as_array() {
                ensure!(
                    value["mediaType"] == INDEX_MEDIA_TYPE
                        && !children.is_empty()
                        && children.len() <= 256,
                    "invalid image index"
                );
                for child in children {
                    let id = child["digest"].as_str().context("child digest missing")?;
                    let size = child["size"].as_u64().context("child size missing")?;
                    ensure!(
                        digest(id) && size > 0 && size <= 4 * 1024 * 1024,
                        "invalid child descriptor"
                    );
                    pending.push((id.into(), depth + 1, Some(size)));
                }
            } else {
                ensure!(
                    value["mediaType"] == MANIFEST_MEDIA_TYPE
                        && value["config"].is_object()
                        && value["layers"].is_array(),
                    "invalid image manifest"
                );
            }
        }
        Ok(seen)
    }
    pub async fn copy(
        &self,
        source: &Registry,
        source_repo: &str,
        destination_repo: &str,
        root: &str,
        tags: &[String],
        temp: &Path,
    ) -> Result<()> {
        ensure!(digest(root), "copy requires an immutable digest");
        let mut pending = vec![(root.to_owned(), 0usize, false, None)];
        let mut seen = BTreeSet::new();
        while let Some((id, depth, ready, expected_size)) = pending.pop() {
            ensure!(depth <= 8 && seen.len() < 4096, "image graph exceeds limit");
            if !ready && !seen.insert(id.clone()) {
                continue;
            }
            let bytes = source.manifest(source_repo, &id).await?;
            ensure!(
                expected_size.is_none_or(|size| size == bytes.len() as u64),
                "manifest descriptor size mismatch"
            );
            let value: Value = serde_json::from_slice(&bytes)?;
            ensure!(value["schemaVersion"] == 2, "unsupported manifest version");
            if let Some(children) = value["manifests"].as_array() {
                ensure!(
                    value["mediaType"] == INDEX_MEDIA_TYPE,
                    "unsupported image index type"
                );
                ensure!(children.len() <= 256, "oversized image index");
                if !ready {
                    pending.push((id.clone(), depth, true, expected_size));
                    for child in children {
                        let id = child["digest"].as_str().context("child digest missing")?;
                        ensure!(digest(id), "invalid child digest");
                        let size = child["size"].as_u64().context("child size missing")?;
                        ensure!(size > 0 && size <= 4 * 1024 * 1024, "invalid child size");
                        pending.push((id.into(), depth + 1, false, Some(size)));
                    }
                    continue;
                }
            } else {
                ensure!(
                    value["mediaType"] == MANIFEST_MEDIA_TYPE
                        && value["config"].is_object()
                        && value["layers"].is_array(),
                    "invalid image manifest"
                );
                let layers = value["layers"].as_array().unwrap();
                ensure!(layers.len() <= 1024, "too many image layers");
                for blob in std::iter::once(&value["config"]).chain(layers.iter()) {
                    self.copy_blob(
                        source,
                        source_repo,
                        destination_repo,
                        blob["digest"].as_str().context("blob digest missing")?,
                        blob["size"].as_u64().context("blob size missing")?,
                        temp,
                    )
                    .await?;
                }
            }
            self.put_manifest(destination_repo, &id, &bytes).await?;
        }
        let bytes = source.manifest(source_repo, root).await?;
        for tag in tags {
            self.put_manifest(destination_repo, tag, &bytes).await?;
        }
        Ok(())
    }
}
