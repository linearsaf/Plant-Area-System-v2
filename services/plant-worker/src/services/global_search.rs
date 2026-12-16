// Global Search aggregator querying Meilisearch multi-search with exact RBAC visibility parity.
// Parity target: apps/portal/app/api/search/{route,helpers}.ts & packages/search-core/src/{filters,config}.ts.
use std::collections::HashMap;
use std::time::{Duration, Instant};

use plant_common::errors::AppError;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::models::auth::Identity;
use crate::models::search::{GlobalSearchResponse, GlobalSearchTotals};
use crate::services::R22_ROOM_ID;
use crate::services::auth::{
    can_consume_read, can_draw_read, can_see_all_wip, can_see_own_wip, request_scopes,
};
use crate::state::AppState;

const IDX_MATERIALS: &str = "consumables_materials";
const IDX_STOCK_DOCUMENTS: &str = "consumables_documents";
const IDX_DRAWINGS: &str = "drawings";
const IDX_DRAWING_REQUESTS: &str = "drawings_requests";

#[derive(Debug)]
pub struct SearchCircuitBreaker {
    threshold: u32,
    open_window: Duration,
    failures: u32,
    open_until: Option<Instant>,
}

impl SearchCircuitBreaker {
    pub fn new(threshold: u32, open_window: Duration) -> Self {
        Self {
            threshold,
            open_window,
            failures: 0,
            open_until: None,
        }
    }

    pub fn can_request(&mut self) -> bool {
        self.can_request_at(Instant::now())
    }

    pub fn can_request_at(&mut self, now: Instant) -> bool {
        if let Some(until) = self.open_until {
            if until > now {
                return false;
            }
            // Half-open probe allowed once window expires.
            self.open_until = None;
        }
        true
    }

    pub fn record_success(&mut self) {
        self.failures = 0;
        self.open_until = None;
    }

    pub fn record_failure(&mut self) {
        self.record_failure_at(Instant::now());
    }

    pub fn record_failure_at(&mut self, now: Instant) {
        self.failures = self.failures.saturating_add(1);
        if self.failures >= self.threshold {
            self.open_until = Some(now + self.open_window);
        }
    }
}

pub fn quote_meili_string(value: &str) -> String {
    let escaped = value.replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{escaped}\"")
}

pub fn build_global_search_queries(actor: &Identity, raw_q: &str) -> Vec<Value> {
    let term = raw_q.trim();
    if term.encode_utf16().count() < 2 {
        return Vec::new();
    }
    let mut queries = Vec::new();

    if can_consume_read(actor) {
        queries.push(json!({
            "indexUid": IDX_MATERIALS,
            "q": term,
            "filter": "active = true",
            "limit": 8,
            "attributesToRetrieve": [
                "id",
                "mmid",
                "description",
                "commonName",
                "aliases",
                "category",
                "rack",
                "inStock"
            ]
        }));
        queries.push(json!({
            "indexUid": IDX_STOCK_DOCUMENTS,
            "q": term,
            "filter": format!("locationId = {}", quote_meili_string(R22_ROOM_ID)),
            "limit": 8,
            "attributesToRetrieve": [
                "id",
                "number",
                "type",
                "hec",
                "wo",
                "reservationNo",
                "costCenter",
                "requesterName",
                "actorName",
                "note",
                "lineCount"
            ]
        }));
    }

    if can_draw_read(actor) {
        let drawing_filter = if can_see_all_wip(actor) {
            "voided = false".to_string()
        } else if can_see_own_wip(actor) {
            format!(
                "voided = false AND (hasReleased = true OR ownerId = {})",
                quote_meili_string(&actor.id)
            )
        } else {
            "voided = false AND hasReleased = true".to_string()
        };
        queries.push(json!({
            "indexUid": IDX_DRAWINGS,
            "q": term,
            "filter": drawing_filter,
            "limit": 8,
            "attributesToRetrieve": [
                "id",
                "number",
                "title",
                "hac",
                "otherHacs",
                "disciplineName",
                "releasedRevisionNo",
                "currentRevisionNo",
                "hasReleased",
                "workStatus"
            ]
        }));

        let scopes = request_scopes(actor);
        if !scopes.is_empty() {
            let actor_q = quote_meili_string(&actor.id);
            let req_filter = if scopes.contains(&"all") {
                None
            } else if scopes.contains(&"assigned") {
                Some(format!(
                    "(requesterId = {actor_q} OR drafterId = {actor_q})"
                ))
            } else {
                Some(format!("requesterId = {actor_q}"))
            };
            let mut query_obj = serde_json::Map::new();
            query_obj.insert("indexUid".into(), json!(IDX_DRAWING_REQUESTS));
            query_obj.insert("q".into(), json!(term));
            if let Some(f) = req_filter {
                query_obj.insert("filter".into(), json!(f));
            }
            query_obj.insert("limit".into(), json!(5));
            query_obj.insert(
                "attributesToRetrieve".into(),
                json!([
                    "id",
                    "number",
                    "hac",
                    "description",
                    "status",
                    "requesterName"
                ]),
            );
            queries.push(Value::Object(query_obj));
        }
    }

    queries
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MeiliMultiSearchResponse {
    results: Vec<MeiliIndexResult>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MeiliIndexResult {
    index_uid: String,
    #[serde(default)]
    hits: Vec<Value>,
    estimated_total_hits: Option<usize>,
}

fn normalize_drawing_hit(hit: Value) -> Value {
    let mut obj = match hit {
        Value::Object(map) => map,
        other => return other,
    };
    let normalize_opt_str = |v: Option<&Value>| -> Value {
        match v {
            Some(Value::String(s)) if !s.is_empty() => Value::String(s.clone()),
            Some(Value::String(_)) | Some(Value::Null) | None => Value::Null,
            Some(other) => other.clone(),
        }
    };
    let number = normalize_opt_str(obj.get("number"));
    let title = normalize_opt_str(obj.get("title"));
    let other_hacs = match obj.get("otherHacs") {
        Some(Value::Array(arr)) => Value::Array(arr.clone()),
        _ => Value::Array(Vec::new()),
    };
    obj.insert("number".into(), number);
    obj.insert("title".into(), title);
    obj.insert("otherHacs".into(), other_hacs);
    Value::Object(obj)
}

pub async fn execute_global_search(
    state: &AppState,
    actor: &Identity,
    raw_q: &str,
) -> Result<GlobalSearchResponse, AppError> {
    if raw_q.encode_utf16().count() > 200 {
        return Err(AppError::bad_request("Pencarian maksimal 200 karakter."));
    }
    let term = raw_q.trim();
    if term.encode_utf16().count() < 2 {
        return Ok(GlobalSearchResponse::empty_meilisearch());
    }

    let queries = build_global_search_queries(actor, term);
    if queries.is_empty() {
        return Ok(GlobalSearchResponse::empty_meilisearch());
    }

    let Some(base_url) = state.config.meilisearch_url.as_deref() else {
        return Ok(GlobalSearchResponse::fallback());
    };

    {
        let mut breaker = state
            .search_breaker
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if !breaker.can_request() {
            return Ok(GlobalSearchResponse::fallback());
        }
    }

    let mut req = state
        .http
        .post(format!("{base_url}/multi-search"))
        .timeout(Duration::from_millis(
            state.config.meilisearch_query_timeout_ms,
        ))
        .json(&json!({ "queries": queries }));
    if let Some(key) = state.config.meilisearch_master_key.as_deref()
        && !key.is_empty()
    {
        req = req.bearer_auth(key);
    }

    let parsed: Option<MeiliMultiSearchResponse> = match req.send().await {
        Ok(resp) if resp.status().is_success() => {
            resp.json::<MeiliMultiSearchResponse>().await.ok()
        }
        _ => None,
    };

    let Some(multi) = parsed else {
        let mut breaker = state
            .search_breaker
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        breaker.record_failure();
        return Ok(GlobalSearchResponse::fallback());
    };

    {
        let mut breaker = state
            .search_breaker
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        breaker.record_success();
    }

    let mut by_index: HashMap<String, Vec<Value>> = HashMap::new();
    let mut totals_by_index: HashMap<String, usize> = HashMap::new();
    for res in multi.results {
        let total = res.estimated_total_hits.unwrap_or(res.hits.len());
        totals_by_index.insert(res.index_uid.clone(), total);
        by_index.insert(res.index_uid, res.hits);
    }

    let materials = by_index.remove(IDX_MATERIALS).unwrap_or_default();
    let documents = by_index.remove(IDX_STOCK_DOCUMENTS).unwrap_or_default();
    let drawings = by_index
        .remove(IDX_DRAWINGS)
        .unwrap_or_default()
        .into_iter()
        .map(normalize_drawing_hit)
        .collect::<Vec<_>>();
    let requests = by_index.remove(IDX_DRAWING_REQUESTS).unwrap_or_default();

    let totals = GlobalSearchTotals {
        materials: *totals_by_index
            .get(IDX_MATERIALS)
            .unwrap_or(&materials.len()),
        documents: *totals_by_index
            .get(IDX_STOCK_DOCUMENTS)
            .unwrap_or(&documents.len()),
        drawings: *totals_by_index.get(IDX_DRAWINGS).unwrap_or(&drawings.len()),
        requests: *totals_by_index
            .get(IDX_DRAWING_REQUESTS)
            .unwrap_or(&requests.len()),
    };

    Ok(GlobalSearchResponse::Meilisearch {
        engine: "meilisearch",
        materials,
        documents,
        drawings,
        requests,
        totals,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::auth::Grant;

    fn actor_with(id: &str, grants: Vec<Grant>) -> Identity {
        Identity {
            id: id.into(),
            name: "Tester".into(),
            must_change_password: false,
            grants,
        }
    }

    #[test]
    fn builds_role_scoped_multi_search_queries() {
        let drafter = actor_with(
            "u-\"1\"",
            vec![
                Grant::Consumables {
                    role: "operator".into(),
                },
                Grant::Drawings {
                    role: "drafter".into(),
                },
            ],
        );
        let q = build_global_search_queries(&drafter, "kiln");
        assert_eq!(q.len(), 4);
        assert_eq!(q[0]["indexUid"], IDX_MATERIALS);
        assert_eq!(q[0]["filter"], "active = true");
        assert_eq!(q[1]["indexUid"], IDX_STOCK_DOCUMENTS);
        assert_eq!(
            q[1]["filter"],
            "locationId = \"00000000-0000-4000-8000-000000000022\""
        );
        assert_eq!(q[2]["indexUid"], IDX_DRAWINGS);
        assert_eq!(
            q[2]["filter"],
            "voided = false AND (hasReleased = true OR ownerId = \"u-\\\"1\\\"\")"
        );
        assert_eq!(q[3]["indexUid"], IDX_DRAWING_REQUESTS);
        assert_eq!(
            q[3]["filter"],
            "(requesterId = \"u-\\\"1\\\"\" OR drafterId = \"u-\\\"1\\\"\")"
        );

        let leader = actor_with(
            "u-2",
            vec![Grant::Drawings {
                role: "leader".into(),
            }],
        );
        let ql = build_global_search_queries(&leader, "fan");
        assert_eq!(ql.len(), 2);
        assert_eq!(ql[0]["filter"], "voided = false");
        assert!(ql[1].get("filter").is_none());

        let viewer = actor_with(
            "u-3",
            vec![Grant::Drawings {
                role: "viewer".into(),
            }],
        );
        let qv = build_global_search_queries(&viewer, "fan");
        assert_eq!(qv[0]["filter"], "voided = false AND hasReleased = true");
        assert_eq!(qv[1]["filter"], "requesterId = \"u-3\"");
    }

    #[test]
    fn normalizes_drawing_hits_and_breaker_window() {
        let normalized = normalize_drawing_hit(json!({
            "id": "d-1",
            "number": "",
            "title": "",
            "otherHacs": null
        }));
        assert_eq!(normalized["number"], Value::Null);
        assert_eq!(normalized["title"], Value::Null);
        assert_eq!(normalized["otherHacs"], json!([]));

        let mut breaker = SearchCircuitBreaker::new(3, Duration::from_secs(15));
        let t0 = Instant::now();
        assert!(breaker.can_request_at(t0));
        breaker.record_failure_at(t0);
        breaker.record_failure_at(t0);
        assert!(breaker.can_request_at(t0));
        breaker.record_failure_at(t0);
        assert!(!breaker.can_request_at(t0 + Duration::from_secs(5)));
        assert!(breaker.can_request_at(t0 + Duration::from_secs(16)));
        breaker.record_success();
        assert!(breaker.can_request_at(t0 + Duration::from_secs(16)));
    }
}
