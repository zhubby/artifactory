//! [INPUT]: 依赖工作空间事务锁、对象存储连接元数据和带上下文的凭据加密。
//! [OUTPUT]: 保存凭据元数据、写入加密材料、停用材料并记录同事务审计。
//! [POS]: 工作空间对象存储凭据目录与密文的持久化边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::ControlStore;
use crate::{
    crypto,
    error::{ApiError, Result},
};
use artifactory_database::{params, sql};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Input {
    name: String,
    endpoint: String,
    region: String,
    bucket: String,
    access_key_id: Option<String>,
    secret_access_key: Option<String>,
}

#[derive(Serialize)]
struct Material<'a> {
    access_key_id: &'a str,
    secret_access_key: &'a str,
}

struct Credential {
    name: String,
    endpoint: String,
    region: String,
    bucket: String,
    ciphertext: Option<String>,
}

impl Input {
    fn prepare(self, master: &[u8; 32], workspace: Uuid, id: Uuid) -> Result<Credential> {
        let access_key_id = self.access_key_id.map(Zeroizing::new);
        let secret_access_key = self.secret_access_key.map(Zeroizing::new);
        let endpoint = normalize_endpoint(&self.endpoint)?;
        let name = self.name.trim();
        let region = self.region.trim();
        let bucket = self.bucket.trim();
        if !valid_metadata(name, 100)
            || !valid_metadata(region, 100)
            || !valid_metadata(bucket, 255)
            || region.contains(char::is_whitespace)
            || bucket.contains(|ch: char| ch.is_whitespace() || matches!(ch, '/' | '\\'))
        {
            return Err(ApiError::BadRequest(
                "invalid storage credential metadata".into(),
            ));
        }
        let ciphertext = match (&access_key_id, &secret_access_key) {
            (None, None) => None,
            (Some(access_key_id), Some(secret_access_key))
                if valid_metadata(access_key_id, 1024)
                    && valid_metadata(secret_access_key, 4096)
                    && !access_key_id.contains(char::is_whitespace)
                    && !secret_access_key.contains(char::is_whitespace) =>
            {
                let material = Material {
                    access_key_id,
                    secret_access_key,
                };
                let bytes =
                    Zeroizing::new(serde_json::to_vec(&material).map_err(anyhow::Error::from)?);
                let context = format!("storage-credential/{workspace}/{id}/{endpoint}");
                Some(crypto::seal_context(master, &bytes, context.as_bytes())?)
            }
            _ => return Err(invalid_material()),
        };
        Ok(Credential {
            name: name.to_owned(),
            endpoint,
            region: region.to_owned(),
            bucket: bucket.to_owned(),
            ciphertext,
        })
    }
}

fn normalize_endpoint(input: &str) -> Result<String> {
    let invalid = || ApiError::BadRequest("invalid storage endpoint URL".into());
    let endpoint = input.trim();
    if !valid_metadata(endpoint, 2048) || endpoint.contains(char::is_whitespace) {
        return Err(invalid());
    }
    let url = url::Url::parse(endpoint).map_err(|_| invalid())?;
    if !matches!(url.scheme(), "https" | "http")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !matches!(url.path(), "" | "/")
    {
        return Err(invalid());
    }
    Ok(url.origin().ascii_serialization())
}

fn valid_metadata(value: &str, max_len: usize) -> bool {
    !value.is_empty() && value.len() <= max_len && !value.contains(char::is_control)
}

fn invalid_material() -> ApiError {
    ApiError::BadRequest("provide both an access key ID and a secret access key".into())
}

impl ControlStore {
    pub(crate) async fn storage_credentials(&self) -> Result<Vec<Value>> {
        Ok(sql::scalars(
            &mut self.pool.clone(),
            "SELECT jsonb_build_object('id',id,'name',name,'endpoint',endpoint,'region',region,
                 'bucket',bucket,'enabled',enabled,'created_at',created_at)
             FROM storage_credentials WHERE workspace_id=$1 ORDER BY created_at,id",
            params![self.workspace()?],
        )
        .await?)
    }

    pub(crate) async fn create_storage_credential(
        &self,
        actor: Uuid,
        master: &[u8; 32],
        input: Input,
    ) -> Result<Uuid> {
        let workspace = self.workspace()?;
        let id = Uuid::new_v4();
        let credential = input.prepare(master, workspace, id)?;
        let ciphertext = credential.ciphertext.ok_or_else(invalid_material)?;
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        self.lock_admin(&mut tx).await?;
        sql::execute(
            &mut tx,
            "INSERT INTO storage_credentials(id,workspace_id,name,endpoint,region,bucket,ciphertext)
             VALUES($1,$2,$3,$4,$5,$6,$7)",
            params![
                id,
                workspace,
                &credential.name,
                credential.endpoint,
                credential.region,
                credential.bucket,
                ciphertext
            ],
        )
        .await?;
        sql::execute(
            &mut tx,
            "INSERT INTO audit_events(workspace_id,actor,action,resource_id,details)
             VALUES($1,$2,'storage_credential_created',$3,$4)",
            params![
                workspace,
                actor.to_string(),
                id.to_string(),
                json!({"name":credential.name})
            ],
        )
        .await?;
        tx.commit().await?;
        Ok(id)
    }

    pub(crate) async fn update_storage_credential(
        &self,
        id: Uuid,
        actor: Uuid,
        master: &[u8; 32],
        input: Input,
    ) -> Result<()> {
        let workspace = self.workspace()?;
        let credential = input.prepare(master, workspace, id)?;
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        self.lock_admin(&mut tx).await?;
        let (current_endpoint, enabled): (String, bool) = sql::tuple(
            &mut tx,
            "SELECT endpoint,enabled FROM storage_credentials WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
            params![workspace,id],
        )
        .await?;
        if !enabled {
            return Err(ApiError::Conflict("storage credential is disabled".into()));
        }
        if current_endpoint != credential.endpoint && credential.ciphertext.is_none() {
            return Err(ApiError::BadRequest(
                "changing the storage endpoint requires new access keys".into(),
            ));
        }
        let material_replaced = credential.ciphertext.is_some();
        sql::execute(
            &mut tx,
            "UPDATE storage_credentials SET name=$3,endpoint=$4,region=$5,bucket=$6,
                 ciphertext=coalesce($7,ciphertext) WHERE workspace_id=$1 AND id=$2",
            params![
                workspace,
                id,
                credential.name,
                credential.endpoint,
                credential.region,
                credential.bucket,
                credential.ciphertext
            ],
        )
        .await?;
        sql::execute(
            &mut tx,
            "INSERT INTO audit_events(workspace_id,actor,action,resource_id,details)
             VALUES($1,$2,'storage_credential_updated',$3,$4)",
            params![
                workspace,
                actor.to_string(),
                id.to_string(),
                json!({"material_replaced":material_replaced})
            ],
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    pub(crate) async fn disable_storage_credential(&self, id: Uuid, actor: Uuid) -> Result<()> {
        let workspace = self.workspace()?;
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        self.lock_admin(&mut tx).await?;
        sql::execute(
            &mut tx,
            "WITH disabled AS (
                 UPDATE storage_credentials SET enabled=false,ciphertext=NULL
                 WHERE workspace_id=$1 AND id=$2 AND enabled RETURNING name
             )
             INSERT INTO audit_events(workspace_id,actor,action,resource_id,details)
             SELECT $1,$3,'storage_credential_disabled',$4,jsonb_build_object('name',name) FROM disabled",
            params![workspace,id,actor.to_string(),id.to_string()],
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }
}
