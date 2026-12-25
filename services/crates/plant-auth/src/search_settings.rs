use std::collections::HashSet;

use chrono::{DateTime, Utc};
use plant_common::errors::AppError;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgPool;
use ts_rs::TS;
use uuid::Uuid;

const ROW_ID: &str = "default";

const IDX_MATERIALS: &str = "consumables_materials";
const IDX_DOCUMENTS: &str = "consumables_documents";
const IDX_DRAWINGS: &str = "drawings";
const IDX_REQUESTS: &str = "drawings_requests";

const MATERIALS_WHITELIST: &[&str] = &[
    "mmid",
    "commonName",
    "aliases",
    "description",
    "category",
    "rack",
];
const DOCUMENTS_WHITELIST: &[&str] = &[
    "number",
    "wo",
    "hec",
    "reservationNo",
    "costCenter",
    "requesterName",
    "actorName",
    "note",
];
const DRAWINGS_WHITELIST: &[&str] = &[
    "number",
    "hac",
    "otherHacs",
    "title",
    "description",
    "disciplineName",
    "ownerName",
];
const REQUESTS_WHITELIST: &[&str] = &[
    "number",
    "hac",
    "description",
    "purpose",
    "requesterName",
    "drafterName",
];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "auth/")]
pub struct SynonymEntry {
    pub terms: Vec<String>,
    #[serde(default = "default_true")]
    pub bidirectional: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "auth/")]
pub struct MinWordSizeForTypos {
    pub one_typo: i64,
    pub two_typos: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "auth/")]
pub struct IndexAttributesMap {
    pub consumables_materials: Vec<String>,
    pub consumables_documents: Vec<String>,
    pub drawings: Vec<String>,
    pub drawings_requests: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "auth/")]
pub struct TypoToleranceConfig {
    pub enabled: bool,
    pub disable_on_numbers: bool,
    pub min_word_size_for_typos: MinWordSizeForTypos,
    pub disable_on_words: Vec<String>,
    pub disable_on_attributes: IndexAttributesMap,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "auth/")]
pub struct SynonymsConfig {
    pub materials: Vec<SynonymEntry>,
    pub drawings: Vec<SynonymEntry>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export, export_to = "auth/")]
pub struct SearchSettingsConfig {
    pub typo_tolerance: TypoToleranceConfig,
    pub synonyms: SynonymsConfig,
    pub searchable_attributes: IndexAttributesMap,
    pub stop_words: Vec<String>,
    pub separator_tokens: Vec<String>,
    pub non_separator_tokens: Vec<String>,
    pub dictionary: Vec<String>,
    pub proximity_precision: String,
    pub prefix_search: String,
    pub ranking_preset: String,
    pub search_cutoff_ms: i64,
    pub query_timeout_ms: i64,
    pub max_total_hits: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "auth/")]
pub struct StoredSearchSettings {
    pub config: SearchSettingsConfig,
    pub version: i32,
    pub updated_at: Option<String>,
    pub updated_by_name: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchActor {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub portal_admin: bool,
    #[serde(default)]
    pub must_change_password: bool,
}

fn vec_str(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| (*s).to_string()).collect()
}

pub fn default_search_settings() -> SearchSettingsConfig {
    let syn = |terms: &[&str]| SynonymEntry {
        terms: vec_str(terms),
        bidirectional: true,
    };
    SearchSettingsConfig {
        typo_tolerance: TypoToleranceConfig {
            enabled: true,
            disable_on_numbers: true,
            min_word_size_for_typos: MinWordSizeForTypos {
                one_typo: 4,
                two_typos: 8,
            },
            disable_on_words: vec_str(&["r22", "hac", "sac", "cas", "bf"]),
            disable_on_attributes: IndexAttributesMap {
                consumables_materials: vec_str(&["mmid", "rack"]),
                consumables_documents: vec_str(&[
                    "number",
                    "wo",
                    "hec",
                    "reservationNo",
                    "costCenter",
                ]),
                drawings: vec_str(&["number", "hac", "otherHacs"]),
                drawings_requests: vec_str(&["number", "hac"]),
            },
        },
        synonyms: SynonymsConfig {
            materials: vec![
                syn(&["bearing", "laher", "laker"]),
                syn(&["bolt", "baut"]),
                syn(&["nut", "mur"]),
                syn(&["washer", "ring"]),
                syn(&["gasket", "packing", "paking"]),
                syn(&["seal", "sil"]),
                syn(&["hose", "selang"]),
                syn(&["valve", "katup", "kran"]),
                syn(&["belt", "fanbelt", "vbelt", "v-belt"]),
                syn(&["grease", "gemuk", "stempet"]),
                syn(&["pipe", "pipa"]),
                syn(&["cable", "kabel"]),
            ],
            drawings: vec![
                syn(&["bagfilter", "bag filter", "dust collector"]),
                syn(&["compressor", "kompresor"]),
                syn(&["dryer", "air dryer", "pengering"]),
                syn(&["vessel", "pressure vessel", "tangki"]),
                syn(&["piping", "perpipaan", "pipa"]),
                syn(&["wiring", "pengkabelan", "diagram kabel"]),
                syn(&["p&id", "pid"]),
            ],
        },
        searchable_attributes: IndexAttributesMap {
            consumables_materials: vec_str(MATERIALS_WHITELIST),
            consumables_documents: vec_str(DOCUMENTS_WHITELIST),
            drawings: vec_str(DRAWINGS_WHITELIST),
            drawings_requests: vec_str(REQUESTS_WHITELIST),
        },
        stop_words: vec_str(&[
            "dan", "di", "ke", "dari", "yang", "untuk", "pada", "the", "of", "for", "and", "in",
        ]),
        separator_tokens: vec_str(&["-", "/", ".", "_"]),
        non_separator_tokens: vec_str(&["+", "#"]),
        dictionary: vec_str(&["o-ring", "v-belt", "u-bolt", "bag-filter"]),
        proximity_precision: "byWord".to_string(),
        prefix_search: "indexingTime".to_string(),
        ranking_preset: "standard".to_string(),
        search_cutoff_ms: 250,
        query_timeout_ms: 800,
        max_total_hits: 1000,
    }
}

fn validate_token_list(
    list: &mut [String],
    max_items: usize,
    max_len: usize,
    label: &str,
) -> Result<(), AppError> {
    if list.len() > max_items {
        return Err(AppError::bad_request(format!(
            "{label} melebihi batas {max_items} item."
        )));
    }
    for item in list.iter_mut() {
        let trimmed = item.trim().to_string();
        if trimmed.is_empty() || trimmed.chars().count() > max_len {
            return Err(AppError::bad_request(format!(
                "Item {label} harus 1–{max_len} karakter."
            )));
        }
        *item = trimmed;
    }
    Ok(())
}

fn validate_attr_list(
    list: &[String],
    allowed: &[&str],
    min_len: usize,
    err_msg: String,
) -> Result<(), AppError> {
    if list.len() < min_len || list.len() > allowed.len() {
        return Err(AppError::bad_request(err_msg));
    }
    let mut seen = HashSet::new();
    for item in list {
        if !allowed.contains(&item.as_str()) || !seen.insert(item.as_str()) {
            return Err(AppError::bad_request(err_msg));
        }
    }
    Ok(())
}

fn validate_synonyms(entries: &mut [SynonymEntry], domain: &str) -> Result<(), AppError> {
    if entries.len() > 250 {
        return Err(AppError::bad_request(format!(
            "Maksimal 250 grup sinonim untuk {domain}."
        )));
    }
    for entry in entries.iter_mut() {
        if entry.terms.len() < 2 {
            return Err(AppError::bad_request(
                "Grup sinonim minimal memiliki 2 istilah.",
            ));
        }
        if entry.terms.len() > 12 {
            return Err(AppError::bad_request(
                "Maksimal 12 istilah per grup sinonim.",
            ));
        }
        for term in entry.terms.iter_mut() {
            let trimmed = term.trim().to_string();
            if trimmed.is_empty() || trimmed.chars().count() > 64 {
                return Err(AppError::bad_request(
                    "Istilah sinonim harus 1–64 karakter.",
                ));
            }
            *term = trimmed;
        }
    }
    Ok(())
}

pub fn parse_and_validate_search_settings(raw: Value) -> Result<SearchSettingsConfig, AppError> {
    let mut cfg: SearchSettingsConfig = serde_json::from_value(raw)
        .map_err(|_| AppError::bad_request("Pengaturan pencarian tidak valid."))?;

    let min_w = &cfg.typo_tolerance.min_word_size_for_typos;
    if !(3..=10).contains(&min_w.one_typo) || !(6..=20).contains(&min_w.two_typos) {
        return Err(AppError::bad_request(
            "Rentang batas typo tidak valid (oneTypo 3–10, twoTypos 6–20).",
        ));
    }
    if min_w.two_typos < min_w.one_typo {
        return Err(AppError::bad_request("Batas 2 typo wajib >= batas 1 typo."));
    }
    validate_token_list(
        &mut cfg.typo_tolerance.disable_on_words,
        100,
        40,
        "disableOnWords",
    )?;
    validate_attr_list(
        &cfg.typo_tolerance
            .disable_on_attributes
            .consumables_materials,
        MATERIALS_WHITELIST,
        0,
        format!("Daftar disableOnAttributes untuk {IDX_MATERIALS} tidak valid."),
    )?;
    validate_attr_list(
        &cfg.typo_tolerance
            .disable_on_attributes
            .consumables_documents,
        DOCUMENTS_WHITELIST,
        0,
        format!("Daftar disableOnAttributes untuk {IDX_DOCUMENTS} tidak valid."),
    )?;
    validate_attr_list(
        &cfg.typo_tolerance.disable_on_attributes.drawings,
        DRAWINGS_WHITELIST,
        0,
        format!("Daftar disableOnAttributes untuk {IDX_DRAWINGS} tidak valid."),
    )?;
    validate_attr_list(
        &cfg.typo_tolerance.disable_on_attributes.drawings_requests,
        REQUESTS_WHITELIST,
        0,
        format!("Daftar disableOnAttributes untuk {IDX_REQUESTS} tidak valid."),
    )?;

    validate_synonyms(&mut cfg.synonyms.materials, "Consumables")?;
    validate_synonyms(&mut cfg.synonyms.drawings, "Drawings")?;

    validate_attr_list(
        &cfg.searchable_attributes.consumables_materials,
        MATERIALS_WHITELIST,
        1,
        format!("Daftar field searchable untuk {IDX_MATERIALS} tidak valid."),
    )?;
    validate_attr_list(
        &cfg.searchable_attributes.consumables_documents,
        DOCUMENTS_WHITELIST,
        1,
        format!("Daftar field searchable untuk {IDX_DOCUMENTS} tidak valid."),
    )?;
    validate_attr_list(
        &cfg.searchable_attributes.drawings,
        DRAWINGS_WHITELIST,
        1,
        format!("Daftar field searchable untuk {IDX_DRAWINGS} tidak valid."),
    )?;
    validate_attr_list(
        &cfg.searchable_attributes.drawings_requests,
        REQUESTS_WHITELIST,
        1,
        format!("Daftar field searchable untuk {IDX_REQUESTS} tidak valid."),
    )?;

    validate_token_list(&mut cfg.stop_words, 100, 40, "stopWords")?;
    validate_token_list(&mut cfg.separator_tokens, 20, 8, "separatorTokens")?;
    validate_token_list(&mut cfg.non_separator_tokens, 20, 8, "nonSeparatorTokens")?;
    validate_token_list(&mut cfg.dictionary, 150, 64, "dictionary")?;

    if !matches!(cfg.proximity_precision.as_str(), "byWord" | "byAttribute") {
        return Err(AppError::bad_request("proximityPrecision tidak valid."));
    }
    if !matches!(cfg.prefix_search.as_str(), "indexingTime" | "disabled") {
        return Err(AppError::bad_request("prefixSearch tidak valid."));
    }
    if !matches!(cfg.ranking_preset.as_str(), "standard" | "exactness") {
        return Err(AppError::bad_request("rankingPreset tidak valid."));
    }
    if !(50..=2000).contains(&cfg.search_cutoff_ms) {
        return Err(AppError::bad_request("searchCutoffMs harus 50–2000."));
    }
    if !(200..=3000).contains(&cfg.query_timeout_ms) {
        return Err(AppError::bad_request("queryTimeoutMs harus 200–3000."));
    }
    if !(100..=5000).contains(&cfg.max_total_hits) {
        return Err(AppError::bad_request("maxTotalHits harus 100–5000."));
    }

    Ok(cfg)
}

fn require_search_admin(actor: &SearchActor) -> Result<(), AppError> {
    if !actor.portal_admin || actor.must_change_password {
        return Err(AppError::forbidden(
            "Akses admin sistem diperlukan.",
            "FORBIDDEN",
        ));
    }
    Ok(())
}

fn format_iso(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

pub async fn get_search_settings(pool: &PgPool) -> Result<StoredSearchSettings, AppError> {
    let row: Option<(String, i32, DateTime<Utc>, String)> = sqlx::query_as(
        "SELECT config, version, updated_at, updated_by_name FROM search_settings WHERE id = $1",
    )
    .bind(ROW_ID)
    .fetch_optional(pool)
    .await
    .map_err(|_| AppError::unavailable("Gagal membaca pengaturan pencarian.", "AUTH_DB_ERROR"))?;

    let Some((raw_config, version, updated_at, updated_by_name)) = row else {
        return Ok(StoredSearchSettings {
            config: default_search_settings(),
            version: 0,
            updated_at: None,
            updated_by_name: None,
        });
    };

    let config = serde_json::from_str::<Value>(&raw_config)
        .ok()
        .and_then(|v| parse_and_validate_search_settings(v).ok())
        .unwrap_or_else(default_search_settings);

    Ok(StoredSearchSettings {
        config,
        version,
        updated_at: Some(format_iso(updated_at)),
        updated_by_name: Some(updated_by_name),
    })
}

pub async fn save_search_settings(
    pool: &PgPool,
    actor: &SearchActor,
    expected_version: Option<i32>,
    raw_config: Value,
) -> Result<StoredSearchSettings, AppError> {
    require_search_admin(actor)?;
    if let Some(v) = expected_version
        && v < 0
    {
        return Err(AppError::bad_request("Versi pengaturan tidak valid."));
    }
    let validated = parse_and_validate_search_settings(raw_config)?;
    let serialized = serde_json::to_string(&validated)
        .map_err(|_| AppError::internal("Gagal menserialisasi pengaturan pencarian."))?;
    let now = Utc::now();

    let mut tx = pool.begin().await.map_err(|_| {
        AppError::unavailable("Database autentikasi tidak tersedia.", "AUTH_DB_ERROR")
    })?;

    let existing: Option<(i32,)> =
        sqlx::query_as("SELECT version FROM search_settings WHERE id = $1 FOR UPDATE")
            .bind(ROW_ID)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| AppError::internal("Gagal mengunci pengaturan pencarian."))?;

    let current_version = existing.map(|(v,)| v).unwrap_or(0);
    if let Some(exp) = expected_version
        && exp != current_version
    {
        return Err(AppError::conflict_code(
            "Pengaturan pencarian sudah diubah admin lain. Muat ulang lalu coba lagi.",
            "VERSION_CONFLICT",
        ));
    }

    let next_version = current_version + 1;
    if existing.is_none() {
        sqlx::query(
            "INSERT INTO search_settings (id, config, version, updated_by_id, updated_by_name, updated_at) \
             VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(ROW_ID)
        .bind(&serialized)
        .bind(next_version)
        .bind(&actor.id)
        .bind(&actor.name)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal menyimpan pengaturan pencarian."))?;
    } else {
        sqlx::query(
            "UPDATE search_settings SET config = $1, version = $2, updated_by_id = $3, \
             updated_by_name = $4, updated_at = $5 WHERE id = $6",
        )
        .bind(&serialized)
        .bind(next_version)
        .bind(&actor.id)
        .bind(&actor.name)
        .bind(now)
        .bind(ROW_ID)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal memperbarui pengaturan pencarian."))?;
    }

    let details = json!({
        "version": next_version,
        "rankingPreset": validated.ranking_preset,
        "typoEnabled": validated.typo_tolerance.enabled,
        "disableOnNumbers": validated.typo_tolerance.disable_on_numbers,
        "materialSynonymGroups": validated.synonyms.materials.len(),
        "drawingsSynonymGroups": validated.synonyms.drawings.len(),
    })
    .to_string();

    sqlx::query(
        "INSERT INTO auth_audit (id, actor_id, actor_name, action, target_id, details, created_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&actor.id)
    .bind(&actor.name)
    .bind("search.settings_updated")
    .bind(ROW_ID)
    .bind(details)
    .bind(now)
    .execute(&mut *tx)
    .await
    .map_err(|_| AppError::internal("Gagal mencatat audit pengaturan pencarian."))?;

    tx.commit()
        .await
        .map_err(|_| AppError::internal("Gagal menyelesaikan transaksi pengaturan pencarian."))?;

    Ok(StoredSearchSettings {
        config: validated,
        version: next_version,
        updated_at: Some(format_iso(now)),
        updated_by_name: Some(actor.name.clone()),
    })
}

pub async fn reset_search_settings(
    pool: &PgPool,
    actor: &SearchActor,
    expected_version: Option<i32>,
) -> Result<StoredSearchSettings, AppError> {
    require_search_admin(actor)?;
    let defaults = default_search_settings();
    let serialized = serde_json::to_string(&defaults)
        .map_err(|_| AppError::internal("Gagal menserialisasi pengaturan pencarian."))?;
    let now = Utc::now();

    let mut tx = pool.begin().await.map_err(|_| {
        AppError::unavailable("Database autentikasi tidak tersedia.", "AUTH_DB_ERROR")
    })?;

    let existing: Option<(i32,)> =
        sqlx::query_as("SELECT version FROM search_settings WHERE id = $1 FOR UPDATE")
            .bind(ROW_ID)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| AppError::internal("Gagal mengunci pengaturan pencarian."))?;

    let current_version = existing.map(|(v,)| v).unwrap_or(0);
    if let Some(exp) = expected_version
        && exp != current_version
    {
        return Err(AppError::conflict_code(
            "Pengaturan pencarian sudah diubah admin lain. Muat ulang lalu coba lagi.",
            "VERSION_CONFLICT",
        ));
    }

    let next_version = current_version + 1;
    if existing.is_none() {
        sqlx::query(
            "INSERT INTO search_settings (id, config, version, updated_by_id, updated_by_name, updated_at) \
             VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(ROW_ID)
        .bind(&serialized)
        .bind(next_version)
        .bind(&actor.id)
        .bind(&actor.name)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal menyimpan pengaturan pencarian."))?;
    } else {
        sqlx::query(
            "UPDATE search_settings SET config = $1, version = $2, updated_by_id = $3, \
             updated_by_name = $4, updated_at = $5 WHERE id = $6",
        )
        .bind(&serialized)
        .bind(next_version)
        .bind(&actor.id)
        .bind(&actor.name)
        .bind(now)
        .bind(ROW_ID)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal memperbarui pengaturan pencarian."))?;
    }

    sqlx::query(
        "INSERT INTO auth_audit (id, actor_id, actor_name, action, target_id, details, created_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&actor.id)
    .bind(&actor.name)
    .bind("search.settings_reset")
    .bind(ROW_ID)
    .bind(json!({ "version": next_version }).to_string())
    .bind(now)
    .execute(&mut *tx)
    .await
    .map_err(|_| AppError::internal("Gagal mencatat audit reset pencarian."))?;

    tx.commit()
        .await
        .map_err(|_| AppError::internal("Gagal menyelesaikan transaksi reset pencarian."))?;

    Ok(StoredSearchSettings {
        config: defaults,
        version: next_version,
        updated_at: Some(format_iso(now)),
        updated_by_name: Some(actor.name.clone()),
    })
}

pub async fn record_search_reindex_audit(
    pool: &PgPool,
    actor: &SearchActor,
    target: &str,
    counts: Value,
) -> Result<(), AppError> {
    require_search_admin(actor)?;
    let details = json!({ "target": target, "counts": counts }).to_string();
    sqlx::query(
        "INSERT INTO auth_audit (id, actor_id, actor_name, action, target_id, details, created_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&actor.id)
    .bind(&actor.name)
    .bind("search.reindexed")
    .bind(target)
    .bind(details)
    .bind(Utc::now())
    .execute(pool)
    .await
    .map_err(|_| AppError::internal("Gagal mencatat audit reindex."))?;
    Ok(())
}

/// Builds a Meilisearch settings JSON payload with locked filterable/sortable attributes.
pub fn build_meili_index_settings(index: &str, config: &SearchSettingsConfig) -> Value {
    let synonyms_entries: &[SynonymEntry] = match index {
        IDX_MATERIALS => &config.synonyms.materials,
        IDX_DRAWINGS => &config.synonyms.drawings,
        _ => &[],
    };
    let synonyms = plant_common::search::compile_synonyms_to_meili_map(
        synonyms_entries
            .iter()
            .map(|e| (e.terms.as_slice(), e.bidirectional)),
    );
    let searchable: &[String] = match index {
        IDX_MATERIALS => &config.searchable_attributes.consumables_materials,
        IDX_DOCUMENTS => &config.searchable_attributes.consumables_documents,
        IDX_DRAWINGS => &config.searchable_attributes.drawings,
        IDX_REQUESTS => &config.searchable_attributes.drawings_requests,
        _ => &[],
    };
    let disable_attrs: &[String] = match index {
        IDX_MATERIALS => {
            &config
                .typo_tolerance
                .disable_on_attributes
                .consumables_materials
        }
        IDX_DOCUMENTS => {
            &config
                .typo_tolerance
                .disable_on_attributes
                .consumables_documents
        }
        IDX_DRAWINGS => &config.typo_tolerance.disable_on_attributes.drawings,
        IDX_REQUESTS => {
            &config
                .typo_tolerance
                .disable_on_attributes
                .drawings_requests
        }
        _ => &[],
    };
    plant_common::search::build_meili_index_settings_json(
        index,
        searchable,
        &config.ranking_preset,
        &config.stop_words,
        &config.separator_tokens,
        &config.non_separator_tokens,
        &config.dictionary,
        synonyms,
        config.typo_tolerance.enabled,
        config.typo_tolerance.disable_on_numbers,
        config.typo_tolerance.min_word_size_for_typos.one_typo,
        config.typo_tolerance.min_word_size_for_typos.two_typos,
        &config.typo_tolerance.disable_on_words,
        disable_attrs,
        &config.proximity_precision,
        &config.prefix_search,
        config.search_cutoff_ms,
        config.max_total_hits,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_search_settings_roundtrips_validation() {
        let def = default_search_settings();
        let val = serde_json::to_value(&def).unwrap();
        let parsed = parse_and_validate_search_settings(val).unwrap();
        assert_eq!(parsed, def);

        let mat = build_meili_index_settings(IDX_MATERIALS, &parsed);
        assert_eq!(mat["typoTolerance"]["disableOnNumbers"], json!(true));
        assert_eq!(
            mat["filterableAttributes"],
            json!([
                "active",
                "critical",
                "category",
                "inStock",
                "inventoryActive"
            ])
        );
        assert_eq!(mat["sortableAttributes"], json!(["mmid"]));
    }

    #[test]
    fn rejects_unknown_attribute_and_bad_typo_bounds() {
        let mut val = serde_json::to_value(default_search_settings()).unwrap();
        val["typoTolerance"]["minWordSizeForTypos"]["oneTypo"] = json!(9);
        val["typoTolerance"]["minWordSizeForTypos"]["twoTypos"] = json!(7);
        assert!(parse_and_validate_search_settings(val).is_err());

        let mut val2 = serde_json::to_value(default_search_settings()).unwrap();
        val2["searchableAttributes"]["drawings"] = json!(["number", "hackedField"]);
        assert!(parse_and_validate_search_settings(val2).is_err());
    }
}
