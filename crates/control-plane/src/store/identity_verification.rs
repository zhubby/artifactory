//! [INPUT]: 依赖当前候选、Control 租约、私有对象流和草稿发布锁。
//! [OUTPUT]: 领取和续租本地核验。仅在同一租约和策略仍有效时保存回执。
//! [POS]: 对象读取在数据库事务外。复用发布所需的候选及回执合同。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{
    ControlStore,
    artifact_verification::{Artifact, RULE, record_verification},
};
use crate::storage::Storage;
use anyhow::Result;
use artifactory_database::{params, sql};
use serde_json::Value;
use std::time::Duration;
use uuid::Uuid;

pub(crate) struct IdentityClaim {
    pub run: Uuid,
    token: String,
}

impl ControlStore {
    pub(crate) async fn claim_identity(&self) -> Result<Option<IdentityClaim>> {
        let token = Uuid::new_v4().to_string();
        let run = sql::optional_scalar(
            &mut self.pool.clone(),
            "WITH next AS (
                 SELECT r.id FROM planning_runs r JOIN artifact_verifications v ON v.run_id=r.id
                 WHERE r.control_verification AND v.rule=$1 AND r.state IN ('queued','leased')
                   AND (r.state='queued' OR r.lease_expires_at<=clock_timestamp())
                   AND (r.deadline_at IS NULL OR r.deadline_at>clock_timestamp())
                 ORDER BY r.created_at,r.id LIMIT 1 FOR UPDATE OF r SKIP LOCKED
             )
             UPDATE planning_runs r SET state='leased',lease_hash=$2,
                 lease_expires_at=clock_timestamp()+interval '90 seconds',
                 deadline_at=coalesce(deadline_at,clock_timestamp()+interval '65 minutes')
             FROM next WHERE r.id=next.id RETURNING r.id",
            params![RULE, &token],
        )
        .await?;
        Ok(run.map(|run| IdentityClaim { run, token }))
    }

    async fn renew_identity(&self, claim: &IdentityClaim) -> Result<bool> {
        Ok(sql::execute(
            &mut self.pool.clone(),
            "UPDATE planning_runs SET lease_expires_at=clock_timestamp()+interval '90 seconds'
             WHERE id=$1 AND control_verification AND state='leased' AND lease_hash=$2
               AND lease_expires_at>clock_timestamp() AND deadline_at>clock_timestamp()",
            params![claim.run, &claim.token],
        )
        .await?
            == 1)
    }

    pub(crate) async fn verify_identity(
        &self,
        storage: &Storage,
        claim: IdentityClaim,
    ) -> Result<()> {
        if !self.renew_identity(&claim).await? {
            return Ok(());
        }
        let Some(artifact) = self.verification_artifact(claim.run).await? else {
            return self.finish_identity(&claim, None).await;
        };
        let read = storage.verify_artifact(&artifact.object_key, artifact.size, &artifact.sha256);
        tokio::pin!(read);
        loop {
            tokio::select! {
                result = &mut read => {
                    if let Err(error) = &result {
                        tracing::warn!(run=%claim.run, %error, "candidate artifact integrity check failed");
                    }
                    return self.finish_identity(&claim, result.ok().map(|_| &artifact)).await;
                }
                _ = tokio::time::sleep(Duration::from_secs(30)) => {
                    if !self.renew_identity(&claim).await? {
                        return Ok(());
                    }
                }
            }
        }
    }

    async fn finish_identity(
        &self,
        claim: &IdentityClaim,
        verified: Option<&Artifact>,
    ) -> Result<()> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        // 与发布、重试一致，先锁版本和授权范围，再锁构建与核验运行。
        let project: Option<Uuid> = sql::optional_scalar(
            &mut tx,
            "SELECT rel.project_id FROM releases rel JOIN builds b ON b.release_id=rel.id
             JOIN planning_runs r ON r.build_id=b.id WHERE r.id=$1 AND rel.status='draft'
             FOR SHARE OF rel",
            params![claim.run],
        )
        .await?;
        let Some(project) = project else {
            return Ok(());
        };
        sql::execute(
            &mut tx,
            "SELECT require_active_project($1)",
            params![project],
        )
        .await?;
        sql::execute(
            &mut tx,
            "SELECT b.id FROM builds b JOIN planning_runs r ON r.build_id=b.id WHERE r.id=$1
             FOR SHARE OF b",
            params![claim.run],
        )
        .await?;
        let owned: Option<Uuid> = sql::optional_scalar(
            &mut tx,
            "SELECT id FROM planning_runs WHERE id=$1 AND control_verification FOR UPDATE",
            params![claim.run],
        )
        .await?;
        if owned.is_none()
            || !sql::scalar::<bool>(
                &mut tx,
                "SELECT state='leased' AND lease_hash=$2 AND lease_expires_at>clock_timestamp()
               AND deadline_at>clock_timestamp() FROM planning_runs WHERE id=$1",
                params![claim.run, &claim.token],
            )
            .await?
        {
            return Ok(());
        }
        let error = if let Some(artifact) = verified {
            let receipt =
                record_verification(&mut tx, claim.run, &Value::Null, artifact.context()).await?;
            if receipt["accepted"] == true {
                tx.commit().await?;
                return Ok(());
            }
            "artifact verification input or authorization changed"
        } else {
            "candidate artifact integrity check failed"
        };
        sql::execute(&mut tx,
            "UPDATE planning_runs SET state='failed',error=$2,finished_at=clock_timestamp() WHERE id=$1",
            params![claim.run,error]).await?;
        tx.commit().await?;
        Ok(())
    }
}
