//! [INPUT]: 依赖 Emissary 元数据快照和当前设备会话。
//! [OUTPUT]: 持久化启动元数据，读取节点快照、ACP 观测摘要与已验证的预检能力。
//! [POS]: 数据库拒绝退役会话覆盖节点当前快照。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::ControlStore;
use artifactory_database::{params, sql};
use artifactory_emissary_protocol::nodes::MetadataSnapshot;
use serde_json::{Value, json};
use tonic::Status;
use uuid::Uuid;

impl ControlStore {
    pub(crate) async fn register_metadata_session(
        &self,
        node: Uuid,
        session: Uuid,
        owner: Uuid,
        certificate: &str,
        snapshot: &MetadataSnapshot,
    ) -> Result<(), Status> {
        snapshot
            .validate()
            .map_err(|e| Status::invalid_argument(e.to_string()))?;
        let digest = snapshot.digest().map_err(crate::grpc::internal)?;
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await.map_err(crate::grpc::internal)?;
        let current: Option<Option<Uuid>> = sql::optional_scalar(&mut tx,"SELECT startup_id FROM nodes WHERE id=$1 AND certificate_hash=$2 AND NOT revoked AND certificate_expires_at>clock_timestamp() FOR UPDATE", params![node,certificate]).await.map_err(crate::grpc::internal)?;
        let current =
            current.ok_or_else(|| Status::permission_denied("node authorization expired"))?;
        let known: Option<String> = sql::optional_scalar(
            &mut tx,
            "SELECT digest FROM node_startups WHERE node_id=$1 AND startup_id=$2",
            params![node, snapshot.startup_id],
        )
        .await
        .map_err(crate::grpc::internal)?;
        if let Some(known) = known {
            if current != Some(snapshot.startup_id) || known != digest {
                return Err(Status::failed_precondition(
                    "startup retired or immutable metadata changed",
                ));
            }
            // Reconnects change ownership only. Avoid rewriting the potentially
            // TOASTed metadata on every fleet reconnect.
            sql::execute(
                &mut tx,
                "UPDATE nodes SET active_session=$2,connection_owner=$3,last_seen=clock_timestamp() WHERE id=$1",
                params![node, session, owner],
            )
            .await
            .map_err(crate::grpc::internal)?;
        } else {
            sql::execute(
                &mut tx,
                "INSERT INTO node_startups(node_id,startup_id,digest) VALUES($1,$2,$3)",
                params![node, snapshot.startup_id, &digest],
            )
            .await
            .map_err(crate::grpc::internal)?;
            sql::execute(&mut tx,"UPDATE nodes SET active_session=$2,connection_owner=$3,last_seen=clock_timestamp(),startup_id=$4,metadata=$5,metadata_digest=$6,metadata_received_at=clock_timestamp(),capabilities=$7 WHERE id=$1",params![node,session,owner,snapshot.startup_id,json!(snapshot.metadata),digest,json!(snapshot.capabilities)]).await.map_err(crate::grpc::internal)?;
        }
        tx.commit().await.map_err(crate::grpc::internal)?;
        Ok(())
    }

    pub(crate) async fn retry_metadata(
        &self,
        node: Uuid,
        session: Uuid,
        snapshot: &MetadataSnapshot,
    ) -> Result<(), Status> {
        snapshot
            .validate()
            .map_err(|e| Status::invalid_argument(e.to_string()))?;
        let valid:bool=sql::scalar(&mut self.pool.clone(),"SELECT EXISTS(SELECT 1 FROM nodes WHERE id=$1 AND active_session=$2 AND startup_id=$3 AND metadata_digest=$4 AND NOT revoked AND certificate_expires_at>clock_timestamp())",params![node,session,snapshot.startup_id,snapshot.digest().map_err(crate::grpc::internal)?]).await.map_err(crate::grpc::internal)?;
        if !valid {
            return Err(Status::failed_precondition(
                "metadata startup or connection superseded",
            ));
        }
        Ok(())
    }

    pub async fn node_metadata(&self, node: Uuid) -> anyhow::Result<Option<Value>> {
        let mut snapshot: Option<Value> = sql::optional_scalar(
            &mut self.pool.clone(),
            "SELECT jsonb_build_object('node_id',id,'startup_id',startup_id,
                'digest',metadata_digest,'received_at',metadata_received_at,'metadata',metadata) ||
                CASE WHEN capabilities @> $2 AND startup_id IS NOT NULL THEN jsonb_build_object(
                    'online',coalesce(NOT revoked AND last_seen>clock_timestamp()-interval '30 seconds'
                        AND active_session IS NOT NULL AND connection_owner IS NOT NULL
                        AND certificate_expires_at>clock_timestamp(),false),
                    'draining',draining OR ota_draining,
                    'acp',jsonb_build_object('catalog',metadata->'emissary.acp',
                        'preflight_adapters',metadata->($3::text),
                        'observation',diagnostics->'acp','control_session',active_session,
                        'now_ms',floor(extract(epoch FROM clock_timestamp())*1000)::bigint)
                ) ELSE '{}'::jsonb END
             FROM nodes WHERE id=$1",
            params![
                node,
                json!([artifactory_emissary_protocol::acp::CAPABILITY]),
                artifactory_emissary_protocol::acp_capabilities::PREFLIGHT_ADAPTERS_KEY
            ],
        )
        .await?;
        if let Some(snapshot) = &mut snapshot {
            crate::node_query::project_acp(snapshot);
            if let Some(fields) = snapshot.as_object_mut() {
                fields.remove("online");
                fields.remove("draining");
            }
        }
        Ok(snapshot)
    }
}
