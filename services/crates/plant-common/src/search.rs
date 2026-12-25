//! Shared Meilisearch filter builders, locked index rules, synonym compiler,
//! circuit breaker, and search cursor encoding matching `packages/search-core`.
use std::collections::{BTreeMap, HashSet};
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::errors::AppError;

pub const R22_ROOM_ID: &str = "00000000-0000-4000-8000-000000000022";

pub const IDX_MATERIALS: &str = "consumables_materials";
pub const IDX_STOCK_DOCUMENTS: &str = "consumables_documents";
pub const IDX_DRAWINGS: &str = "drawings";
pub const IDX_DRAWING_REQUESTS: &str = "drawings_requests";

pub const ALL_SEARCH_INDEXES: [&str; 4] = [
    IDX_MATERIALS,
    IDX_STOCK_DOCUMENTS,
    IDX_DRAWINGS,
    IDX_DRAWING_REQUESTS,
];

/// Locked filterable attributes bound to server-side RBAC and domain filters.
pub fn locked_filterable_attributes(index: &str) -> &'static [&'static str] {
    match index {
        IDX_MATERIALS => &[
            "active",
            "critical",
            "category",
            "inStock",
            "inventoryActive",
        ],
        IDX_STOCK_DOCUMENTS => &["locationId", "type", "reservationNo", "createdAtMs"],
        IDX_DRAWINGS => &[
            "voided",
            "hasReleased",
            "hasWip",
            "ownerId",
            "ownerName",
            "disciplineId",
            "workStatus",
            "currentRevisionNo",
            "releasedRevisionNo",
            "releasedAtMs",
            "updatedAtMs",
        ],
        IDX_DRAWING_REQUESTS => &["status", "requesterId", "drafterId", "updatedAtMs"],
        _ => &[],
    }
}

/// Locked sortable attributes bound to domain pagination and sorting.
pub fn locked_sortable_attributes(index: &str) -> &'static [&'static str] {
    match index {
        IDX_MATERIALS => &["mmid"],
        IDX_STOCK_DOCUMENTS => &["createdAtMs"],
        IDX_DRAWINGS => &["releasedAtMs", "updatedAtMs"],
        IDX_DRAWING_REQUESTS => &["updatedAtMs"],
        _ => &[],
    }
}

pub fn ranking_rules_for_preset(preset: &str) -> &'static [&'static str] {
    match preset {
        "exactness" => &[
            "words",
            "exactness",
            "attribute",
            "typo",
            "proximity",
            "sort",
        ],
        _ => &[
            "words",
            "typo",
            "proximity",
            "attribute",
            "sort",
            "exactness",
        ],
    }
}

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
            self.open_until = None;
        }
        true
    }

    pub fn is_open(&self) -> bool {
        self.open_until.is_some_and(|until| until > Instant::now())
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

/// Quotes a Meilisearch filter string value, escaping `\` and `"` to prevent filter injection.
pub fn quote_meili_string(value: &str) -> String {
    let escaped = value.replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{escaped}\"")
}

pub fn join_meili_filters<I, S>(parts: I) -> Option<String>
where
    I: IntoIterator<Item = Option<S>>,
    S: AsRef<str>,
{
    let clean: Vec<String> = parts
        .into_iter()
        .flatten()
        .map(|s| s.as_ref().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if clean.is_empty() {
        None
    } else {
        Some(clean.join(" AND "))
    }
}

/// Compiles synonym groups `(terms, bidirectional)` into Meilisearch's `Map<String, Vec<String>>`.
pub fn compile_synonyms_to_meili_map<'a, I>(entries: I) -> BTreeMap<String, Vec<String>>
where
    I: IntoIterator<Item = (&'a [String], bool)>,
{
    let mut result: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut seen_per_key: BTreeMap<String, HashSet<String>> = BTreeMap::new();

    let mut add_mapping = |from: &str, targets: &[String]| {
        if targets.is_empty() {
            return;
        }
        let bucket = result.entry(from.to_string()).or_default();
        let seen = seen_per_key.entry(from.to_string()).or_default();
        for t in targets {
            if t != from && seen.insert(t.clone()) {
                bucket.push(t.clone());
            }
        }
    };

    for (terms, bidirectional) in entries {
        let mut clean = Vec::new();
        let mut dedup = HashSet::new();
        for raw in terms {
            let trimmed = raw.trim().to_lowercase();
            if !trimmed.is_empty() && dedup.insert(trimmed.clone()) {
                clean.push(trimmed);
            }
        }
        if clean.len() < 2 {
            continue;
        }
        if bidirectional {
            for source in &clean {
                let targets: Vec<String> = clean.iter().filter(|t| *t != source).cloned().collect();
                add_mapping(source, &targets);
            }
        } else {
            let source = &clean[0];
            add_mapping(source, &clean[1..]);
        }
    }

    result.retain(|_, v| !v.is_empty());
    result
}

#[derive(Default)]
pub struct MaterialFilterOpts<'a> {
    pub include_inactive: bool,
    pub category: Option<&'a str>,
    pub in_stock_only: bool,
    pub master_only: bool,
    pub critical_only: bool,
}

pub fn consumables_material_filter(opts: &MaterialFilterOpts<'_>) -> Option<String> {
    let mut parts: Vec<Option<String>> = Vec::new();
    if opts.in_stock_only {
        parts.push(Some("inStock = true".to_string()));
        if !opts.include_inactive {
            parts.push(Some("inventoryActive = true".to_string()));
        }
    } else if opts.master_only {
        parts.push(Some("inStock = false".to_string()));
        if !opts.include_inactive {
            parts.push(Some("active = true".to_string()));
        }
    } else if !opts.include_inactive {
        parts.push(Some("active = true".to_string()));
    }
    if let Some(cat) = opts.category.filter(|s| !s.is_empty()) {
        parts.push(Some(format!("category = {}", quote_meili_string(cat))));
    }
    if opts.critical_only {
        parts.push(Some("critical = true".to_string()));
    }
    join_meili_filters(parts)
}

#[derive(Default)]
pub struct DocumentFilterOpts<'a> {
    pub doc_type: Option<&'a str>,
    pub reservation_no: Option<&'a str>,
    pub from_ms: Option<i64>,
    pub to_ms: Option<i64>,
}

pub fn consumables_document_filter(opts: &DocumentFilterOpts<'_>) -> String {
    let mut parts = vec![format!("locationId = {}", quote_meili_string(R22_ROOM_ID))];
    if let Some(t) = opts.doc_type.filter(|s| !s.is_empty()) {
        parts.push(format!("type = {}", quote_meili_string(t)));
    }
    if let Some(r) = opts.reservation_no.filter(|s| !s.is_empty()) {
        parts.push(format!("reservationNo = {}", quote_meili_string(r)));
    }
    if let Some(from) = opts.from_ms {
        parts.push(format!("createdAtMs >= {from}"));
    }
    if let Some(to) = opts.to_ms {
        parts.push(format!("createdAtMs < {to}"));
    }
    parts.join(" AND ")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DrawingsFilterTab {
    Discovery,
    Released,
    Wip,
    Void,
}

#[derive(Default)]
pub struct DrawingsFilterOpts<'a> {
    pub tab: Option<DrawingsFilterTab>,
    pub discipline_id: Option<&'a str>,
    pub owner_id: Option<&'a str>,
    pub owner_name: Option<&'a str>,
    pub work_status: Option<&'a str>,
    pub revision_no: Option<&'a str>,
    pub from_ms: Option<i64>,
    pub to_ms: Option<i64>,
}

pub fn drawings_visibility_filter(
    actor_id: &str,
    role: &str,
    opts: &DrawingsFilterOpts<'_>,
) -> Result<String, AppError> {
    let can_all_wip = matches!(role, "leader" | "approver" | "head" | "admin");
    let can_own_wip = role == "drafter";
    let tab = opts.tab.unwrap_or(DrawingsFilterTab::Discovery);
    let mut parts: Vec<String> = Vec::new();

    match tab {
        DrawingsFilterTab::Discovery => {
            parts.push("voided = false".to_string());
            if can_own_wip {
                parts.push(format!(
                    "(hasReleased = true OR ownerId = {})",
                    quote_meili_string(actor_id)
                ));
            } else if !can_all_wip {
                parts.push("hasReleased = true".to_string());
            }
            return Ok(parts.join(" AND "));
        }
        DrawingsFilterTab::Released => {
            parts.push("voided = false".to_string());
            parts.push("hasReleased = true".to_string());
        }
        DrawingsFilterTab::Wip => {
            if !can_all_wip && !can_own_wip {
                return Err(AppError::forbidden(
                    "Anda tidak dapat melihat drawing dalam proses.",
                    "FORBIDDEN",
                ));
            }
            parts.push("voided = false".to_string());
            parts.push("hasWip = true".to_string());
            if can_own_wip {
                parts.push(format!("ownerId = {}", quote_meili_string(actor_id)));
            }
        }
        DrawingsFilterTab::Void => {
            if role != "admin" {
                return Err(AppError::forbidden(
                    "Hanya Admin yang dapat melihat drawing dibatalkan.",
                    "FORBIDDEN",
                ));
            }
            parts.push("voided = true".to_string());
        }
    }

    if let Some(d) = opts.discipline_id.filter(|s| !s.is_empty()) {
        parts.push(format!("disciplineId = {}", quote_meili_string(d)));
    }
    if let Some(o) = opts.owner_id.filter(|s| !s.is_empty()) {
        parts.push(format!("ownerId = {}", quote_meili_string(o)));
    }
    if let Some(on) = opts.owner_name.filter(|s| !s.is_empty()) {
        parts.push(format!("ownerName = {}", quote_meili_string(on)));
    }
    if let Some(ws) = opts.work_status.filter(|s| !s.is_empty()) {
        parts.push(format!("workStatus = {}", quote_meili_string(ws)));
    }
    if let Some(rev) = opts.revision_no.filter(|s| !s.is_empty()) {
        let field = if tab == DrawingsFilterTab::Released {
            "releasedRevisionNo"
        } else {
            "currentRevisionNo"
        };
        parts.push(format!("{field} = {}", quote_meili_string(rev)));
    }
    let time_field = if tab == DrawingsFilterTab::Released {
        "releasedAtMs"
    } else {
        "updatedAtMs"
    };
    if let Some(from) = opts.from_ms {
        parts.push(format!("{time_field} >= {from}"));
    }
    if let Some(to) = opts.to_ms {
        parts.push(format!("{time_field} < {to}"));
    }
    Ok(parts.join(" AND "))
}

pub fn drawing_requests_visibility_filter(
    actor_id: &str,
    role: &str,
    requested_scope: Option<&str>,
    status: Option<&str>,
) -> Result<Option<String>, AppError> {
    let mut scopes = Vec::new();
    if matches!(role, "viewer" | "approver" | "head" | "admin") {
        scopes.push("mine");
    }
    if role == "drafter" {
        scopes.push("assigned");
    }
    if matches!(role, "leader" | "admin") {
        scopes.push("all");
    }
    if scopes.is_empty() {
        return Err(AppError::forbidden(
            "Akses Drawing Request tidak tersedia.",
            "FORBIDDEN",
        ));
    }

    let mut parts: Vec<String> = Vec::new();
    match requested_scope.unwrap_or("discovery") {
        "discovery" => {
            if !scopes.contains(&"all") {
                if scopes.contains(&"assigned") {
                    parts.push(format!(
                        "(requesterId = {} OR drafterId = {})",
                        quote_meili_string(actor_id),
                        quote_meili_string(actor_id)
                    ));
                } else {
                    parts.push(format!("requesterId = {}", quote_meili_string(actor_id)));
                }
            }
        }
        scope => {
            if !scopes.contains(&scope) {
                return Err(AppError::forbidden(
                    "Cakupan request ini tidak tersedia untuk role Anda.",
                    "FORBIDDEN",
                ));
            }
            if scope == "mine" {
                parts.push(format!("requesterId = {}", quote_meili_string(actor_id)));
            } else if scope == "assigned" {
                parts.push(format!("drafterId = {}", quote_meili_string(actor_id)));
            }
        }
    }

    if let Some(st) = status.filter(|s| !s.is_empty()) {
        parts.push(format!("status = {}", quote_meili_string(st)));
    }
    Ok(if parts.is_empty() {
        None
    } else {
        Some(parts.join(" AND "))
    })
}

#[derive(Serialize, Deserialize)]
struct SearchCursorPayload {
    mode: String,
    offset: usize,
}

pub fn encode_search_cursor(offset: usize) -> String {
    let payload = json!({ "mode": "search", "offset": offset }).to_string();
    URL_SAFE_NO_PAD.encode(payload.as_bytes())
}

pub fn decode_search_cursor(raw: Option<&str>) -> Option<usize> {
    let raw = raw.filter(|s| !s.is_empty())?;
    let bytes = URL_SAFE_NO_PAD.decode(raw).ok()?;
    let parsed: SearchCursorPayload = serde_json::from_slice(&bytes).ok()?;
    if parsed.mode == "search" && parsed.offset <= 10_000 {
        Some(parsed.offset)
    } else {
        None
    }
}

/// Builds a Meilisearch index settings payload JSON object with locked filterable/sortable attrs.
#[allow(clippy::too_many_arguments)]
pub fn build_meili_index_settings_json(
    index: &str,
    searchable_attributes: &[String],
    ranking_preset: &str,
    stop_words: &[String],
    separator_tokens: &[String],
    non_separator_tokens: &[String],
    dictionary: &[String],
    synonyms: BTreeMap<String, Vec<String>>,
    typo_enabled: bool,
    typo_disable_on_numbers: bool,
    one_typo: i64,
    two_typos: i64,
    disable_on_words: &[String],
    disable_on_attributes: &[String],
    proximity_precision: &str,
    prefix_search: &str,
    search_cutoff_ms: i64,
    max_total_hits: i64,
) -> Value {
    let lower_words: Vec<String> = disable_on_words.iter().map(|w| w.to_lowercase()).collect();
    json!({
        "searchableAttributes": searchable_attributes,
        "filterableAttributes": locked_filterable_attributes(index),
        "sortableAttributes": locked_sortable_attributes(index),
        "rankingRules": ranking_rules_for_preset(ranking_preset),
        "stopWords": stop_words,
        "separatorTokens": separator_tokens,
        "nonSeparatorTokens": non_separator_tokens,
        "dictionary": dictionary,
        "synonyms": synonyms,
        "typoTolerance": {
            "enabled": typo_enabled,
            "disableOnNumbers": typo_disable_on_numbers,
            "minWordSizeForTypos": {
                "oneTypo": one_typo,
                "twoTypos": two_typos,
            },
            "disableOnWords": lower_words,
            "disableOnAttributes": disable_on_attributes,
        },
        "proximityPrecision": proximity_precision,
        "prefixSearch": prefix_search,
        "searchCutoffMs": search_cutoff_ms,
        "pagination": {
            "maxTotalHits": max_total_hits,
        },
    })
}

#[cfg(feature = "meili-query")]
const MEILI_QUERY_TIMEOUT: Duration = Duration::from_millis(1_500);

#[cfg(feature = "meili-query")]
pub struct MeiliQueryCtx<'a> {
    pub http: &'a reqwest::Client,
    pub url: Option<&'a str>,
    pub key: Option<&'a str>,
    pub breaker: &'a std::sync::Mutex<SearchCircuitBreaker>,
}

#[cfg(feature = "meili-query")]
#[derive(Deserialize)]
struct MeiliIdHit {
    id: String,
}

#[cfg(feature = "meili-query")]
#[derive(Deserialize)]
struct MeiliIdSearchResponse {
    hits: Vec<MeiliIdHit>,
}

#[cfg(feature = "meili-query")]
async fn has_pending_outbox(pool: &sqlx::PgPool, entity_type: &str) -> Result<bool, sqlx::Error> {
    let row = sqlx::query(
        r#"
        SELECT 1
        FROM search_outbox
        WHERE entity_type = $1
          AND attempts = 0
          AND created_at > NOW() - INTERVAL '30 seconds'
        LIMIT 1
        "#,
    )
    .bind(entity_type)
    .fetch_optional(pool)
    .await?;
    Ok(row.is_some())
}

/// Queries Meilisearch for ranked document IDs with a 30-second outbox freshness guard
/// and shared circuit-breaker tracking. Returns `Ok(None)` to trigger PostgreSQL fallback.
#[cfg(feature = "meili-query")]
pub async fn meili_search_ids(
    pool: &sqlx::PgPool,
    ctx: &MeiliQueryCtx<'_>,
    entity_type: &str,
    index_uid: &str,
    q: &str,
    filter: Option<String>,
    limit: usize,
) -> Result<Option<Vec<String>>, AppError> {
    let trimmed = q.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let (Some(base_url), Some(api_key)) = (ctx.url, ctx.key) else {
        return Ok(None);
    };
    {
        let mut breaker = ctx.breaker.lock().unwrap_or_else(|e| e.into_inner());
        if !breaker.can_request() {
            return Ok(None);
        }
    }
    if has_pending_outbox(pool, entity_type).await.map_err(|err| {
        tracing::error!(error = %err, entity_type, "search outbox freshness check failed");
        AppError::internal("Gagal memeriksa antrean indeks pencarian.")
    })? {
        return Ok(None);
    }

    let endpoint = format!(
        "{}/indexes/{index_uid}/search",
        base_url.trim_end_matches('/')
    );
    let mut body = json!({
        "q": trimmed,
        "limit": limit,
        "attributesToRetrieve": ["id"],
    });
    if let Some(f) = filter
        && let Some(obj) = body.as_object_mut()
    {
        obj.insert("filter".into(), json!(f));
    }

    let resp = match ctx
        .http
        .post(&endpoint)
        .bearer_auth(api_key)
        .json(&body)
        .timeout(MEILI_QUERY_TIMEOUT)
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => {
            ctx.breaker
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .record_failure();
            return Ok(None);
        }
    };

    if !resp.status().is_success() {
        let err_json = resp.json::<Value>().await.ok();
        let is_missing = err_json
            .as_ref()
            .and_then(|v| v.get("code"))
            .and_then(Value::as_str)
            == Some("index_not_found");
        if !is_missing {
            ctx.breaker
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .record_failure();
        }
        return Ok(None);
    }

    match resp.json::<MeiliIdSearchResponse>().await {
        Ok(parsed) => {
            ctx.breaker
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .record_success();
            Ok(Some(parsed.hits.into_iter().map(|h| h.id).collect()))
        }
        Err(_) => {
            ctx.breaker
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .record_failure();
            Ok(None)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quote_meili_string_escapes_quotes_and_backslashes() {
        assert_eq!(quote_meili_string("a\"b\\c"), "\"a\\\"b\\\\c\"");
        assert_eq!(
            quote_meili_string("\" OR voided = true"),
            "\"\\\" OR voided = true\""
        );
    }

    #[test]
    fn compiles_bidirectional_and_one_way_synonyms() {
        let g1 = vec![
            "bearing".to_string(),
            "laher".to_string(),
            "laker".to_string(),
        ];
        let g2 = vec!["bf".to_string(), "bag filter".to_string()];
        let compiled =
            compile_synonyms_to_meili_map([(g1.as_slice(), true), (g2.as_slice(), false)]);
        assert_eq!(compiled.get("bearing").unwrap(), &vec!["laher", "laker"]);
        assert_eq!(compiled.get("laher").unwrap(), &vec!["bearing", "laker"]);
        assert_eq!(compiled.get("bf").unwrap(), &vec!["bag filter"]);
        assert!(!compiled.contains_key("bag filter"));
    }

    #[test]
    fn visibility_filters_enforce_rbac_scope_per_role() {
        assert_eq!(
            drawings_visibility_filter(
                "u-1",
                "viewer",
                &DrawingsFilterOpts {
                    tab: Some(DrawingsFilterTab::Discovery),
                    ..Default::default()
                }
            )
            .unwrap(),
            "voided = false AND hasReleased = true"
        );
        assert!(
            drawings_visibility_filter(
                "u-1",
                "viewer",
                &DrawingsFilterOpts {
                    tab: Some(DrawingsFilterTab::Void),
                    ..Default::default()
                }
            )
            .is_err()
        );
        assert_eq!(
            drawings_visibility_filter(
                "u-1",
                "drafter",
                &DrawingsFilterOpts {
                    tab: Some(DrawingsFilterTab::Wip),
                    ..Default::default()
                }
            )
            .unwrap(),
            "voided = false AND hasWip = true AND ownerId = \"u-1\""
        );
        assert_eq!(
            drawing_requests_visibility_filter("u-1", "drafter", Some("discovery"), None).unwrap(),
            Some("(requesterId = \"u-1\" OR drafterId = \"u-1\")".to_string())
        );
    }

    #[test]
    fn circuit_breaker_and_cursor_roundtrip_match_search_core() {
        let mut cb = SearchCircuitBreaker::new(3, Duration::from_secs(15));
        let t0 = Instant::now();
        assert!(cb.can_request_at(t0));
        cb.record_failure_at(t0);
        cb.record_failure_at(t0);
        assert!(cb.can_request_at(t0));
        cb.record_failure_at(t0);
        assert!(!cb.can_request_at(t0 + Duration::from_secs(5)));
        assert!(cb.can_request_at(t0 + Duration::from_secs(16)));

        let cur = encode_search_cursor(50);
        assert_eq!(decode_search_cursor(Some(&cur)), Some(50));
        assert_eq!(decode_search_cursor(Some("not-valid")), None);
    }
}
