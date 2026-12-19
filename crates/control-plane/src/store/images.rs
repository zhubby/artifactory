//! [INPUT]: 依赖业务构建任务、工作空间授权和加密任务材料。
//! [OUTPUT]: 保存双模式候选、汇总租约、CR UID、失败分类及项目凭据。发布前仅检查远程规划工作负载。校验目录仓库地址，按授权项目查询构建器与执行状态。
//! [POS]: Control 是成功写入者；网络校验在事务外完成。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::ControlStore;
use crate::{
    crypto,
    error::{ApiError, Result},
};
use anyhow::ensure;
use artifactory_database::{params, sql};
use artifactory_image_protocol::{BuildMode, ImageSpec, PlatformResult, RegistryLogin, Report};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Clone, Deserialize)]
pub struct ImageExecution {
    pub id: Uuid,
    pub workspace_id: Uuid,
    pub project_id: Uuid,
    pub job_id: Uuid,
    pub source_manifest_id: Uuid,
    pub plan_revision_id: Option<Uuid>,
    pub parent_id: Option<Uuid>,
    pub operation: String,
    pub status: String,
    pub spec: ImageSpec,
    pub candidate_repository: String,
    pub destination_repository: String,
    pub destination_credential: Option<Uuid>,
    pub destination_registry: Option<String>,
    pub tags: Vec<String>,
    pub root_digest: Option<String>,
    pub published_digest: Option<String>,
    pub image_build_uid: Option<String>,
    pub task_envelope: Option<String>,
    pub results: Vec<PlatformResult>,
    pub cancel_requested: bool,
    #[serde(default)]
    pub control_aggregation: bool,
    #[serde(default)]
    pub aggregation_verified: bool,
    pub timeout_seconds: u32,
    #[serde(default)]
    pub task_timeout_seconds: u32,
}

#[derive(Serialize)]
pub(crate) struct ImageBuilderKey {
    pub(crate) uid: Uuid,
    pub(crate) project_id: Uuid,
    pub(crate) execution_id: Option<Uuid>,
}

#[derive(Default, Serialize)]
pub(crate) struct ImageBuilderIdentity {
    project_name: Option<String>,
    build_number: Option<i64>,
    target: Option<String>,
    #[serde(skip)]
    pub(crate) execution_status: Option<String>,
}

type ImageBuilderIdentityRow = (Uuid, String, Option<i64>, Option<String>, Option<String>);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct UpdateImageCredential {
    name: String,
    material: Option<ReplacementImageMaterial>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum ReplacementImageMaterial {
    Registry { username: String, password: String },
    Secret { value: String },
}

#[derive(Debug, PartialEq, Eq)]
/// 成功只回收材料；失败和取消主动终止残留任务。
pub enum ImageStop {
    Cleanup,
    Terminate(&'static str),
}
const ROW: &str = "SELECT to_jsonb(e)||jsonb_build_object('timeout_seconds',greatest(1,extract(epoch FROM e.deadline_at-now())::int),'task_timeout_seconds',greatest(1,extract(epoch FROM e.deadline_at-e.created_at)::int)) FROM image_executions e";
// 构建锁先于执行锁，顺序与取消、重试一致。
const LIVE: &str = "SELECT e.id FROM image_executions e JOIN jobs j ON j.id=e.job_id JOIN builds b ON b.id=j.build_id JOIN projects p ON p.id=e.project_id JOIN workspaces t ON t.id=e.workspace_id WHERE e.id=$1 AND e.status IN ('preparing','running') AND NOT e.cancel_requested AND NOT b.cancel_requested AND e.deadline_at>clock_timestamp() AND b.source_manifest_id=e.source_manifest_id AND j.plan_revision_id IS NOT DISTINCT FROM e.plan_revision_id AND p.status IN ('active','draining') AND t.status IN ('active','draining') AND (e.operation='publish' OR j.status IN ('leased','running'))";
pub(crate) fn report_platform(execution: &ImageExecution, platform: &str) -> bool {
    if execution.spec.build_mode == BuildMode::SingleNode {
        platform == "multi"
    } else {
        execution.spec.platforms.iter().any(|p| p == platform)
    }
}
impl ControlStore {
    pub(crate) async fn claim_image_aggregation(
        &self,
        id: Uuid,
        uid: &str,
        token: &str,
    ) -> anyhow::Result<Option<i64>> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        sql::execute(&mut tx,"SELECT b.id FROM builds b JOIN jobs j ON j.build_id=b.id JOIN image_executions e ON e.job_id=j.id WHERE e.id=$1 FOR UPDATE OF b,j",params![id]).await?;
        let live =
            sql::optional_scalar::<Uuid>(&mut tx, &format!("{LIVE} FOR UPDATE OF e"), params![id])
                .await?;
        if live.is_none() {
            return Ok(None);
        }
        let generation = sql::optional_scalar(&mut tx, "UPDATE image_executions SET aggregation_token=$3,aggregation_generation=aggregation_generation+1,aggregation_expires_at=clock_timestamp()+interval '60 seconds' WHERE id=$1 AND image_build_uid=$2 AND operation='build' AND control_aggregation AND (aggregation_expires_at IS NULL OR aggregation_expires_at<=clock_timestamp()) RETURNING aggregation_generation", params![id,uid,token]).await?;
        tx.commit().await?;
        Ok(generation)
    }
    pub(crate) async fn finish_image_aggregation(
        &self,
        id: Uuid,
        uid: &str,
        token: &str,
        generation: i64,
        digest: &str,
    ) -> anyhow::Result<()> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        sql::execute(&mut tx,"SELECT b.id FROM builds b JOIN jobs j ON j.build_id=b.id JOIN image_executions e ON e.job_id=j.id WHERE e.id=$1 FOR UPDATE OF b,j",params![id]).await?;
        ensure!(
            sql::optional_scalar::<Uuid>(&mut tx, &format!("{LIVE} FOR UPDATE OF e"), params![id])
                .await?
                .is_some(),
            "image execution is stale or canceled"
        );
        let row: Value = sql::scalar(&mut tx, &format!("{ROW} WHERE e.id=$1"), params![id]).await?;
        let execution: ImageExecution = serde_json::from_value(row)?;
        ensure!(
            execution.image_build_uid.as_deref() == Some(uid)
                && execution.operation == "build"
                && execution.control_aggregation,
            "image aggregation identity changed"
        );
        let expected = if execution.spec.build_mode == BuildMode::SingleNode {
            artifactory_image_protocol::index(&execution.spec.platforms, &execution.results)?;
            execution
                .published_digest
                .clone()
                .ok_or_else(|| anyhow::anyhow!("BuildKit index result missing"))?
        } else {
            artifactory_image_protocol::sha256(&artifactory_image_protocol::index(
                &execution.spec.platforms,
                &execution.results,
            )?)
        };
        ensure!(expected == digest, "aggregated image digest changed");
        let n=sql::execute(&mut tx,"UPDATE image_executions SET published_digest=$5,aggregation_verified=true,aggregation_token=NULL,aggregation_expires_at=NULL WHERE id=$1 AND image_build_uid=$2 AND aggregation_token=$3 AND aggregation_generation=$4 AND aggregation_expires_at>clock_timestamp()",params![id,uid,token,generation,digest]).await?;
        ensure!(n == 1, "image aggregation lease expired");
        tx.commit().await?;
        Ok(())
    }
    pub(crate) async fn release_image_aggregation(
        &self,
        id: Uuid,
        token: &str,
        generation: i64,
    ) -> anyhow::Result<()> {
        sql::execute(&mut self.pool.clone(),"UPDATE image_executions SET aggregation_token=NULL,aggregation_expires_at=NULL WHERE id=$1 AND aggregation_token=$2 AND aggregation_generation=$3",params![id,token,generation]).await?;
        Ok(())
    }
    pub(crate) async fn build_release(&self, build: Uuid) -> anyhow::Result<Uuid> {
        Ok(sql::scalar(
            &mut self.pool.clone(),
            "SELECT release_id FROM builds WHERE id=$1",
            params![build],
        )
        .await?)
    }
    pub(crate) async fn release_is_published(&self, release: Uuid) -> anyhow::Result<bool> {
        Ok(sql::scalar(
            &mut self.pool.clone(),
            "SELECT status='published' FROM releases WHERE id=$1",
            params![release],
        )
        .await?)
    }
    pub(crate) async fn release_workloads(&self, release: Uuid) -> anyhow::Result<Value> {
        Ok(sql::scalar(&mut self.pool.clone(),
            "SELECT jsonb_build_object('sources',(SELECT coalesce(jsonb_agg(s.id),'[]') FROM source_tasks s LEFT JOIN builds b ON b.id=s.build_id WHERE b.release_id=$1),'planning',(SELECT coalesce(jsonb_agg(p.id),'[]') FROM planning_runs p JOIN builds b ON b.id=p.build_id WHERE b.release_id=$1 AND NOT p.control_verification),'images',(SELECT coalesce(jsonb_agg(e.id),'[]') FROM image_executions e JOIN jobs j ON j.id=e.job_id JOIN builds b ON b.id=j.build_id WHERE b.release_id=$1))",
            params![release]).await?)
    }
    pub async fn image_execution(&self, id: Uuid) -> anyhow::Result<ImageExecution> {
        Ok(serde_json::from_value(
            sql::scalar::<Value>(
                &mut self.pool.clone(),
                &format!("{ROW} WHERE e.id=$1"),
                params![id],
            )
            .await?,
        )?)
    }
    pub async fn image_live(&self, id: Uuid) -> anyhow::Result<bool> {
        Ok(
            sql::optional_scalar::<Uuid>(&mut self.pool.clone(), LIVE, params![id])
                .await?
                .is_some(),
        )
    }
    pub async fn image_stop_status(&self, id: Uuid) -> anyhow::Result<Option<ImageStop>> {
        let row = sql::optional_record(&mut self.pool.clone(), &format!("SELECT e.status,e.cancel_requested OR b.cancel_requested OR b.source_manifest_id IS DISTINCT FROM e.source_manifest_id OR j.plan_revision_id IS DISTINCT FROM e.plan_revision_id OR p.status NOT IN ('active','draining') OR t.status NOT IN ('active','draining') AS canceled FROM image_executions e JOIN jobs j ON j.id=e.job_id JOIN builds b ON b.id=j.build_id JOIN projects p ON p.id=e.project_id JOIN workspaces t ON t.id=e.workspace_id WHERE e.id=$1 AND NOT EXISTS({LIVE})"), params![id], &[("status",toasty::stmt::Type::String),("canceled",toasty::stmt::Type::Bool)]).await?;
        let Some(row) = row else {
            return Ok(None);
        };
        let status = row.decode::<String>("status")?;
        if status == "succeeded" {
            return Ok(Some(ImageStop::Cleanup));
        }
        Ok(Some(ImageStop::Terminate(
            if status == "canceled" || row.decode::<bool>("canceled")? {
                "canceled"
            } else {
                "failed"
            },
        )))
    }
    pub async fn image_pending(&self) -> anyhow::Result<Vec<Uuid>> {
        Ok(sql::scalars(&mut self.pool.clone(),"WITH pending AS (SELECT e.id FROM image_executions e JOIN jobs j ON j.id=e.job_id JOIN builds b ON b.id=j.build_id WHERE e.status='running' OR (e.status='preparing' AND e.created_at<now()-interval '5 minutes') OR (e.status NOT IN ('preparing','running') AND e.task_envelope IS NOT NULL) ORDER BY (e.cancel_requested OR b.cancel_requested OR e.deadline_at<=clock_timestamp() OR e.status NOT IN ('preparing','running')) DESC,e.last_dispatched_at NULLS FIRST,e.created_at,e.id LIMIT 32 FOR UPDATE OF e SKIP LOCKED) UPDATE image_executions e SET last_dispatched_at=clock_timestamp() FROM pending p WHERE e.id=p.id RETURNING e.id",params![]).await?)
    }
    pub async fn clear_image_task(&self, id: Uuid) -> anyhow::Result<()> {
        sql::execute(&mut self.pool.clone(),"UPDATE image_executions SET task_envelope=NULL WHERE id=$1 AND status NOT IN ('preparing','running')",params![id]).await?;
        Ok(())
    }
    pub async fn image_candidates(&self) -> anyhow::Result<Vec<Uuid>> {
        Ok(sql::scalars(&mut self.pool.clone(),"SELECT j.id FROM jobs j JOIN builds b ON b.id=j.build_id JOIN projects p ON p.id=b.project_id JOIN workspaces t ON t.id=b.workspace_id WHERE j.status='queued' AND j.target_config->>'executor'='buildkit' AND NOT b.cancel_requested AND b.source_manifest_id IS NOT NULL AND p.status IN ('active','draining') AND t.status IN ('active','draining') ORDER BY b.created_at LIMIT 16",params![]).await?)
    }
    pub async fn claim_image(
        &self,
        job: Uuid,
        id: Uuid,
        build_hash: &str,
        publish_hash: &str,
    ) -> anyhow::Result<bool> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        // 工作区锁先于构建锁；排空只封锁新准入，已接受的 Job 继续执行。
        let scope: Option<Value> = sql::optional_scalar(&mut tx,"SELECT jsonb_build_object('workspace',b.workspace_id,'project',b.project_id) FROM jobs j JOIN builds b ON b.id=j.build_id WHERE j.id=$1",params![job]).await?;
        let Some(scope) = scope else { return Ok(false) };
        let workspace: Uuid = serde_json::from_value(scope["workspace"].clone())?;
        let project: Uuid = serde_json::from_value(scope["project"].clone())?;
        for (query, id) in [
            (
                "SELECT id FROM workspaces WHERE id=$1 AND status IN ('active','draining') FOR SHARE",
                workspace,
            ),
            (
                "SELECT id FROM projects WHERE id=$1 AND status IN ('active','draining') FOR SHARE",
                project,
            ),
        ] {
            if sql::optional_scalar::<Uuid>(&mut tx, query, params![id])
                .await?
                .is_none()
            {
                return Ok(false);
            }
        }
        let row:Option<Value>=sql::optional_scalar(&mut tx,"SELECT jsonb_build_object('workspace',b.workspace_id,'project',b.project_id,'snapshot',b.source_manifest_id,'plan',j.plan_revision_id,'config',j.target_config) FROM jobs j JOIN builds b ON b.id=j.build_id WHERE j.id=$1 AND j.status='queued' AND j.target_config->>'executor'='buildkit' AND b.source_manifest_id IS NOT NULL AND NOT b.cancel_requested FOR UPDATE OF b,j SKIP LOCKED",params![job]).await?;
        let Some(row) = row else { return Ok(false) };
        let workspace: Uuid = serde_json::from_value(row["workspace"].clone())?;
        let project: Uuid = serde_json::from_value(row["project"].clone())?;
        let target: crate::recipe::Target = serde_json::from_value(row["config"].clone())?;
        let spec = target
            .image
            .ok_or_else(|| anyhow::anyhow!("image specification required"))?;
        spec.validate()?;
        ensure!(
            spec.tags.is_empty(),
            "image tags are assigned only by Release publication"
        );
        ensure!(
            !spec
                .build_args
                .keys()
                .any(|key| key.starts_with("ARTIFACTORY_RELEASE_")),
            "Release build arguments are reserved"
        );
        let candidate = format!("{workspace}/{project}/builds/{}", id.simple());
        let destination = candidate.clone();
        let tags = vec!["candidate".to_owned()];
        sql::execute(&mut tx,"INSERT INTO image_executions(id,workspace_id,project_id,job_id,source_manifest_id,plan_revision_id,build_token_hash,publish_token_hash,spec,candidate_repository,destination_repository,tags,deadline_at,control_aggregation) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now()+($13::int+600)*interval '1 second',true)",params![id,workspace,project,job,row["snapshot"].as_str().unwrap().parse::<Uuid>()?,row["plan"].as_str().map(Uuid::parse_str).transpose()?,build_hash,publish_hash,serde_json::to_value(&spec)?,candidate,destination,tags,target.timeout_seconds as i32]).await?;
        sql::execute(
            &mut tx,
            "UPDATE jobs SET status='running' WHERE id=$1",
            params![job],
        )
        .await?;
        tx.commit().await?;
        Ok(true)
    }
    pub async fn save_image_task(&self, id: Uuid, envelope: &str) -> anyhow::Result<()> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        sql::execute(&mut tx,"SELECT b.id FROM builds b JOIN jobs j ON j.build_id=b.id JOIN image_executions e ON e.job_id=j.id WHERE e.id=$1 FOR UPDATE OF b,j",params![id]).await?;
        let live =
            sql::optional_scalar::<Uuid>(&mut tx, &format!("{LIVE} FOR UPDATE OF e"), params![id])
                .await?;
        ensure!(live.is_some(), "image execution is stale");
        sql::execute(&mut tx,"UPDATE image_executions SET task_envelope=$2,status='running' WHERE id=$1 AND task_envelope IS NULL",params![id,envelope]).await?;
        tx.commit().await?;
        Ok(())
    }
    pub async fn image_token(&self, id: Uuid, token: &str) -> anyhow::Result<Option<bool>> {
        let hash = crypto::hash(token);
        Ok(sql::optional_scalar(&mut self.pool.clone(),"SELECT publish_token_hash=$2 FROM image_executions WHERE id=$1 AND (publish_token_hash=$2 OR build_token_hash=$2)",params![id,hash]).await?)
    }
    /// 固定首次交付的 CR UID；同名 CR 重建不能接管执行。
    pub async fn bind_image_build(&self, id: Uuid, uid: &str) -> anyhow::Result<()> {
        ensure!(!uid.is_empty(), "ImageBuild UID required");
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        sql::execute(&mut tx,"SELECT b.id FROM builds b JOIN jobs j ON j.build_id=b.id JOIN image_executions e ON e.job_id=j.id WHERE e.id=$1 FOR UPDATE OF b,j",params![id]).await?;
        ensure!(
            sql::optional_scalar::<Uuid>(&mut tx, &format!("{LIVE} FOR UPDATE OF e"), params![id])
                .await?
                .is_some(),
            "image execution is stale or canceled"
        );
        let n = sql::execute(&mut tx,"UPDATE image_executions SET image_build_uid=$2 WHERE id=$1 AND (image_build_uid IS NULL OR image_build_uid=$2)",params![id,uid]).await?;
        ensure!(n == 1, "ImageBuild UID changed");
        tx.commit().await?;
        Ok(())
    }
    /// CR 当前身份、spec 和成功状态复核后，原子提交候选。
    pub async fn complete_image(&self, id: Uuid, uid: &str) -> anyhow::Result<()> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        sql::execute(&mut tx,"SELECT b.id FROM builds b JOIN jobs j ON j.build_id=b.id JOIN image_executions e ON e.job_id=j.id WHERE e.id=$1 FOR UPDATE OF b,j",params![id]).await?;
        let row: Value = sql::scalar(
            &mut tx,
            &format!("{ROW} WHERE e.id=$1 FOR UPDATE OF e"),
            params![id],
        )
        .await?;
        let execution: ImageExecution = serde_json::from_value(row)?;
        ensure!(
            execution.image_build_uid.as_deref() == Some(uid) && !uid.is_empty(),
            "ImageBuild UID changed"
        );
        if execution.status == "succeeded" {
            return Ok(());
        }
        ensure!(
            sql::optional_scalar::<Uuid>(&mut tx, LIVE, params![id])
                .await?
                .is_some(),
            "image execution is stale or canceled"
        );
        ensure!(
            !execution.control_aggregation || execution.aggregation_verified,
            "Control aggregation verification required"
        );
        let digest = if execution.spec.build_mode == BuildMode::SingleNode {
            artifactory_image_protocol::index(&execution.spec.platforms, &execution.results)?;
            execution
                .published_digest
                .clone()
                .ok_or_else(|| anyhow::anyhow!("verified BuildKit index required"))?
        } else {
            artifactory_image_protocol::sha256(&artifactory_image_protocol::index(
                &execution.spec.platforms,
                &execution.results,
            )?)
        };
        ensure!(
            execution.published_digest.as_deref() == Some(&digest),
            "published candidate required"
        );
        ensure!(
            execution
                .root_digest
                .as_ref()
                .is_none_or(|root| root == &digest),
            "publication source changed"
        );
        let parent = execution.parent_id.unwrap_or(id);
        if execution.destination_credential.is_none() {
            let n = sql::execute(&mut tx,"INSERT INTO image_artifacts(id,workspace_id,project_id,job_id,execution_id,repository,digest,platforms) SELECT $1,workspace_id,project_id,job_id,id,destination_repository,$3,results FROM image_executions WHERE id=$2 ON CONFLICT(execution_id) DO UPDATE SET digest=image_artifacts.digest WHERE image_artifacts.digest=excluded.digest AND image_artifacts.repository=excluded.repository AND image_artifacts.platforms=excluded.platforms",params![Uuid::new_v4(),parent,&digest]).await?;
            ensure!(n == 1, "image artifact changed");
            if parent != id {
                sql::execute(&mut tx,"UPDATE image_executions SET status='succeeded',root_digest=$2,error=NULL,finished_at=now() WHERE id=$1",params![parent,&digest]).await?;
            }
            sql::execute(
                &mut tx,
                "UPDATE jobs SET status='succeeded' WHERE id=$1",
                params![execution.job_id],
            )
            .await?;
        }
        let n = sql::execute(&mut tx,"UPDATE image_executions SET status='succeeded',root_digest=$2,error=NULL,finished_at=now() WHERE id=$1 AND status IN ('preparing','running') AND NOT cancel_requested AND deadline_at>clock_timestamp()",params![id,&digest]).await?;
        ensure!(n == 1, "image execution expired before commit");
        tx.commit().await?;
        Ok(())
    }
    pub async fn image_report(
        &self,
        id: Uuid,
        publisher: bool,
        report: &Report,
        log: Option<(&str, &str)>,
    ) -> anyhow::Result<()> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        // 所有回执遵循构建、Job、执行锁顺序。
        sql::execute(&mut tx,"SELECT b.id FROM builds b JOIN jobs j ON j.build_id=b.id JOIN image_executions e ON e.job_id=j.id WHERE e.id=$1 FOR UPDATE OF b,j",params![id]).await?;
        let row: Value = sql::scalar(
            &mut tx,
            "SELECT to_jsonb(e) FROM image_executions e WHERE id=$1 FOR UPDATE",
            params![id],
        )
        .await?;
        if let Report::Published { digest } = report
            && publisher
            && row["published_digest"] == *digest
        {
            return Ok(());
        }
        ensure!(
            sql::optional_scalar::<Uuid>(&mut tx, LIVE, params![id])
                .await?
                .is_some(),
            "image execution is stale or canceled"
        );
        let execution: ImageExecution = serde_json::from_value({
            let mut r = row.clone();
            r["timeout_seconds"] = json!(1);
            r
        })?;
        match report {
            Report::Heartbeat { platform, pod_uid } => {
                ensure!(
                    (publisher && platform == "publish")
                        || (!publisher && report_platform(&execution, platform)),
                    "unauthorized platform"
                );
                let pod = Uuid::parse_str(pod_uid)?;
                let n=sql::execute(&mut tx,"INSERT INTO image_platforms(execution_id,platform,pod_uid) VALUES($1,$2,$3) ON CONFLICT(execution_id,platform) DO UPDATE SET heartbeat_at=now() WHERE image_platforms.pod_uid=excluded.pod_uid",params![id,platform,pod]).await?;
                ensure!(n == 1, "worker identity changed");
            }
            Report::Log {
                platform,
                sequence,
                text,
            } => {
                ensure!(
                    (publisher && platform == "publish"
                        || !publisher && report_platform(&execution, platform))
                        && *sequence > 0
                        && text.len() <= 16384,
                    "invalid log report"
                );
                let (key, hash) = log.ok_or_else(|| anyhow::anyhow!("log object required"))?;
                let n=sql::execute(&mut tx,"INSERT INTO image_logs(execution_id,platform,sequence,object_key,content_hash) VALUES($1,$2,$3,$4,$5) ON CONFLICT(execution_id,platform,sequence) DO UPDATE SET object_key=image_logs.object_key WHERE image_logs.content_hash=excluded.content_hash",params![id,platform,*sequence,key,hash]).await?;
                ensure!(n == 1, "log sequence changed");
            }
            Report::Platform { result } => {
                ensure!(
                    !publisher
                        && execution.spec.build_mode == BuildMode::Distributed
                        && execution.spec.platforms.contains(&result.platform),
                    "unauthorized platform result"
                );
                result.validate()?;
                let mut results = execution.results;
                if let Some(existing) = results.iter().find(|r| r.platform == result.platform) {
                    ensure!(existing == result, "platform result changed");
                } else {
                    results.push(result.clone());
                }
                sql::execute(
                    &mut tx,
                    "UPDATE image_executions SET results=$2 WHERE id=$1",
                    params![id, serde_json::to_value(results)?],
                )
                .await?;
            }
            Report::Built { digest, results } => {
                ensure!(
                    !publisher
                        && execution.operation == "build"
                        && execution.spec.build_mode == BuildMode::SingleNode
                        && execution.control_aggregation,
                    "unauthorized complete build result"
                );
                ensure!(
                    artifactory_image_protocol::digest(digest),
                    "invalid BuildKit index digest"
                );
                artifactory_image_protocol::index(&execution.spec.platforms, results)?;
                ensure!(
                    execution.results.is_empty() || execution.results == *results,
                    "complete platform result changed"
                );
                ensure!(
                    execution
                        .published_digest
                        .as_ref()
                        .is_none_or(|saved| saved == digest),
                    "BuildKit index changed"
                );
                sql::execute(
                    &mut tx,
                    "UPDATE image_executions SET results=$2,published_digest=$3 WHERE id=$1",
                    params![id, serde_json::to_value(results)?, digest],
                )
                .await?;
            }
            Report::Failed {
                message,
                failure_kind,
            } => {
                ensure!(
                    !message.trim().is_empty()
                        && message.len() <= 1024
                        && !message.chars().any(char::is_control),
                    "invalid failure summary"
                );
                let status = if publisher {
                    "publish_failed"
                } else {
                    "failed"
                };
                sql::execute(
                    &mut tx,
                    "UPDATE image_executions SET status=$2,error=$3,failure_kind=$4,finished_at=now() WHERE id=$1",
                    params![id, status, message, if publisher { None } else { failure_kind.map(|kind|kind.as_str()) }],
                )
                .await?;
                if execution.destination_credential.is_none() {
                    sql::execute(
                        &mut tx,
                        "UPDATE jobs SET status='failed' WHERE id=$1",
                        params![execution.job_id],
                    )
                    .await?;
                }
            }
            Report::Published { digest } => {
                ensure!(
                    publisher && artifactory_image_protocol::digest(digest),
                    "unauthorized publication"
                );
                let expected = if let Some(root) = &execution.root_digest {
                    root.clone()
                } else if execution.spec.build_mode == BuildMode::SingleNode {
                    execution
                        .published_digest
                        .clone()
                        .ok_or_else(|| anyhow::anyhow!("verified BuildKit index required"))?
                } else {
                    artifactory_image_protocol::sha256(&artifactory_image_protocol::index(
                        &execution.spec.platforms,
                        &execution.results,
                    )?)
                };
                ensure!(digest == &expected, "publication digest changed");
                ensure!(
                    execution
                        .published_digest
                        .as_ref()
                        .is_none_or(|saved| saved == digest),
                    "published candidate changed"
                );
                sql::execute(
                    &mut tx,
                    "UPDATE image_executions SET published_digest=$2 WHERE id=$1",
                    params![id, digest],
                )
                .await?;
            }
        }
        tx.commit().await?;
        Ok(())
    }
    pub async fn finish_image(&self, id: Uuid, status: &str) -> anyhow::Result<()> {
        ensure!(
            ["failed", "canceled"].contains(&status),
            "invalid terminal state"
        );
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        sql::execute(&mut tx,"SELECT b.id FROM builds b JOIN jobs j ON j.build_id=b.id JOIN image_executions e ON e.job_id=j.id WHERE e.id=$1 FOR UPDATE OF b,j",params![id]).await?;
        sql::execute(&mut tx,"UPDATE jobs SET status=$2 WHERE id=(SELECT job_id FROM image_executions WHERE id=$1 AND status IN ('preparing','running') AND destination_credential IS NULL)",params![id,status]).await?;
        sql::execute(&mut tx,"UPDATE image_executions SET status=CASE WHEN $2='failed' AND jsonb_array_length(results)=jsonb_array_length(spec->'platforms') THEN 'publish_failed' ELSE $2 END,cancel_requested=($2='canceled'),error=$3,finished_at=now() WHERE id=$1 AND status IN ('preparing','running')",params![id,status,if status=="failed"{"image Pod failed or timed out"}else{"image execution canceled"}]).await?;
        tx.commit().await?;
        Ok(())
    }
    /// 只接受当前 CR 的失败观察；清理重放不能替换已保存的执行诊断。
    pub async fn fail_image_build(&self, id: Uuid, uid: &str, message: &str) -> anyhow::Result<()> {
        ensure!(
            !uid.is_empty()
                && !message.is_empty()
                && message.len() <= 1024
                && !message.chars().any(char::is_control),
            "invalid ImageBuild failure observation"
        );
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        sql::execute(&mut tx,"SELECT b.id FROM builds b JOIN jobs j ON j.build_id=b.id JOIN image_executions e ON e.job_id=j.id WHERE e.id=$1 FOR UPDATE OF b,j",params![id]).await?;
        ensure!(
            sql::optional_scalar::<Uuid>(
                &mut tx,
                &format!("{LIVE} AND e.image_build_uid=$2 FOR UPDATE OF e"),
                params![id, uid]
            )
            .await?
            .is_some(),
            "ImageBuild failure is stale or canceled"
        );
        sql::execute(&mut tx,"UPDATE jobs SET status='failed' WHERE id=(SELECT job_id FROM image_executions WHERE id=$1 AND destination_credential IS NULL)",params![id]).await?;
        sql::execute(&mut tx,"UPDATE image_executions SET status=CASE WHEN jsonb_array_length(results)=jsonb_array_length(spec->'platforms') THEN 'publish_failed' ELSE 'failed' END,error=$2,finished_at=now() WHERE id=$1",params![id,message]).await?;
        tx.commit().await?;
        Ok(())
    }
    pub async fn image_credentials(&self, project: Uuid) -> Result<Vec<Value>> {
        Ok(sql::scalars(&mut self.pool.clone(),"SELECT to_jsonb(c)-'envelope' FROM image_credentials c WHERE project_id=$1 AND workspace_id=$2 ORDER BY created_at",params![project,self.workspace()?]).await?)
    }
    pub async fn save_image_credential(
        &self,
        project: Uuid,
        id: Uuid,
        name: &str,
        registry_origin: Option<&str>,
        envelope: &str,
    ) -> Result<()> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        self.lock_project_admin(&mut tx, project).await?;
        let kind = if registry_origin.is_some() {
            "registry"
        } else {
            "secret"
        };
        sql::execute(&mut tx,"INSERT INTO image_credentials(id,workspace_id,project_id,name,kind,envelope,registry_origin) VALUES($1,$2,$3,$4,$5,$6,$7)",params![id,self.workspace()?,project,name,kind,envelope,registry_origin]).await?;
        tx.commit().await?;
        Ok(())
    }
    pub async fn image_credential(
        &self,
        project: Uuid,
        id: Uuid,
        kind: &str,
    ) -> anyhow::Result<String> {
        sql::optional_scalar(&mut self.pool.clone(),"SELECT envelope FROM image_credentials WHERE id=$1 AND project_id=$2 AND kind=$3 AND enabled",params![id,project,kind]).await?.ok_or_else(||anyhow::anyhow!("image credential unavailable for project"))
    }

    pub(crate) async fn update_image_credential(
        &self,
        project: Uuid,
        id: Uuid,
        actor: Uuid,
        key: &[u8; 32],
        input: UpdateImageCredential,
    ) -> Result<()> {
        let name = input.name.trim();
        if name.is_empty() || name.len() > 100 {
            return Err(ApiError::BadRequest("invalid image credential name".into()));
        }
        let workspace = self.workspace()?;
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        self.lock_project_admin(&mut tx, project).await?;
        let origin: Option<Option<String>> = sql::optional_scalar(
            &mut tx,
            "SELECT registry_origin FROM image_credentials
             WHERE id=$1 AND project_id=$2 AND workspace_id=$3 AND enabled FOR UPDATE",
            params![id, project, workspace],
        )
        .await?;
        let origin = origin.ok_or(ApiError::NotFound)?;
        let envelope = match input.material {
            None => None,
            Some(material) => {
                let bytes = match (material, origin) {
                    (ReplacementImageMaterial::Registry { username, password }, Some(endpoint))
                        if !username.trim().is_empty() && !password.is_empty() =>
                    {
                        serde_json::to_vec(&RegistryLogin {
                            endpoint,
                            username,
                            password,
                        })
                        .map_err(anyhow::Error::from)?
                    }
                    (ReplacementImageMaterial::Secret { value }, None) => value.into_bytes(),
                    _ => {
                        return Err(ApiError::BadRequest(
                            "invalid image credential material".into(),
                        ));
                    }
                };
                if bytes.is_empty() || bytes.len() > 128 * 1024 {
                    return Err(ApiError::BadRequest(
                        "invalid image credential material".into(),
                    ));
                }
                let bytes = Zeroizing::new(bytes);
                Some(crypto::seal_context(
                    key,
                    &bytes,
                    format!("image-credential/{project}/{id}").as_bytes(),
                )?)
            }
        };
        sql::execute(
            &mut tx,
            "UPDATE image_credentials SET name=$4, envelope=COALESCE($5, envelope)
             WHERE id=$1 AND project_id=$2 AND workspace_id=$3",
            params![id, project, workspace, name, &envelope],
        )
        .await?;
        sql::execute(
            &mut tx,
            "INSERT INTO audit_events(workspace_id,actor,action,resource_id,details)
             VALUES($1,$2,'image_credential.update',$3,$4)",
            params![
                workspace,
                actor.to_string(),
                id.to_string(),
                json!({"project":project,"material_replaced":envelope.is_some()})
            ],
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn disable_image_credential(&self, project: Uuid, id: Uuid) -> Result<()> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        self.lock_project_admin(&mut tx, project).await?;
        sql::execute(&mut tx,"UPDATE image_credentials SET enabled=false WHERE id=$1 AND project_id=$2 AND workspace_id=$3",params![id,project,self.workspace()?]).await?;
        tx.commit().await?;
        Ok(())
    }
    pub(crate) async fn image_builder_identities(
        &self,
        keys: &[ImageBuilderKey],
    ) -> Result<BTreeMap<Uuid, ImageBuilderIdentity>> {
        if keys.is_empty() {
            return Ok(BTreeMap::new());
        }
        let keys = serde_json::to_value(keys).map_err(anyhow::Error::from)?;
        let rows: Vec<ImageBuilderIdentityRow> = sql::tuples(
            &mut self.pool.clone(),
            "SELECT requested.uid, p.name, b.number, CASE WHEN b.id IS NOT NULL THEN j.target END,
                    CASE WHEN b.id IS NOT NULL THEN e.status END
             FROM jsonb_to_recordset($2) AS requested(uid uuid, project_id uuid, execution_id uuid)
             JOIN projects p ON p.id=requested.project_id AND p.workspace_id=$1
             LEFT JOIN image_executions e ON e.id=requested.execution_id
                 AND e.workspace_id=p.workspace_id AND e.project_id=p.id
                 AND e.image_build_uid=requested.uid::text
             LEFT JOIN jobs j ON j.id=e.job_id AND j.workspace_id=p.workspace_id
             LEFT JOIN builds b ON b.id=j.build_id AND b.workspace_id=p.workspace_id AND b.project_id=p.id",
            params![self.workspace()?, keys],
        )
        .await?;
        Ok(rows
            .into_iter()
            .map(
                |(uid, project_name, build_number, target, execution_status)| {
                    (
                        uid,
                        ImageBuilderIdentity {
                            project_name: Some(project_name),
                            build_number,
                            target,
                            execution_status,
                        },
                    )
                },
            )
            .collect())
    }

    pub async fn images(&self, visible: &[Uuid], project: Option<Uuid>) -> Result<Vec<Value>> {
        let query = super::delivery_history::HistoryQuery::for_project(project);
        Ok(
            serde_json::from_value(self.image_catalog(visible, query).await?)
                .map_err(anyhow::Error::from)?,
        )
    }

    pub(super) fn catalog_registry() -> Option<String> {
        std::env::var("ARTIFACTORY_REGISTRY_URL")
            .ok()
            .filter(|endpoint| {
                artifactory_image_protocol::RegistryLogin {
                    endpoint: endpoint.clone(),
                    username: String::new(),
                    password: String::new(),
                }
                .validate(true)
                .is_ok()
            })
    }

    pub async fn image_history(&self, build: Uuid) -> anyhow::Result<Vec<Value>> {
        Ok(sql::scalars(&mut self.pool.clone(),"SELECT to_jsonb(e)-'task_envelope'-'build_token_hash'-'publish_token_hash' FROM image_executions e JOIN jobs j ON j.id=e.job_id WHERE j.build_id=$1 ORDER BY e.created_at",params![build]).await?)
    }
    pub async fn image_log_keys(&self, id: Uuid, after: i64) -> Result<Vec<Value>> {
        Ok(sql::scalars(&mut self.pool.clone(),"SELECT to_jsonb(l) FROM image_logs l JOIN image_executions e ON e.id=l.execution_id WHERE l.execution_id=$1 AND e.workspace_id=$2 AND l.id>$3 ORDER BY l.id LIMIT 100",params![id,self.workspace()?,after]).await?)
    }
    pub async fn request_image_publication(
        &self,
        parent: Uuid,
        id: Uuid,
        destination: Option<Uuid>,
        repository: Option<&str>,
        tags: &[String],
        hash: &str,
    ) -> Result<()> {
        if destination.is_none()
            || repository.is_none_or(|repo| !artifactory_image_protocol::repository(repo))
            || !tags.is_empty()
        {
            return Err(ApiError::BadRequest("external distribution requires a credential and repository; tags come from Release".into()));
        }
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        let selected: Value = sql::optional_scalar(&mut tx,
            "SELECT jsonb_build_object('project',r.project_id,'version',r.version,'repository',ri.repository,'digest',ri.root_digest) FROM releases r JOIN release_deliveries d ON d.release_id=r.id JOIN release_images ri ON ri.release_id=r.id JOIN image_artifacts a ON a.id=ri.image_id JOIN image_executions e ON e.id=a.execution_id WHERE e.id=$1 AND r.workspace_id=$2 AND r.status='published' AND e.status='succeeded' FOR SHARE OF r",
            params![parent,self.workspace()?]).await?.ok_or_else(|| ApiError::Conflict("only an image selected by a published Release can be distributed".into()))?;
        let project: Uuid =
            serde_json::from_value(selected["project"].clone()).map_err(anyhow::Error::from)?;
        self.scope
            .as_ref()
            .ok_or(ApiError::Unauthorized)?
            .project(project, "release")?;
        sql::execute(
            &mut tx,
            "SELECT require_active_project($1)",
            params![project],
        )
        .await?;
        let credential: Option<Uuid> = sql::optional_scalar(&mut tx,"SELECT id FROM image_credentials WHERE id=$1 AND project_id=$2 AND workspace_id=$3 AND kind='registry' AND enabled FOR SHARE",params![destination,project,self.workspace()?]).await?;
        if credential.is_none() {
            return Err(ApiError::BadRequest(
                "image credential unavailable for project".into(),
            ));
        }
        let version = selected["version"].as_str().ok_or(ApiError::NotFound)?;
        let source = selected["repository"].as_str().ok_or(ApiError::NotFound)?;
        let digest = selected["digest"].as_str().ok_or(ApiError::NotFound)?;
        let n=sql::execute(&mut tx,"INSERT INTO image_executions(id,workspace_id,project_id,job_id,source_manifest_id,plan_revision_id,parent_id,operation,build_token_hash,publish_token_hash,spec,results,candidate_repository,destination_repository,destination_credential,destination_registry,tags,root_digest,deadline_at) SELECT $2,workspace_id,project_id,job_id,source_manifest_id,plan_revision_id,id,'publish','',$3,spec,results,$7,$5,$4,(SELECT registry_origin FROM image_credentials WHERE id=$4),$6,$8,now()+interval '1 hour' FROM image_executions WHERE id=$1",params![parent,id,hash,destination,repository,vec![version.to_owned()],source,digest]).await?;
        if n != 1 {
            return Err(ApiError::NotFound);
        }
        tx.commit().await?;
        Ok(())
    }
}
