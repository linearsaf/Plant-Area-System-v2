// PostgreSQL -> Meilisearch outbox worker matching packages/{drawings,consumables}-core/src/search.ts.
use std::collections::HashMap;
use std::time::Duration;

use chrono::{DateTime, Utc};
use plant_auth::search_settings::{SearchSettingsConfig, build_meili_index_settings};
use plant_common::errors::AppError;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgPool, Row};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::services::R22_ROOM_ID;
use crate::workers::backoff_secs;

const BACKOFF_TABLE: [i64; 5] = [5, 15, 45, 120, 300];
const INDEX_DRAWINGS: &str = "drawings";
const INDEX_DRAWING_REQUESTS: &str = "drawings_requests";
const INDEX_MATERIALS: &str = "consumables_materials";
const INDEX_STOCK_DOCUMENTS: &str = "consumables_documents";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OutboxRow {
    pub id: i64,
    pub entity_type: String,
    pub entity_id: String,
    pub op: String,
    pub attempts: i32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawingSearchDoc {
    pub id: String,
    pub number: String,
    pub title: String,
    pub hac: String,
    pub other_hacs: Vec<String>,
    pub description: String,
    pub discipline_id: Option<String>,
    pub discipline_name: Option<String>,
    pub owner_id: String,
    pub owner_name: String,
    pub source: String,
    pub work_status: String,
    pub current_revision_no: String,
    pub released_revision_no: Option<String>,
    pub has_released: bool,
    pub has_wip: bool,
    pub voided: bool,
    pub released_at_ms: Option<i64>,
    pub updated_at_ms: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawingRequestSearchDoc {
    pub id: String,
    pub number: String,
    pub hac: String,
    pub description: String,
    pub purpose: String,
    pub status: String,
    pub requester_id: String,
    pub requester_name: String,
    pub drafter_id: Option<String>,
    pub drafter_name: Option<String>,
    pub updated_at_ms: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MaterialSearchDoc {
    pub id: String,
    pub mmid: String,
    pub common_name: String,
    pub aliases: String,
    pub description: String,
    pub category: String,
    pub rack: String,
    pub active: bool,
    pub critical: bool,
    pub in_stock: bool,
    pub inventory_active: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StockDocumentSearchDoc {
    pub id: String,
    pub number: String,
    #[serde(rename = "type")]
    pub doc_type: String,
    pub location_id: String,
    pub hec: String,
    pub wo: String,
    pub reservation_no: String,
    pub cost_center: String,
    pub requester_name: String,
    pub actor_name: String,
    pub note: String,
    pub line_count: i32,
    pub created_at_ms: i64,
}

pub fn outbox_backoff_seconds(attempt: i32) -> i64 {
    backoff_secs(attempt, &BACKOFF_TABLE)
}

/// Folds multiple outbox events for the same `(entity_type, entity_id)` using last-row-wins.
pub fn fold_outbox_ops(rows: &[OutboxRow], entity_type: &str) -> (Vec<String>, Vec<String>) {
    let mut order: Vec<String> = Vec::new();
    let mut latest: HashMap<String, bool> = HashMap::new();
    for row in rows {
        if row.entity_type != entity_type {
            continue;
        }
        let is_delete = row.op == "delete";
        if !latest.contains_key(&row.entity_id) {
            order.push(row.entity_id.clone());
        }
        latest.insert(row.entity_id.clone(), is_delete);
    }
    let mut upserts = Vec::new();
    let mut deletes = Vec::new();
    for id in order {
        if latest.get(&id).copied().unwrap_or(false) {
            deletes.push(id);
        } else {
            upserts.push(id);
        }
    }
    (upserts, deletes)
}

pub struct DrawingRowInput {
    pub id: String,
    pub number: Option<String>,
    pub title: Option<String>,
    pub hac: String,
    pub other_hacs: Vec<String>,
    pub description: String,
    pub discipline_id: Option<String>,
    pub discipline_name: Option<String>,
    pub owner_id: String,
    pub owner_name: String,
    pub source: String,
    pub work_status: String,
    pub current_revision_id: Option<String>,
    pub released_revision_id: Option<String>,
    pub current_revision_no: Option<String>,
    pub released_revision_no: Option<String>,
    pub released_at: Option<DateTime<Utc>>,
    pub updated_at: DateTime<Utc>,
    pub voided_at: Option<DateTime<Utc>>,
}

pub fn build_drawing_search_doc(row: DrawingRowInput) -> DrawingSearchDoc {
    let voided = row.voided_at.is_some();
    let has_released = !voided && row.released_revision_id.is_some();
    let has_wip = !voided
        && (row.released_revision_id.is_none()
            || row.current_revision_id != row.released_revision_id);
    DrawingSearchDoc {
        id: row.id,
        number: row.number.unwrap_or_default(),
        title: row.title.unwrap_or_default(),
        hac: row.hac,
        other_hacs: row.other_hacs,
        description: row.description,
        discipline_id: row.discipline_id,
        discipline_name: row.discipline_name,
        owner_id: row.owner_id,
        owner_name: row.owner_name,
        source: row.source,
        work_status: row.work_status,
        current_revision_no: row.current_revision_no.unwrap_or_default(),
        released_revision_no: row.released_revision_no,
        has_released,
        has_wip,
        voided,
        released_at_ms: row.released_at.map(|t| t.timestamp_millis()),
        updated_at_ms: row.updated_at.timestamp_millis(),
    }
}

#[derive(Clone)]
pub struct MeiliSyncClient {
    http: reqwest::Client,
    base_url: String,
    api_key: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MeiliEnqueuedTask {
    task_uid: u64,
}

#[derive(Deserialize)]
struct MeiliTaskStatus {
    status: String,
    #[serde(default)]
    error: Option<serde_json::Value>,
}

impl MeiliSyncClient {
    pub fn new(http: reqwest::Client, base_url: String, api_key: Option<String>) -> Self {
        Self {
            http,
            base_url: base_url.trim_end_matches('/').to_string(),
            api_key,
        }
    }

    fn apply_auth(&self, req: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        match &self.api_key {
            Some(key) if !key.is_empty() => req.bearer_auth(key),
            _ => req,
        }
    }

    pub async fn add_documents<T: Serialize>(
        &self,
        index: &str,
        docs: &[T],
        shutdown: &CancellationToken,
    ) -> Result<(), String> {
        if docs.is_empty() {
            return Ok(());
        }
        let url = format!("{}/indexes/{index}/documents?primaryKey=id", self.base_url);
        let resp = self
            .apply_auth(self.http.post(url))
            .timeout(Duration::from_secs(10))
            .json(docs)
            .send()
            .await
            .map_err(|e| format!("Meilisearch add_documents error: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Meilisearch add_documents HTTP {}", resp.status()));
        }
        let enqueued: MeiliEnqueuedTask = resp
            .json()
            .await
            .map_err(|e| format!("Meilisearch task response invalid: {e}"))?;
        self.wait_task(enqueued.task_uid, shutdown).await
    }

    pub async fn delete_documents(
        &self,
        index: &str,
        ids: &[String],
        shutdown: &CancellationToken,
    ) -> Result<(), String> {
        if ids.is_empty() {
            return Ok(());
        }
        let url = format!("{}/indexes/{index}/documents/delete-batch", self.base_url);
        let resp = self
            .apply_auth(self.http.post(url))
            .timeout(Duration::from_secs(10))
            .json(ids)
            .send()
            .await
            .map_err(|e| format!("Meilisearch delete_documents error: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!(
                "Meilisearch delete_documents HTTP {}",
                resp.status()
            ));
        }
        let enqueued: MeiliEnqueuedTask = resp
            .json()
            .await
            .map_err(|e| format!("Meilisearch task response invalid: {e}"))?;
        self.wait_task(enqueued.task_uid, shutdown).await
    }

    pub async fn index_exists(&self, index: &str) -> Result<bool, String> {
        let url = format!("{}/indexes/{index}", self.base_url);
        let resp = self
            .apply_auth(self.http.get(url))
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .map_err(|e| format!("Meilisearch get_index error: {e}"))?;
        if resp.status().is_success() {
            Ok(true)
        } else if resp.status() == reqwest::StatusCode::NOT_FOUND {
            Ok(false)
        } else {
            Err(format!("Meilisearch get_index HTTP {}", resp.status()))
        }
    }

    pub async fn create_index(
        &self,
        index: &str,
        shutdown: &CancellationToken,
    ) -> Result<(), String> {
        let url = format!("{}/indexes", self.base_url);
        let resp = self
            .apply_auth(self.http.post(url))
            .timeout(Duration::from_secs(10))
            .json(&json!({ "uid": index, "primaryKey": "id" }))
            .send()
            .await
            .map_err(|e| format!("Meilisearch create_index error: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Meilisearch create_index HTTP {}", resp.status()));
        }
        let enqueued: MeiliEnqueuedTask = resp
            .json()
            .await
            .map_err(|e| format!("Meilisearch create_index response invalid: {e}"))?;
        self.wait_task(enqueued.task_uid, shutdown).await
    }

    pub async fn delete_index_if_exists(
        &self,
        index: &str,
        shutdown: &CancellationToken,
    ) -> Result<(), String> {
        let url = format!("{}/indexes/{index}", self.base_url);
        let resp = self
            .apply_auth(self.http.delete(url))
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|e| format!("Meilisearch delete_index error: {e}"))?;
        if resp.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(());
        }
        if !resp.status().is_success() {
            return Err(format!("Meilisearch delete_index HTTP {}", resp.status()));
        }
        let enqueued: MeiliEnqueuedTask = resp
            .json()
            .await
            .map_err(|e| format!("Meilisearch delete_index response invalid: {e}"))?;
        self.wait_task(enqueued.task_uid, shutdown).await
    }

    pub async fn update_settings(
        &self,
        index: &str,
        settings: &Value,
        shutdown: &CancellationToken,
    ) -> Result<(), String> {
        let url = format!("{}/indexes/{index}/settings", self.base_url);
        let resp = self
            .apply_auth(self.http.patch(url))
            .timeout(Duration::from_secs(10))
            .json(settings)
            .send()
            .await
            .map_err(|e| format!("Meilisearch update_settings error: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!(
                "Meilisearch update_settings HTTP {}",
                resp.status()
            ));
        }
        let enqueued: MeiliEnqueuedTask = resp
            .json()
            .await
            .map_err(|e| format!("Meilisearch update_settings response invalid: {e}"))?;
        self.wait_task(enqueued.task_uid, shutdown).await
    }

    pub async fn apply_settings_to_indexes(
        &self,
        config: &SearchSettingsConfig,
        indexes: &[&str],
        shutdown: &CancellationToken,
    ) -> Result<(), String> {
        for &name in indexes {
            if !self.index_exists(name).await? {
                self.create_index(name, shutdown).await?;
            }
            let settings = build_meili_index_settings(name, config);
            self.update_settings(name, &settings, shutdown).await?;
        }
        Ok(())
    }

    pub async fn swap_indexes(
        &self,
        from: &str,
        to: &str,
        rename: bool,
        shutdown: &CancellationToken,
    ) -> Result<(), String> {
        let url = format!("{}/swap-indexes", self.base_url);
        let resp = self
            .apply_auth(self.http.post(url))
            .timeout(Duration::from_secs(15))
            .json(&json!([{ "indexes": [from, to], "rename": rename }]))
            .send()
            .await
            .map_err(|e| format!("Meilisearch swap_indexes error: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Meilisearch swap_indexes HTTP {}", resp.status()));
        }
        let enqueued: MeiliEnqueuedTask = resp
            .json()
            .await
            .map_err(|e| format!("Meilisearch swap_indexes response invalid: {e}"))?;
        self.wait_task(enqueued.task_uid, shutdown).await
    }

    pub async fn reindex_atomic_streamed<F, Fut>(
        &self,
        index_name: &str,
        config: &SearchSettingsConfig,
        shutdown: &CancellationToken,
        push_chunks: F,
    ) -> Result<usize, AppError>
    where
        F: FnOnce(String) -> Fut,
        Fut: std::future::Future<Output = Result<usize, AppError>>,
    {
        let suffix = Uuid::new_v4().simple().to_string();
        let staging = format!("{index_name}__staging_{}", &suffix[..12]);
        let search_err =
            || AppError::unavailable("Gagal mereindeks indeks pencarian.", "SEARCH_UNAVAILABLE");
        let run = async {
            self.create_index(&staging, shutdown)
                .await
                .map_err(|_| search_err())?;
            let settings = build_meili_index_settings(index_name, config);
            self.update_settings(&staging, &settings, shutdown)
                .await
                .map_err(|_| search_err())?;
            let total = push_chunks(staging.clone()).await?;
            let exists = self
                .index_exists(index_name)
                .await
                .map_err(|_| search_err())?;
            if exists {
                self.swap_indexes(index_name, &staging, false, shutdown)
                    .await
                    .map_err(|_| search_err())?;
                let _ = self.delete_index_if_exists(&staging, shutdown).await;
            } else {
                self.swap_indexes(&staging, index_name, true, shutdown)
                    .await
                    .map_err(|_| search_err())?;
            }
            Ok(total)
        }
        .await;
        if run.is_err() {
            let _ = self.delete_index_if_exists(&staging, shutdown).await;
        }
        run
    }

    pub async fn get_version(&self, timeout: Duration) -> Result<String, String> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct VersionRes {
            pkg_version: String,
        }
        let url = format!("{}/version", self.base_url);
        let resp = self
            .apply_auth(self.http.get(url))
            .timeout(timeout)
            .send()
            .await
            .map_err(|e| format!("Meilisearch version error: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Meilisearch version HTTP {}", resp.status()));
        }
        resp.json::<VersionRes>()
            .await
            .map(|v| v.pkg_version)
            .map_err(|e| format!("Meilisearch version JSON invalid: {e}"))
    }

    pub async fn get_stats(&self, timeout: Duration) -> Result<MeiliStats, String> {
        let url = format!("{}/stats", self.base_url);
        let resp = self
            .apply_auth(self.http.get(url))
            .timeout(timeout)
            .send()
            .await
            .map_err(|e| format!("Meilisearch stats error: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Meilisearch stats HTTP {}", resp.status()));
        }
        resp.json::<MeiliStats>()
            .await
            .map_err(|e| format!("Meilisearch stats JSON invalid: {e}"))
    }

    pub async fn get_task_total(&self, statuses: &str, timeout: Duration) -> Result<u64, String> {
        #[derive(Deserialize)]
        struct TaskListRes {
            #[serde(default)]
            total: Option<u64>,
        }
        let url = format!("{}/tasks?statuses={statuses}&limit=1", self.base_url);
        let resp = self
            .apply_auth(self.http.get(url))
            .timeout(timeout)
            .send()
            .await
            .map_err(|e| format!("Meilisearch tasks error: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Meilisearch tasks HTTP {}", resp.status()));
        }
        resp.json::<TaskListRes>()
            .await
            .map(|r| r.total.unwrap_or(0))
            .map_err(|e| format!("Meilisearch tasks JSON invalid: {e}"))
    }

    pub async fn search_index(
        &self,
        index: &str,
        q: &str,
        limit: usize,
        timeout: Duration,
    ) -> Result<MeiliTestSearchRes, String> {
        let url = format!("{}/indexes/{index}/search", self.base_url);
        let resp = self
            .apply_auth(self.http.post(url))
            .timeout(timeout)
            .json(&json!({ "q": q, "limit": limit }))
            .send()
            .await
            .map_err(|e| format!("Meilisearch search error: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Meilisearch search HTTP {}", resp.status()));
        }
        resp.json::<MeiliTestSearchRes>()
            .await
            .map_err(|e| format!("Meilisearch search JSON invalid: {e}"))
    }

    async fn wait_task(&self, task_uid: u64, shutdown: &CancellationToken) -> Result<(), String> {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(60);
        let url = format!("{}/tasks/{task_uid}", self.base_url);
        loop {
            let resp = self
                .apply_auth(self.http.get(&url))
                .timeout(Duration::from_secs(10))
                .send()
                .await
                .map_err(|e| format!("Meilisearch task poll error: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("Meilisearch task poll HTTP {}", resp.status()));
            }
            let status: MeiliTaskStatus = resp
                .json()
                .await
                .map_err(|e| format!("Meilisearch task JSON invalid: {e}"))?;
            match status.status.as_str() {
                "succeeded" => return Ok(()),
                "failed" | "canceled" => {
                    return Err(format!(
                        "Meilisearch task {task_uid} {}: {:?}",
                        status.status, status.error
                    ));
                }
                _ => {
                    if tokio::time::Instant::now() >= deadline {
                        return Err(format!("Meilisearch task {task_uid} timeout"));
                    }
                    tokio::select! {
                        () = shutdown.cancelled() => return Err("shutdown interrupted waitTask".into()),
                        () = tokio::time::sleep(Duration::from_millis(150)) => {}
                    }
                }
            }
        }
    }
}

async fn claim_batch(pool: &PgPool, limit: i64) -> Result<Vec<OutboxRow>, sqlx::Error> {
    let rows = sqlx::query(
        r#"
        WITH picked AS (
          SELECT id
          FROM search_outbox
          WHERE next_attempt_at <= NOW()
          ORDER BY id
          LIMIT $1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE search_outbox s
        SET next_attempt_at = NOW() + INTERVAL '60 seconds'
        FROM picked
        WHERE s.id = picked.id
        RETURNING s.id, s.entity_type, s.entity_id, s.op, s.attempts
        "#,
    )
    .bind(limit)
    .fetch_all(pool)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(OutboxRow {
            id: row.try_get("id")?,
            entity_type: row.try_get("entity_type")?,
            entity_id: row.try_get("entity_id")?,
            op: row.try_get("op")?,
            attempts: row.try_get("attempts")?,
        });
    }
    Ok(out)
}

async fn delete_processed(pool: &PgPool, ids: &[i64]) -> Result<(), sqlx::Error> {
    if ids.is_empty() {
        return Ok(());
    }
    sqlx::query("DELETE FROM search_outbox WHERE id = ANY($1)")
        .bind(ids)
        .execute(pool)
        .await?;
    Ok(())
}

async fn mark_failed(
    pool: &PgPool,
    ids: &[i64],
    backoff_seconds: i64,
    error_message: &str,
) -> Result<(), sqlx::Error> {
    if ids.is_empty() {
        return Ok(());
    }
    let truncated: String = error_message.chars().take(500).collect();
    sqlx::query(
        r#"
        UPDATE search_outbox
        SET attempts = attempts + 1,
            next_attempt_at = NOW() + ($2 * INTERVAL '1 second'),
            last_error = $3
        WHERE id = ANY($1)
        "#,
    )
    .bind(ids)
    .bind(backoff_seconds)
    .bind(truncated)
    .execute(pool)
    .await?;
    Ok(())
}

async fn fetch_drawing_docs(
    conn: &mut sqlx::PgConnection,
    ids: &[String],
) -> Result<Vec<DrawingSearchDoc>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        r#"
        SELECT
          d.id,
          d.number,
          d.title,
          d.hac,
          d.description,
          d.discipline_id,
          disc.name AS discipline_name,
          d.owner_id,
          d.owner_name,
          d.source,
          d.work_status,
          d.current_revision_id,
          d.released_revision_id,
          cr.revision_no AS current_revision_no,
          rr.revision_no AS released_revision_no,
          d.released_at,
          d.updated_at,
          d.voided_at
        FROM drawings d
        LEFT JOIN disciplines disc ON disc.id = d.discipline_id
        LEFT JOIN drawing_revisions cr ON cr.id = d.current_revision_id
        LEFT JOIN drawing_revisions rr ON rr.id = d.released_revision_id
        WHERE d.id = ANY($1)
        "#,
    )
    .bind(ids)
    .fetch_all(&mut *conn)
    .await?;

    if rows.is_empty() {
        return Ok(Vec::new());
    }

    let mut drawing_ids = Vec::with_capacity(rows.len());
    for row in &rows {
        drawing_ids.push(row.try_get::<String, _>("id")?);
    }

    let hac_rows = sqlx::query(
        r#"
        SELECT drawing_id, hac
        FROM drawing_hacs
        WHERE drawing_id = ANY($1)
        ORDER BY drawing_id ASC, position ASC
        "#,
    )
    .bind(&drawing_ids)
    .fetch_all(&mut *conn)
    .await?;

    let mut hac_map: HashMap<String, Vec<String>> = HashMap::new();
    for h in hac_rows {
        let did: String = h.try_get("drawing_id")?;
        let hac: String = h.try_get("hac")?;
        hac_map.entry(did).or_default().push(hac);
    }

    let mut docs = Vec::with_capacity(rows.len());
    for row in rows {
        let id: String = row.try_get("id")?;
        let other_hacs = hac_map.remove(&id).unwrap_or_default();
        docs.push(build_drawing_search_doc(DrawingRowInput {
            id,
            number: row.try_get("number")?,
            title: row.try_get("title")?,
            hac: row.try_get("hac")?,
            other_hacs,
            description: row.try_get("description")?,
            discipline_id: row.try_get("discipline_id")?,
            discipline_name: row.try_get("discipline_name")?,
            owner_id: row.try_get("owner_id")?,
            owner_name: row.try_get("owner_name")?,
            source: row.try_get("source")?,
            work_status: row.try_get("work_status")?,
            current_revision_id: row.try_get("current_revision_id")?,
            released_revision_id: row.try_get("released_revision_id")?,
            current_revision_no: row.try_get("current_revision_no")?,
            released_revision_no: row.try_get("released_revision_no")?,
            released_at: row.try_get("released_at")?,
            updated_at: row.try_get("updated_at")?,
            voided_at: row.try_get("voided_at")?,
        }));
    }
    Ok(docs)
}

async fn fetch_drawing_request_docs(
    conn: &mut sqlx::PgConnection,
    ids: &[String],
) -> Result<Vec<DrawingRequestSearchDoc>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        r#"
        SELECT
          id,
          number,
          hac,
          description,
          purpose,
          status,
          requester_id,
          requester_name,
          drafter_id,
          drafter_name,
          updated_at
        FROM drawing_requests
        WHERE id = ANY($1)
        "#,
    )
    .bind(ids)
    .fetch_all(&mut *conn)
    .await?;

    let mut docs = Vec::with_capacity(rows.len());
    for row in rows {
        let updated_at: DateTime<Utc> = row.try_get("updated_at")?;
        docs.push(DrawingRequestSearchDoc {
            id: row.try_get("id")?,
            number: row.try_get("number")?,
            hac: row.try_get("hac")?,
            description: row.try_get("description")?,
            purpose: row.try_get("purpose")?,
            status: row.try_get("status")?,
            requester_id: row.try_get("requester_id")?,
            requester_name: row.try_get("requester_name")?,
            drafter_id: row.try_get("drafter_id")?,
            drafter_name: row.try_get("drafter_name")?,
            updated_at_ms: updated_at.timestamp_millis(),
        });
    }
    Ok(docs)
}

async fn fetch_material_docs(
    conn: &mut sqlx::PgConnection,
    ids: &[String],
) -> Result<Vec<MaterialSearchDoc>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        r#"
        SELECT
          m.id,
          m.mmid,
          m.common_name,
          m.aliases,
          m.description,
          m.category,
          COALESCE(i.rack, '') AS rack,
          m.active,
          m.critical,
          (i.id IS NOT NULL) AS in_stock,
          COALESCE(i.active AND m.active AND l.active, false) AS inventory_active
        FROM materials m
        LEFT JOIN inventory i ON i.material_id = m.id AND i.location_id = $2
        LEFT JOIN locations l ON l.id = i.location_id
        WHERE m.id = ANY($1)
        "#,
    )
    .bind(ids)
    .bind(R22_ROOM_ID)
    .fetch_all(&mut *conn)
    .await?;

    let mut docs = Vec::with_capacity(rows.len());
    for row in rows {
        docs.push(MaterialSearchDoc {
            id: row.try_get("id")?,
            mmid: row.try_get("mmid")?,
            common_name: row.try_get("common_name")?,
            aliases: row.try_get("aliases")?,
            description: row.try_get("description")?,
            category: row.try_get("category")?,
            rack: row.try_get("rack")?,
            active: row.try_get("active")?,
            critical: row.try_get("critical")?,
            in_stock: row.try_get("in_stock")?,
            inventory_active: row.try_get("inventory_active")?,
        });
    }
    Ok(docs)
}

async fn fetch_stock_document_docs(
    conn: &mut sqlx::PgConnection,
    ids: &[String],
) -> Result<Vec<StockDocumentSearchDoc>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        r#"
        SELECT
          id,
          number,
          type,
          location_id,
          hec,
          wo,
          reservation_no,
          cost_center,
          requester_name,
          actor_name,
          note,
          line_count,
          created_at
        FROM stock_documents
        WHERE id = ANY($1)
        "#,
    )
    .bind(ids)
    .fetch_all(&mut *conn)
    .await?;

    let mut docs = Vec::with_capacity(rows.len());
    for row in rows {
        let created_at: DateTime<Utc> = row.try_get("created_at")?;
        docs.push(StockDocumentSearchDoc {
            id: row.try_get("id")?,
            number: row.try_get("number")?,
            doc_type: row.try_get("type")?,
            location_id: row.try_get("location_id")?,
            hec: row.try_get("hec")?,
            wo: row.try_get("wo")?,
            reservation_no: row.try_get("reservation_no")?,
            cost_center: row.try_get("cost_center")?,
            requester_name: row.try_get("requester_name")?,
            actor_name: row.try_get("actor_name")?,
            note: row.try_get("note")?,
            line_count: row.try_get("line_count")?,
            created_at_ms: created_at.timestamp_millis(),
        });
    }
    Ok(docs)
}

async fn process_drawings_batch(
    pool: &PgPool,
    meili: &MeiliSyncClient,
    batch: &[OutboxRow],
    shutdown: &CancellationToken,
) -> Result<(), String> {
    let (drawing_upserts, mut drawing_deletes) = fold_outbox_ops(batch, "drawing");
    if !drawing_upserts.is_empty() {
        let mut conn = pool
            .acquire()
            .await
            .map_err(|e| format!("acquire drawings db failed: {e}"))?;
        let docs = fetch_drawing_docs(&mut conn, &drawing_upserts)
            .await
            .map_err(|e| format!("fetch drawing docs failed: {e}"))?;
        drop(conn);
        for id in &drawing_upserts {
            if !docs.iter().any(|d| &d.id == id) {
                drawing_deletes.push(id.clone());
            }
        }
        meili.add_documents(INDEX_DRAWINGS, &docs, shutdown).await?;
    }
    meili
        .delete_documents(INDEX_DRAWINGS, &drawing_deletes, shutdown)
        .await?;

    let (req_upserts, mut req_deletes) = fold_outbox_ops(batch, "request");
    if !req_upserts.is_empty() {
        let mut conn = pool
            .acquire()
            .await
            .map_err(|e| format!("acquire drawings db failed: {e}"))?;
        let docs = fetch_drawing_request_docs(&mut conn, &req_upserts)
            .await
            .map_err(|e| format!("fetch drawing request docs failed: {e}"))?;
        drop(conn);
        for id in &req_upserts {
            if !docs.iter().any(|d| &d.id == id) {
                req_deletes.push(id.clone());
            }
        }
        meili
            .add_documents(INDEX_DRAWING_REQUESTS, &docs, shutdown)
            .await?;
    }
    meili
        .delete_documents(INDEX_DRAWING_REQUESTS, &req_deletes, shutdown)
        .await
}

async fn process_consumables_batch(
    pool: &PgPool,
    meili: &MeiliSyncClient,
    batch: &[OutboxRow],
    shutdown: &CancellationToken,
) -> Result<(), String> {
    let (mat_upserts, mut mat_deletes) = fold_outbox_ops(batch, "material");
    if !mat_upserts.is_empty() {
        let mut conn = pool
            .acquire()
            .await
            .map_err(|e| format!("acquire consumables db failed: {e}"))?;
        let docs = fetch_material_docs(&mut conn, &mat_upserts)
            .await
            .map_err(|e| format!("fetch material docs failed: {e}"))?;
        drop(conn);
        for id in &mat_upserts {
            if !docs.iter().any(|d| &d.id == id) {
                mat_deletes.push(id.clone());
            }
        }
        meili
            .add_documents(INDEX_MATERIALS, &docs, shutdown)
            .await?;
    }
    meili
        .delete_documents(INDEX_MATERIALS, &mat_deletes, shutdown)
        .await?;

    let (doc_upserts, mut doc_deletes) = fold_outbox_ops(batch, "document");
    if !doc_upserts.is_empty() {
        let mut conn = pool
            .acquire()
            .await
            .map_err(|e| format!("acquire consumables db failed: {e}"))?;
        let docs = fetch_stock_document_docs(&mut conn, &doc_upserts)
            .await
            .map_err(|e| format!("fetch stock document docs failed: {e}"))?;
        drop(conn);
        for id in &doc_upserts {
            if !docs.iter().any(|d| &d.id == id) {
                doc_deletes.push(id.clone());
            }
        }
        meili
            .add_documents(INDEX_STOCK_DOCUMENTS, &docs, shutdown)
            .await?;
    }
    meili
        .delete_documents(INDEX_STOCK_DOCUMENTS, &doc_deletes, shutdown)
        .await
}

async fn drain_domain_loop<F, Fut>(
    domain: &'static str,
    pool: PgPool,
    poll_interval: Duration,
    batch_size: i64,
    shutdown: CancellationToken,
    mut process: F,
) where
    F: FnMut(Vec<OutboxRow>) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    tracing::info!(domain, "search outbox worker started");
    loop {
        if shutdown.is_cancelled() {
            break;
        }
        let had_more = match claim_batch(&pool, batch_size).await {
            Ok(batch) if batch.is_empty() => false,
            Ok(batch) => {
                let ids: Vec<i64> = batch.iter().map(|b| b.id).collect();
                let max_attempts = batch
                    .iter()
                    .map(|b| b.attempts.saturating_add(1))
                    .max()
                    .unwrap_or(1);
                let count = batch.len();
                match process(batch).await {
                    Ok(()) => {
                        if let Err(err) = delete_processed(&pool, &ids).await {
                            tracing::error!(domain, error = %err, "outbox delete processed failed");
                        } else {
                            tracing::debug!(domain, count, "outbox batch flushed");
                        }
                        count as i64 >= batch_size
                    }
                    Err(err) => {
                        let backoff = outbox_backoff_seconds(max_attempts);
                        if let Err(mark_err) = mark_failed(&pool, &ids, backoff, &err).await {
                            tracing::error!(domain, error = %mark_err, "outbox mark_failed error");
                        }
                        tracing::warn!(domain, count, max_attempts, backoff, error = %err, "outbox flush failed");
                        false
                    }
                }
            }
            Err(err) => {
                tracing::warn!(domain, error = %err, "outbox claim_batch failed");
                false
            }
        };

        if !had_more {
            tokio::select! {
                () = shutdown.cancelled() => break,
                () = tokio::time::sleep(poll_interval) => {}
            }
        }
    }
    tracing::info!(domain, "search outbox worker stopped");
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboxStats {
    pub pending: i64,
    pub failed: i64,
    pub oldest_created_at: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeiliStats {
    #[serde(default)]
    pub database_size: u64,
    #[serde(default)]
    pub indexes: HashMap<String, MeiliIndexStat>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeiliIndexStat {
    #[serde(default)]
    pub number_of_documents: u64,
    #[serde(default)]
    pub is_indexing: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeiliTestSearchRes {
    #[serde(default)]
    pub processing_time_ms: u64,
    #[serde(default)]
    pub estimated_total_hits: Option<usize>,
    #[serde(default)]
    pub hits: Vec<Value>,
}

pub async fn outbox_stats(pool: &PgPool) -> Result<OutboxStats, sqlx::Error> {
    let row = sqlx::query(
        r#"
        SELECT
          COUNT(*)::bigint AS pending,
          COUNT(*) FILTER (WHERE attempts > 0)::bigint AS failed,
          MIN(created_at) AS oldest_created_at
        FROM search_outbox
        "#,
    )
    .fetch_one(pool)
    .await?;
    let oldest: Option<DateTime<Utc>> = row.try_get("oldest_created_at")?;
    Ok(OutboxStats {
        pending: row.try_get("pending")?,
        failed: row.try_get("failed")?,
        oldest_created_at: oldest.map(|t| t.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)),
    })
}

pub async fn flush_consumables_outbox_now(
    pool: &PgPool,
    meili: &MeiliSyncClient,
) -> Result<usize, AppError> {
    let shutdown = CancellationToken::new();
    let mut total = 0usize;
    loop {
        let batch = claim_batch(pool, 100)
            .await
            .map_err(|_| AppError::unavailable("Gagal membaca outbox Consumables.", "DB_ERROR"))?;
        if batch.is_empty() {
            break;
        }
        let ids: Vec<i64> = batch.iter().map(|b| b.id).collect();
        let count = batch.len();
        let max_attempts = batch
            .iter()
            .map(|b| b.attempts.saturating_add(1))
            .max()
            .unwrap_or(1);
        match process_consumables_batch(pool, meili, &batch, &shutdown).await {
            Ok(()) => {
                delete_processed(pool, &ids)
                    .await
                    .map_err(|_| AppError::internal("Gagal menghapus outbox Consumables."))?;
                total += count;
                if count < 100 {
                    break;
                }
            }
            Err(err) => {
                let _ = mark_failed(pool, &ids, outbox_backoff_seconds(max_attempts), &err).await;
                return Err(AppError::unavailable(
                    "Gagal menyinkronkan outbox Consumables ke Meilisearch.",
                    "SEARCH_UNAVAILABLE",
                ));
            }
        }
    }
    Ok(total)
}

pub async fn flush_drawings_outbox_now(
    pool: &PgPool,
    meili: &MeiliSyncClient,
) -> Result<usize, AppError> {
    let shutdown = CancellationToken::new();
    let mut total = 0usize;
    loop {
        let batch = claim_batch(pool, 100)
            .await
            .map_err(|_| AppError::unavailable("Gagal membaca outbox Drawings.", "DB_ERROR"))?;
        if batch.is_empty() {
            break;
        }
        let ids: Vec<i64> = batch.iter().map(|b| b.id).collect();
        let count = batch.len();
        let max_attempts = batch
            .iter()
            .map(|b| b.attempts.saturating_add(1))
            .max()
            .unwrap_or(1);
        match process_drawings_batch(pool, meili, &batch, &shutdown).await {
            Ok(()) => {
                delete_processed(pool, &ids)
                    .await
                    .map_err(|_| AppError::internal("Gagal menghapus outbox Drawings."))?;
                total += count;
                if count < 100 {
                    break;
                }
            }
            Err(err) => {
                let _ = mark_failed(pool, &ids, outbox_backoff_seconds(max_attempts), &err).await;
                return Err(AppError::unavailable(
                    "Gagal menyinkronkan outbox Drawings ke Meilisearch.",
                    "SEARCH_UNAVAILABLE",
                ));
            }
        }
    }
    Ok(total)
}

/// RAII guard for a PostgreSQL session advisory lock on a pooled connection.
/// If dropped early (for example, when an HTTP request is cancelled or times out),
/// the connection is detached and closed so PostgreSQL releases the lock instead
/// of returning a still-locked session back to `PgPool`.
struct PgAdvisoryLockGuard {
    conn: Option<sqlx::pool::PoolConnection<sqlx::Postgres>>,
    lock_id: i64,
}

impl PgAdvisoryLockGuard {
    async fn acquire(
        pool: &PgPool,
        lock_id: i64,
        db_err_msg: &'static str,
        lock_err_msg: &'static str,
        conflict_msg: &'static str,
    ) -> Result<Self, AppError> {
        let mut conn = pool
            .acquire()
            .await
            .map_err(|_| AppError::unavailable(db_err_msg, "DB_ERROR"))?;
        let locked: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock($1)")
            .bind(lock_id)
            .fetch_one(&mut *conn)
            .await
            .map_err(|_| AppError::internal(lock_err_msg))?;
        if !locked {
            return Err(AppError::conflict(conflict_msg));
        }
        Ok(Self {
            conn: Some(conn),
            lock_id,
        })
    }

    fn conn_mut(&mut self) -> &mut sqlx::PgConnection {
        self.conn.as_deref_mut().expect("advisory lock connection")
    }

    async fn release(mut self) {
        if let Some(mut conn) = self.conn.take()
            && sqlx::query("SELECT pg_advisory_unlock($1)")
                .bind(self.lock_id)
                .execute(&mut *conn)
                .await
                .is_err()
        {
            drop(conn.detach());
        }
    }
}

impl Drop for PgAdvisoryLockGuard {
    fn drop(&mut self) {
        if let Some(conn) = self.conn.take() {
            drop(conn.detach());
        }
    }
}

const REINDEX_CHUNK_SIZE: i64 = 500;

async fn next_id_batch(
    conn: &mut sqlx::PgConnection,
    table: &str,
    after_id: Option<&str>,
) -> Result<Vec<String>, sqlx::Error> {
    if let Some(cursor) = after_id {
        let q = format!(
            "SELECT id FROM {table} WHERE id > $1 ORDER BY id ASC LIMIT {REINDEX_CHUNK_SIZE}"
        );
        sqlx::query_scalar(&q).bind(cursor).fetch_all(conn).await
    } else {
        let q = format!("SELECT id FROM {table} ORDER BY id ASC LIMIT {REINDEX_CHUNK_SIZE}");
        sqlx::query_scalar(&q).fetch_all(conn).await
    }
}

pub async fn reindex_consumables(
    pool: &PgPool,
    meili: &MeiliSyncClient,
    target: &str,
    config: &SearchSettingsConfig,
) -> Result<HashMap<String, usize>, AppError> {
    const LOCK_ID: i64 = 71_845_401;
    let mut guard = PgAdvisoryLockGuard::acquire(
        pool,
        LOCK_ID,
        "Database Consumables tidak tersedia.",
        "Gagal mengambil lock reindex Consumables.",
        "Reindex Consumables sedang berjalan. Tunggu hingga selesai.",
    )
    .await?;

    let shutdown = CancellationToken::new();
    let snapshot_at = Utc::now();
    let res: Result<HashMap<String, usize>, AppError> = async {
        let mut counts = HashMap::new();
        let mut pruned: Vec<&str> = Vec::new();
        if target == "all" || target == "materials" {
            let conn = guard.conn_mut();
            let tok = shutdown.clone();
            let n = meili
                .reindex_atomic_streamed(INDEX_MATERIALS, config, &shutdown, |staging| async move {
                    let mut after: Option<String> = None;
                    let mut indexed = 0usize;
                    loop {
                        let ids = next_id_batch(conn, "materials", after.as_deref())
                            .await
                            .map_err(|_| AppError::internal("Gagal membaca katalog material."))?;
                        if ids.is_empty() {
                            break;
                        }
                        after = ids.last().cloned();
                        let docs = fetch_material_docs(conn, &ids)
                            .await
                            .map_err(|_| AppError::internal("Gagal membaca katalog material."))?;
                        meili
                            .add_documents(&staging, &docs, &tok)
                            .await
                            .map_err(|_| {
                                AppError::unavailable(
                                    "Gagal mereindeks consumables_materials.",
                                    "SEARCH_UNAVAILABLE",
                                )
                            })?;
                        indexed += docs.len();
                        if (ids.len() as i64) < REINDEX_CHUNK_SIZE {
                            break;
                        }
                    }
                    Ok(indexed)
                })
                .await?;
            counts.insert(INDEX_MATERIALS.to_string(), n);
            pruned.push("material");
        }
        if target == "all" || target == "documents" {
            let conn = guard.conn_mut();
            let tok = shutdown.clone();
            let n = meili
                .reindex_atomic_streamed(
                    INDEX_STOCK_DOCUMENTS,
                    config,
                    &shutdown,
                    |staging| async move {
                        let mut after: Option<String> = None;
                        let mut indexed = 0usize;
                        loop {
                            let ids = next_id_batch(conn, "stock_documents", after.as_deref())
                                .await
                                .map_err(|_| AppError::internal("Gagal membaca dokumen stok."))?;
                            if ids.is_empty() {
                                break;
                            }
                            after = ids.last().cloned();
                            let docs = fetch_stock_document_docs(conn, &ids)
                                .await
                                .map_err(|_| AppError::internal("Gagal membaca dokumen stok."))?;
                            meili
                                .add_documents(&staging, &docs, &tok)
                                .await
                                .map_err(|_| {
                                    AppError::unavailable(
                                        "Gagal mereindeks consumables_documents.",
                                        "SEARCH_UNAVAILABLE",
                                    )
                                })?;
                            indexed += docs.len();
                            if (ids.len() as i64) < REINDEX_CHUNK_SIZE {
                                break;
                            }
                        }
                        Ok(indexed)
                    },
                )
                .await?;
            counts.insert(INDEX_STOCK_DOCUMENTS.to_string(), n);
            pruned.push("document");
        }
        if !pruned.is_empty() {
            let _ = sqlx::query(
                "DELETE FROM search_outbox WHERE entity_type = ANY($1) AND created_at <= $2",
            )
            .bind(&pruned)
            .bind(snapshot_at)
            .execute(guard.conn_mut())
            .await;
        }
        Ok(counts)
    }
    .await;

    guard.release().await;
    res
}

pub async fn reindex_drawings(
    pool: &PgPool,
    meili: &MeiliSyncClient,
    target: &str,
    config: &SearchSettingsConfig,
) -> Result<HashMap<String, usize>, AppError> {
    const LOCK_ID: i64 = 71_845_402;
    let mut guard = PgAdvisoryLockGuard::acquire(
        pool,
        LOCK_ID,
        "Database Drawings tidak tersedia.",
        "Gagal mengambil lock reindex Drawings.",
        "Reindex Drawings sedang berjalan. Tunggu hingga selesai.",
    )
    .await?;

    let shutdown = CancellationToken::new();
    let snapshot_at = Utc::now();
    let res: Result<HashMap<String, usize>, AppError> = async {
        let mut counts = HashMap::new();
        let mut pruned: Vec<&str> = Vec::new();
        if target == "all" || target == "drawings" {
            let conn = guard.conn_mut();
            let tok = shutdown.clone();
            let n = meili
                .reindex_atomic_streamed(INDEX_DRAWINGS, config, &shutdown, |staging| async move {
                    let mut after: Option<String> = None;
                    let mut indexed = 0usize;
                    loop {
                        let ids = next_id_batch(conn, "drawings", after.as_deref())
                            .await
                            .map_err(|_| AppError::internal("Gagal membaca data drawing."))?;
                        if ids.is_empty() {
                            break;
                        }
                        after = ids.last().cloned();
                        let docs = fetch_drawing_docs(conn, &ids)
                            .await
                            .map_err(|_| AppError::internal("Gagal membaca data drawing."))?;
                        meili
                            .add_documents(&staging, &docs, &tok)
                            .await
                            .map_err(|_| {
                                AppError::unavailable(
                                    "Gagal mereindeks drawings.",
                                    "SEARCH_UNAVAILABLE",
                                )
                            })?;
                        indexed += docs.len();
                        if (ids.len() as i64) < REINDEX_CHUNK_SIZE {
                            break;
                        }
                    }
                    Ok(indexed)
                })
                .await?;
            counts.insert(INDEX_DRAWINGS.to_string(), n);
            pruned.push("drawing");
        }
        if target == "all" || target == "requests" {
            let conn = guard.conn_mut();
            let tok = shutdown.clone();
            let n = meili
                .reindex_atomic_streamed(
                    INDEX_DRAWING_REQUESTS,
                    config,
                    &shutdown,
                    |staging| async move {
                        let mut after: Option<String> = None;
                        let mut indexed = 0usize;
                        loop {
                            let ids = next_id_batch(conn, "drawing_requests", after.as_deref())
                                .await
                                .map_err(|_| {
                                    AppError::internal("Gagal membaca data request drawing.")
                                })?;
                            if ids.is_empty() {
                                break;
                            }
                            after = ids.last().cloned();
                            let docs =
                                fetch_drawing_request_docs(conn, &ids).await.map_err(|_| {
                                    AppError::internal("Gagal membaca data request drawing.")
                                })?;
                            meili
                                .add_documents(&staging, &docs, &tok)
                                .await
                                .map_err(|_| {
                                    AppError::unavailable(
                                        "Gagal mereindeks drawings_requests.",
                                        "SEARCH_UNAVAILABLE",
                                    )
                                })?;
                            indexed += docs.len();
                            if (ids.len() as i64) < REINDEX_CHUNK_SIZE {
                                break;
                            }
                        }
                        Ok(indexed)
                    },
                )
                .await?;
            counts.insert(INDEX_DRAWING_REQUESTS.to_string(), n);
            pruned.push("request");
        }
        if !pruned.is_empty() {
            let _ = sqlx::query(
                "DELETE FROM search_outbox WHERE entity_type = ANY($1) AND created_at <= $2",
            )
            .bind(&pruned)
            .bind(snapshot_at)
            .execute(guard.conn_mut())
            .await;
        }
        Ok(counts)
    }
    .await;

    guard.release().await;
    res
}

pub async fn run_drawings_outbox_loop(
    pool: PgPool,
    meili: MeiliSyncClient,
    poll_interval: Duration,
    batch_size: i64,
    shutdown: CancellationToken,
) {
    let tok = shutdown.clone();
    let p = pool.clone();
    drain_domain_loop(
        "drawings",
        pool,
        poll_interval,
        batch_size,
        shutdown,
        move |batch| {
            let p = p.clone();
            let meili = meili.clone();
            let tok = tok.clone();
            async move { process_drawings_batch(&p, &meili, &batch, &tok).await }
        },
    )
    .await;
}

pub async fn run_consumables_outbox_loop(
    pool: PgPool,
    meili: MeiliSyncClient,
    poll_interval: Duration,
    batch_size: i64,
    shutdown: CancellationToken,
) {
    let tok = shutdown.clone();
    let p = pool.clone();
    drain_domain_loop(
        "consumables",
        pool,
        poll_interval,
        batch_size,
        shutdown,
        move |batch| {
            let p = p.clone();
            let meili = meili.clone();
            let tok = tok.clone();
            async move { process_consumables_batch(&p, &meili, &batch, &tok).await }
        },
    )
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    use axum::{
        Json, Router,
        extract::{Path, State},
        http::{HeaderMap, StatusCode},
        routing::{get, post},
    };
    use chrono::TimeZone;
    use tokio::net::TcpListener;

    #[test]
    fn builds_drawing_doc_with_exact_wip_released_and_voided_flags() {
        let t0 = Utc.with_ymd_and_hms(2026, 12, 1, 10, 0, 0).unwrap();
        let wip = build_drawing_search_doc(DrawingRowInput {
            id: "d-1".into(),
            number: Some("DRW-001".into()),
            title: None,
            hac: "452-BU1".into(),
            other_hacs: vec!["452-FN1".into()],
            description: "Bag Filter".into(),
            discipline_id: Some("disc-1".into()),
            discipline_name: Some("Mechanical".into()),
            owner_id: "u-1".into(),
            owner_name: "Budi".into(),
            source: "standard".into(),
            work_status: "waiting_approval_1".into(),
            current_revision_id: Some("rev-2".into()),
            released_revision_id: Some("rev-1".into()),
            current_revision_no: Some("B".into()),
            released_revision_no: Some("A".into()),
            released_at: Some(t0),
            updated_at: t0,
            voided_at: None,
        });
        assert!(wip.has_released);
        assert!(wip.has_wip);
        assert!(!wip.voided);
        assert_eq!(wip.title, "");
        assert_eq!(wip.other_hacs, vec!["452-FN1"]);

        let voided = build_drawing_search_doc(DrawingRowInput {
            id: "d-2".into(),
            number: None,
            title: Some("Void".into()),
            hac: "452".into(),
            other_hacs: vec![],
            description: "".into(),
            discipline_id: None,
            discipline_name: None,
            owner_id: "u-1".into(),
            owner_name: "Budi".into(),
            source: "legacy".into(),
            work_status: "completed".into(),
            current_revision_id: Some("rev-1".into()),
            released_revision_id: Some("rev-1".into()),
            current_revision_no: None,
            released_revision_no: None,
            released_at: None,
            updated_at: t0,
            voided_at: Some(t0),
        });
        assert!(!voided.has_released);
        assert!(!voided.has_wip);
        assert!(voided.voided);

        let stock = StockDocumentSearchDoc {
            id: "doc-1".into(),
            number: "R22-CO-2026-1".into(),
            doc_type: "consume".into(),
            location_id: R22_ROOM_ID.into(),
            hec: "".into(),
            wo: "WO-1".into(),
            reservation_no: "".into(),
            cost_center: "".into(),
            requester_name: "Ali".into(),
            actor_name: "Kasir".into(),
            note: "".into(),
            line_count: 2,
            created_at_ms: t0.timestamp_millis(),
        };
        let v = serde_json::to_value(&stock).unwrap();
        assert_eq!(v["type"], "consume");
        assert!(v.get("locationName").is_none());
        assert_eq!(v["locationId"], R22_ROOM_ID);
    }

    #[test]
    fn folds_duplicate_outbox_rows_and_computes_backoff() {
        let rows = vec![
            OutboxRow {
                id: 1,
                entity_type: "drawing".into(),
                entity_id: "d1".into(),
                op: "upsert".into(),
                attempts: 0,
            },
            OutboxRow {
                id: 2,
                entity_type: "drawing".into(),
                entity_id: "d2".into(),
                op: "delete".into(),
                attempts: 0,
            },
            OutboxRow {
                id: 3,
                entity_type: "drawing".into(),
                entity_id: "d1".into(),
                op: "delete".into(),
                attempts: 1,
            },
            OutboxRow {
                id: 4,
                entity_type: "request".into(),
                entity_id: "r1".into(),
                op: "upsert".into(),
                attempts: 0,
            },
        ];
        let (up, del) = fold_outbox_ops(&rows, "drawing");
        assert!(up.is_empty());
        assert_eq!(del, vec!["d1", "d2"]);

        let (rup, rdel) = fold_outbox_ops(&rows, "request");
        assert_eq!(rup, vec!["r1"]);
        assert!(rdel.is_empty());

        assert_eq!(outbox_backoff_seconds(1), 5);
        assert_eq!(outbox_backoff_seconds(2), 15);
        assert_eq!(outbox_backoff_seconds(3), 45);
        assert_eq!(outbox_backoff_seconds(4), 120);
        assert_eq!(outbox_backoff_seconds(5), 300);
        assert_eq!(outbox_backoff_seconds(99), 300);
    }

    #[tokio::test]
    async fn meili_client_syncs_documents_polls_tasks_and_respects_shutdown() {
        #[derive(Clone, Default)]
        struct MockState {
            added: Arc<AtomicUsize>,
            deleted: Arc<AtomicUsize>,
            polls: Arc<AtomicUsize>,
        }

        async fn add_docs(
            State(st): State<MockState>,
            headers: HeaderMap,
            Json(docs): Json<Vec<serde_json::Value>>,
        ) -> Result<Json<serde_json::Value>, StatusCode> {
            if headers.get("authorization").and_then(|v| v.to_str().ok())
                != Some("Bearer secret-meili")
            {
                return Err(StatusCode::UNAUTHORIZED);
            }
            st.added.fetch_add(docs.len(), Ordering::SeqCst);
            Ok(Json(serde_json::json!({ "taskUid": 10 })))
        }

        async fn del_docs(
            State(st): State<MockState>,
            Json(ids): Json<Vec<String>>,
        ) -> Json<serde_json::Value> {
            st.deleted.fetch_add(ids.len(), Ordering::SeqCst);
            Json(serde_json::json!({ "taskUid": 11 }))
        }

        async fn task_status(
            State(st): State<MockState>,
            Path(uid): Path<u64>,
        ) -> Json<serde_json::Value> {
            let n = st.polls.fetch_add(1, Ordering::SeqCst);
            if uid == 10 && n == 0 {
                Json(serde_json::json!({ "status": "processing" }))
            } else {
                Json(serde_json::json!({ "status": "succeeded" }))
            }
        }

        let st = MockState::default();
        let app = Router::new()
            .route("/indexes/{index}/documents", post(add_docs))
            .route("/indexes/{index}/documents/delete-batch", post(del_docs))
            .route("/tasks/{uid}", get(task_status))
            .with_state(st.clone());

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await });

        let shutdown = CancellationToken::new();
        let client = MeiliSyncClient::new(
            reqwest::Client::new(),
            format!("http://{addr}"),
            Some("secret-meili".into()),
        );
        let mat = MaterialSearchDoc {
            id: "m1".into(),
            mmid: "1001".into(),
            common_name: "Filter".into(),
            aliases: "".into(),
            description: "Bag Filter".into(),
            category: "Dust".into(),
            rack: "A1".into(),
            active: true,
            critical: false,
            in_stock: true,
            inventory_active: true,
        };
        client
            .add_documents(INDEX_MATERIALS, &[mat], &shutdown)
            .await
            .unwrap();
        client
            .delete_documents(INDEX_MATERIALS, &["m2".into(), "m3".into()], &shutdown)
            .await
            .unwrap();
        assert_eq!(st.added.load(Ordering::SeqCst), 1);
        assert_eq!(st.deleted.load(Ordering::SeqCst), 2);
        assert!(st.polls.load(Ordering::SeqCst) >= 3);

        // Lazy Postgres pool pointed at an unroutable port never connects until polled; cancellation stops cleanly.
        let lazy_opts = sqlx::postgres::PgConnectOptions::new()
            .host("127.0.0.1")
            .port(1);
        let lazy_pool = sqlx::postgres::PgPoolOptions::new()
            .acquire_timeout(Duration::from_millis(50))
            .connect_lazy_with(lazy_opts);
        let tok = CancellationToken::new();
        let worker = tokio::spawn(run_drawings_outbox_loop(
            lazy_pool,
            client,
            Duration::from_secs(30),
            100,
            tok.clone(),
        ));
        tokio::time::sleep(Duration::from_millis(30)).await;
        tok.cancel();
        tokio::time::timeout(Duration::from_secs(1), worker)
            .await
            .expect("outbox loop exits promptly on cancellation")
            .unwrap();

        server.abort();
    }
}
