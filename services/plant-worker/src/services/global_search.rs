// Global Search aggregator querying Meilisearch multi-search with exact RBAC visibility parity.
// Parity target: apps/portal/app/api/search/{route,helpers}.ts & packages/search-core/src/{filters,config}.ts.
use std::collections::HashMap;
use std::time::Duration;

use plant_common::errors::AppError;
pub use plant_common::search::{SearchCircuitBreaker, quote_meili_string};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::models::auth::Identity;
use crate::models::search::{GlobalSearchResponse, GlobalSearchTotals};
use crate::services::R22_ROOM_ID;
use crate::services::auth::{
    can_consume_manage, can_consume_read, can_draw_read, can_see_all_wip, can_see_own_wip,
    drawings_role, request_scopes,
};
use crate::state::AppState;

const IDX_MATERIALS: &str = "consumables_materials";
const IDX_STOCK_DOCUMENTS: &str = "consumables_documents";
const IDX_DRAWINGS: &str = "drawings";
const IDX_DRAWING_REQUESTS: &str = "drawings_requests";
const DRAWING_VISIBILITY_TIMEOUT: Duration = Duration::from_millis(350);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SearchScope {
    All,
    Drawing,
    Request,
    Material,
}

pub fn parse_search_scope(raw: Option<&str>) -> Result<SearchScope, AppError> {
    let Some(value) = raw.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(SearchScope::All);
    };
    match value.to_ascii_lowercase().as_str() {
        "drawing" => Ok(SearchScope::Drawing),
        "request" => Ok(SearchScope::Request),
        "material" => Ok(SearchScope::Material),
        _ => Err(AppError::bad_request("Scope pencarian tidak valid.")),
    }
}

pub fn clamp_search_limit(raw: Option<usize>, fallback: usize) -> usize {
    raw.unwrap_or(fallback).clamp(1, 15)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum QueryKind {
    Materials,
    MasterMaterials,
    StockDocuments,
    Drawings,
    DrawingRequests,
}

#[cfg(test)]
pub fn build_global_search_queries(actor: &Identity, raw_q: &str) -> Vec<Value> {
    build_global_search_queries_with_options(actor, raw_q, SearchScope::All, None)
}

#[cfg(test)]
pub fn build_global_search_queries_with_options(
    actor: &Identity,
    raw_q: &str,
    scope: SearchScope,
    limit: Option<usize>,
) -> Vec<Value> {
    build_global_search_plan(actor, raw_q, scope, limit)
        .into_iter()
        .map(|(_, q)| q)
        .collect()
}

fn build_global_search_plan(
    actor: &Identity,
    raw_q: &str,
    scope: SearchScope,
    limit: Option<usize>,
) -> Vec<(QueryKind, Value)> {
    let term = raw_q.trim();
    if term.encode_utf16().count() < 2 {
        return Vec::new();
    }
    let scoped_limit = clamp_search_limit(limit, if scope == SearchScope::All { 8 } else { 15 });
    let mut plan = Vec::new();

    if can_consume_read(actor) && matches!(scope, SearchScope::All | SearchScope::Material) {
        if scope == SearchScope::Material {
            plan.push((
                QueryKind::Materials,
                json!({
                    "indexUid": IDX_MATERIALS,
                    "q": term,
                    "filter": "inStock = true AND inventoryActive = true",
                    "limit": scoped_limit,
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
                }),
            ));
            if can_consume_manage(actor) {
                plan.push((
                    QueryKind::MasterMaterials,
                    json!({
                        "indexUid": IDX_MATERIALS,
                        "q": term,
                        "filter": "inStock = false AND active = true",
                        "limit": scoped_limit.min(10),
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
                    }),
                ));
            }
        } else {
            plan.push((
                QueryKind::Materials,
                json!({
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
                }),
            ));
            plan.push((
                QueryKind::StockDocuments,
                json!({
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
                }),
            ));
        }
    }

    if can_draw_read(actor)
        && matches!(
            scope,
            SearchScope::All | SearchScope::Drawing | SearchScope::Request
        )
    {
        if matches!(scope, SearchScope::All | SearchScope::Drawing) {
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
            plan.push((
                QueryKind::Drawings,
                json!({
                    "indexUid": IDX_DRAWINGS,
                    "q": term,
                    "filter": drawing_filter,
                    "limit": if scope == SearchScope::Drawing { scoped_limit } else { 8 },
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
                }),
            ));
        }

        if matches!(scope, SearchScope::All | SearchScope::Request) {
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
                query_obj.insert(
                    "limit".into(),
                    json!(if scope == SearchScope::Request {
                        scoped_limit
                    } else {
                        5
                    }),
                );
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
                plan.push((QueryKind::DrawingRequests, Value::Object(query_obj)));
            }
        }
    }

    plan
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MeiliMultiSearchResponse {
    results: Vec<MeiliIndexResult>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MeiliIndexResult {
    #[allow(dead_code)]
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

fn hit_id(hit: &Value) -> Option<&str> {
    hit.get("id").and_then(Value::as_str)
}

#[allow(dead_code)]
pub async fn execute_global_search(
    state: &AppState,
    actor: &Identity,
    raw_q: &str,
) -> Result<GlobalSearchResponse, AppError> {
    execute_global_search_scoped(state, actor, raw_q, None, None).await
}

pub async fn execute_global_search_scoped(
    state: &AppState,
    actor: &Identity,
    raw_q: &str,
    raw_scope: Option<&str>,
    raw_limit: Option<usize>,
) -> Result<GlobalSearchResponse, AppError> {
    if raw_q.encode_utf16().count() > 200 {
        return Err(AppError::bad_request("Pencarian maksimal 200 karakter."));
    }
    let scope = parse_search_scope(raw_scope)?;
    let term = raw_q.trim();
    if term.encode_utf16().count() < 2 {
        return Ok(GlobalSearchResponse::empty_meilisearch());
    }

    let plan = build_global_search_plan(actor, term, scope, raw_limit);
    if plan.is_empty() {
        return Ok(GlobalSearchResponse::empty_meilisearch());
    }
    let queries: Vec<Value> = plan.iter().map(|(_, q)| q.clone()).collect();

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

    let mut by_kind: HashMap<QueryKind, Vec<Value>> = HashMap::new();
    let mut totals_by_kind: HashMap<QueryKind, usize> = HashMap::new();
    for ((kind, _), res) in plan.into_iter().zip(multi.results) {
        let total = res.estimated_total_hits.unwrap_or(res.hits.len());
        totals_by_kind.insert(kind, total);
        by_kind.insert(kind, res.hits);
    }

    let materials = by_kind.remove(&QueryKind::Materials).unwrap_or_default();
    let master_materials = by_kind
        .remove(&QueryKind::MasterMaterials)
        .unwrap_or_default();
    let documents = by_kind
        .remove(&QueryKind::StockDocuments)
        .unwrap_or_default();
    let mut drawings = by_kind.remove(&QueryKind::Drawings).unwrap_or_default();
    let mut requests = by_kind
        .remove(&QueryKind::DrawingRequests)
        .unwrap_or_default();
    let mut drawings_unavailable = false;
    if !drawings.is_empty() || !requests.is_empty() {
        let visible = match (state.db.drawings.as_ref(), drawings_role(actor)) {
            (Some(pool), Some(role)) => {
                let drawing_ids: Vec<_> = drawings.iter().filter_map(hit_id).collect();
                let request_ids: Vec<_> = requests.iter().filter_map(hit_id).collect();
                tokio::time::timeout(
                    DRAWING_VISIBILITY_TIMEOUT,
                    plant_drawings::reads::global_search_visible_ids(
                        pool,
                        &actor.id,
                        role,
                        &drawing_ids,
                        &request_ids,
                    ),
                )
                .await
                .ok()
                .and_then(Result::ok)
            }
            _ => None,
        };
        if let Some((visible_drawings, visible_requests)) = visible {
            drawings.retain(|hit| hit_id(hit).is_some_and(|id| visible_drawings.contains(id)));
            requests.retain(|hit| hit_id(hit).is_some_and(|id| visible_requests.contains(id)));
        } else if scope == SearchScope::All && can_consume_read(actor) {
            // Keep the available stock results without waiting for another Drawings query.
            drawings.clear();
            requests.clear();
            drawings_unavailable = true;
        } else {
            return Ok(GlobalSearchResponse::fallback());
        }
    }

    let totals = GlobalSearchTotals {
        materials: *totals_by_kind
            .get(&QueryKind::Materials)
            .unwrap_or(&materials.len()),
        master_materials: *totals_by_kind
            .get(&QueryKind::MasterMaterials)
            .unwrap_or(&master_materials.len()),
        documents: *totals_by_kind
            .get(&QueryKind::StockDocuments)
            .unwrap_or(&documents.len()),
        drawings: drawings.len(),
        requests: requests.len(),
    };

    Ok(GlobalSearchResponse::Meilisearch {
        engine: "meilisearch",
        materials,
        master_materials,
        documents,
        drawings: drawings.into_iter().map(normalize_drawing_hit).collect(),
        requests,
        drawings_unavailable,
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
    fn builds_single_index_scoped_queries_and_validates_scope() {
        let full = actor_with(
            "u-full",
            vec![
                Grant::Consumables {
                    role: "operator".into(),
                },
                Grant::Drawings {
                    role: "leader".into(),
                },
            ],
        );

        let mat =
            build_global_search_queries_with_options(&full, "bearing", SearchScope::Material, None);
        assert_eq!(mat.len(), 1);
        assert_eq!(mat[0]["indexUid"], IDX_MATERIALS);
        assert_eq!(
            mat[0]["filter"],
            "inStock = true AND inventoryActive = true"
        );
        assert_eq!(mat[0]["limit"], 15);

        let r22_admin = actor_with(
            "u-admin",
            vec![Grant::Consumables {
                role: "admin".into(),
            }],
        );
        let mat_admin = build_global_search_queries_with_options(
            &r22_admin,
            "bearing",
            SearchScope::Material,
            None,
        );
        assert_eq!(mat_admin.len(), 2);
        assert_eq!(mat_admin[0]["indexUid"], IDX_MATERIALS);
        assert_eq!(
            mat_admin[0]["filter"],
            "inStock = true AND inventoryActive = true"
        );
        assert_eq!(mat_admin[0]["limit"], 15);
        assert_eq!(mat_admin[1]["indexUid"], IDX_MATERIALS);
        assert_eq!(mat_admin[1]["filter"], "inStock = false AND active = true");
        assert_eq!(mat_admin[1]["limit"], 10);

        let dwg = build_global_search_queries_with_options(
            &full,
            "561-BF1",
            SearchScope::Drawing,
            Some(99),
        );
        assert_eq!(dwg.len(), 1);
        assert_eq!(dwg[0]["indexUid"], IDX_DRAWINGS);
        assert_eq!(dwg[0]["limit"], 15);

        let req =
            build_global_search_queries_with_options(&full, "DRQ", SearchScope::Request, Some(10));
        assert_eq!(req.len(), 1);
        assert_eq!(req[0]["indexUid"], IDX_DRAWING_REQUESTS);
        assert_eq!(req[0]["limit"], 10);

        let consumables_only = actor_with(
            "u-mat",
            vec![Grant::Consumables {
                role: "viewer".into(),
            }],
        );
        assert!(
            build_global_search_queries_with_options(
                &consumables_only,
                "561-BF1",
                SearchScope::Drawing,
                Some(15)
            )
            .is_empty()
        );
        assert!(
            build_global_search_queries_with_options(
                &consumables_only,
                "DRQ",
                SearchScope::Request,
                Some(15)
            )
            .is_empty()
        );

        assert_eq!(parse_search_scope(None).unwrap(), SearchScope::All);
        assert_eq!(parse_search_scope(Some("  ")).unwrap(), SearchScope::All);
        assert_eq!(
            parse_search_scope(Some("Drawing")).unwrap(),
            SearchScope::Drawing
        );
        assert_eq!(
            parse_search_scope(Some("request")).unwrap(),
            SearchScope::Request
        );
        assert_eq!(
            parse_search_scope(Some("material")).unwrap(),
            SearchScope::Material
        );
        assert!(parse_search_scope(Some("admin")).is_err());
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
        let t0 = std::time::Instant::now();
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
