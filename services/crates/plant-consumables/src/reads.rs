use std::collections::HashMap;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::{
    DateTime, Datelike, Duration as ChronoDuration, FixedOffset, NaiveDate, SecondsFormat,
    TimeZone, Utc,
};
use plant_common::errors::AppError;
pub use plant_common::search::MeiliQueryCtx;
use plant_common::search::{
    DocumentFilterOpts, IDX_MATERIALS, IDX_STOCK_DOCUMENTS, MaterialFilterOpts,
    consumables_document_filter, consumables_material_filter, decode_search_cursor,
    encode_search_cursor, meili_search_ids,
};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgPool, Postgres, QueryBuilder, Row};

use crate::models::{
    ConsumablesAuditItemDto, ConsumablesAuditPageDto, ConsumablesPortalTrendDto,
    ConsumablesTrendSeriesDto, DocumentDetailDto, InventoryCountsDto, InventoryItemDto,
    InventoryPageDto, MaterialDetailDto, MaterialDto, MaterialPageDto, MaterialSearchResponseDto,
    MaterialSearchResultDto, MovementDetailDto, MovementDto, MovementPageDto, NextLocalMmidDto,
    ReconciliationDiffDto, ReconciliationResponseDto, StockDashboardDto, StockDashboardQuarterDto,
    StockDocumentDto, StockDocumentPageDto, StringListDto,
};

pub const R22_ROOM_ID: &str = "00000000-0000-4000-8000-000000000022";
const WIB_SECS: i32 = 7 * 3_600;

fn db_err(err: sqlx::Error) -> AppError {
    tracing::error!(error = %err, "consumables query failed");
    AppError::internal("Gagal membaca data Consumable Room R22.")
}

pub(crate) fn wib_offset() -> FixedOffset {
    FixedOffset::east_opt(WIB_SECS).expect("valid UTC+7")
}

fn iso(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn dec6(d: Decimal) -> String {
    format!("{d:.6}")
}

fn dec6_opt(d: Option<Decimal>) -> Option<String> {
    d.map(dec6)
}

pub fn can_consume(role: &str, action: &str) -> bool {
    if !matches!(role, "viewer" | "operator" | "storekeeper" | "admin") {
        return false;
    }
    if role == "admin" {
        return true;
    }
    match action {
        "read" => true,
        "issue" | "return" => matches!(role, "operator" | "storekeeper"),
        "receive" | "onbehalf" => role == "storekeeper",
        _ => false,
    }
}

pub fn cost_center_label(code: &str) -> String {
    let v = code.trim();
    if v.is_empty() {
        return String::new();
    }
    const CENTERS: &[(&str, &str)] = &[
        ("10410", "TQ-RME Limestone"),
        ("10430", "TQ-RME Clay"),
        ("10440", "TQ-Clay for Sale"),
        ("20410", "TQ-RMP Limestone Clay Mix"),
        ("29400", "TQ-Quarry Transportation of Limestone"),
        ("30410", "TQ1-Raw Meal Preparation"),
        ("30420", "TQ2-Raw Meal Preparation"),
        ("40410", "TQ1-Clinker Production"),
        ("40420", "TQ2-Clinker Production"),
        ("50410", "TQ1-Cement Grinding"),
        ("50420", "TQ2-Cement Grinding"),
        ("60400", "TQ-Packhouse"),
        ("60460", "TQ-Jetty"),
        ("73005", "TQ-Waterway Distribution"),
        ("91035", "TQ-Community Relations (Tuban)"),
        ("C0400", "TQ-Production Management / Plant Mgt"),
        ("C0402", "TQ-Process Engineering / Plant Mgt"),
        ("D0400", "TQ-Plant Admin Services/GPS"),
        ("D0401", "TQ-Environment & Quality"),
        ("D0402", "TQ-Occupational Healthy Safety"),
        ("F0400", "TQ-Parts & Supplies Management"),
        ("G0420", "TQ-Mechanical/Plant Maintenance&Worksho"),
        ("G0430", "TQ-Electrical/Plant Maintenance-Worksho"),
        ("G0440", "TQ-Reliability/Plnt Maintenance-Worksho"),
        ("H0400", "TQ-Laboratory/Quality Control Lab."),
        ("J0400", "TQ-Inbound Transport From Jetty to Stora"),
        ("K0410", "TQ1-Gypsum, Additive Prep. & Handling"),
        ("K0420", "TQ2-Gypsum, Additive Prep. & Handling"),
        ("L0410", "TQ1-Traditional Fuel Prep & Handling"),
        ("L0420", "TQ2-Traditional Fuel Prep & Handling"),
        ("M0400", "TQ-Compress Air-Pum"),
        ("V0410", "TQ1-Alt Fuel CO-Processing"),
        ("V0411", "TQ1-Alt Fuel Storage & Handling"),
        ("V0420", "TQ2-Alt Fuel CO-Processing"),
        ("V0421", "TQ2-Alt Fuel Storage & Handling"),
        ("X0401", "TQ1-Corrective Preparation & Handling."),
        ("X0402", "TQ2-Corrective Preparation & Handling."),
        ("X0403", "TQ1-Alt Raw Mat CO-Processing"),
        ("X0404", "TQ2-Alt Raw Mat CO-Processing"),
        ("X0405", "TQ1-Alt Raw Mat Storage & handling"),
        ("X0406", "TQ2-Alt Raw Mat Storage & handling"),
        ("10450", "TQ-Limestone for Sale"),
        ("10451", "TQ-Dolomite for Sale"),
    ];
    match CENTERS.iter().find(|(c, _)| *c == v) {
        Some((c, desc)) => format!("{c} · {desc}"),
        None => v.to_string(),
    }
}

pub fn format_quantity_id(value: &str) -> String {
    let trimmed = value.trim();
    let (neg, unsigned) = match trimmed.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, trimmed),
    };
    let (whole_raw, frac_raw) = unsigned.split_once('.').unwrap_or((unsigned, ""));
    let whole_trimmed = whole_raw.trim_start_matches('0');
    let whole_digits = if whole_trimmed.is_empty() {
        "0"
    } else {
        whole_trimmed
    };
    let mut grouped = String::with_capacity(whole_digits.len() + whole_digits.len() / 3);
    let len = whole_digits.len();
    for (idx, ch) in whole_digits.chars().enumerate() {
        if idx > 0 && (len - idx).is_multiple_of(3) {
            grouped.push('.');
        }
        grouped.push(ch);
    }
    let frac = frac_raw.trim_end_matches('0');
    let sign = if neg && (whole_digits != "0" || !frac.is_empty()) {
        "-"
    } else {
        ""
    };
    if frac.is_empty() {
        format!("{sign}{grouped}")
    } else {
        format!("{sign}{grouped},{frac}")
    }
}

pub fn format_int_id(n: usize) -> String {
    format_quantity_id(&n.to_string())
}

pub fn normalize_hec(value: &str) -> String {
    let upper = value.trim().to_uppercase();
    upper.strip_prefix("TQ.").unwrap_or(&upper).to_string()
}

/// Strips raw SAP import prefix `Komponen/material:` (case-insensitive, flexible whitespace)
/// without altering stored database values.
pub fn clean_material_text(value: &str) -> String {
    let trimmed = value.trim();
    let lower = trimmed.to_ascii_lowercase();
    if let Some(after_komponen) = lower.strip_prefix("komponen") {
        let rest_len = after_komponen.len();
        let orig_after_komponen = &trimmed[trimmed.len() - rest_len..];
        let trimmed_slash = orig_after_komponen.trim_start();
        if let Some(after_slash) = trimmed_slash.strip_prefix('/') {
            let trimmed_mat = after_slash.trim_start();
            let lower_mat = trimmed_mat.to_ascii_lowercase();
            if let Some(after_mat) = lower_mat.strip_prefix("material") {
                let orig_after_mat = &trimmed_mat[trimmed_mat.len() - after_mat.len()..];
                let trimmed_colon = orig_after_mat.trim_start();
                if let Some(after_colon) = trimmed_colon.strip_prefix(':') {
                    return after_colon.trim().to_string();
                }
            }
        }
    }
    trimmed.to_string()
}

fn normalize_compare(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// Returns `(primary_title, technical_spec)` where `technical_spec` is empty when identical
/// to `primary_title` after cleaning and normalizing whitespace/case.
pub fn format_material_display(
    common_name: Option<&str>,
    description: &str,
) -> (String, String) {
    let common = common_name.map(clean_material_text).unwrap_or_default();
    let desc = clean_material_text(description);
    let title = if !common.is_empty() {
        common.clone()
    } else {
        desc.clone()
    };
    if common.is_empty() || desc.is_empty() || normalize_compare(&common) == normalize_compare(&desc)
    {
        (title, String::new())
    } else {
        (title, desc)
    }
}

pub fn format_next_local_mmid<'a>(existing: impl IntoIterator<Item = &'a str>) -> String {
    let mut max: u64 = 0;
    for raw in existing {
        let trimmed = raw.trim();
        let rest = trimmed.strip_prefix("R22-LOC-").or_else(|| {
            if trimmed.len() > 8 && trimmed[..8].eq_ignore_ascii_case("R22-LOC-") {
                Some(&trimmed[8..])
            } else {
                None
            }
        });
        if let Some(digits) = rest
            && !digits.is_empty()
            && digits.bytes().all(|b| b.is_ascii_digit())
            && let Ok(n) = digits.parse::<u64>()
            && n > max
        {
            max = n;
        }
    }
    format!("R22-LOC-{:04}", max + 1)
}

pub fn is_record_id(value: &str) -> bool {
    let bytes = value.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 36
        && bytes[0].is_ascii_alphanumeric()
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-')
}

fn like_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

fn like_terms(value: &str) -> Result<Vec<String>, AppError> {
    if value.chars().count() > 200 {
        return Err(AppError::bad_request("Pencarian maksimal 200 karakter."));
    }
    Ok(value
        .split_whitespace()
        .filter(|s| !s.is_empty())
        .map(|term| format!("%{}%", like_escape(term)))
        .collect())
}

fn parse_limit(limit: Option<i64>) -> Result<usize, AppError> {
    let count = limit.unwrap_or(50);
    if !(1..=50).contains(&count) {
        return Err(AppError::bad_request("Limit harus 1–50."));
    }
    Ok(count as usize)
}

#[derive(Deserialize)]
struct PageCursor {
    sort: String,
    id: String,
}

fn decode_page_cursor(raw: Option<&str>) -> Result<Option<(String, String)>, AppError> {
    let Some(v) = raw.filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let bytes = URL_SAFE_NO_PAD
        .decode(v)
        .map_err(|_| AppError::bad_request("Cursor tidak valid."))?;
    let parsed: PageCursor =
        serde_json::from_slice(&bytes).map_err(|_| AppError::bad_request("Cursor tidak valid."))?;
    if parsed.sort.len() > 200 || !is_record_id(&parsed.id) {
        return Err(AppError::bad_request("Cursor tidak valid."));
    }
    Ok(Some((parsed.sort, parsed.id)))
}

fn encode_page_cursor(sort: &str, id: &str) -> String {
    let payload = json!({ "sort": sort, "id": id }).to_string();
    URL_SAFE_NO_PAD.encode(payload.as_bytes())
}

#[derive(Debug, PartialEq, Eq)]
enum FallbackCursor {
    Keyset(Option<(String, String)>),
    SearchOffset(usize),
}

fn decode_fallback_cursor(raw: Option<&str>, q: &str) -> Result<FallbackCursor, AppError> {
    if !q.is_empty()
        && let Some(offset) = decode_search_cursor(raw)
    {
        return Ok(FallbackCursor::SearchOffset(offset));
    }
    Ok(FallbackCursor::Keyset(decode_page_cursor(raw)?))
}

fn parse_wib_date_str(raw: &str) -> Result<NaiveDate, AppError> {
    if raw.len() != 10 {
        return Err(AppError::bad_request("Tanggal tidak valid."));
    }
    NaiveDate::parse_from_str(raw, "%Y-%m-%d")
        .map_err(|_| AppError::bad_request("Tanggal tidak valid."))
}

fn wib_day_start(date: NaiveDate) -> DateTime<Utc> {
    let local = date.and_hms_opt(0, 0, 0).expect("valid midnight");
    wib_offset()
        .from_local_datetime(&local)
        .unwrap()
        .with_timezone(&Utc)
}

type DateBounds = (Option<DateTime<Utc>>, Option<DateTime<Utc>>);

fn parse_date_bounds(from: Option<&str>, to: Option<&str>) -> Result<DateBounds, AppError> {
    let from_dt = match from.filter(|s| !s.is_empty()) {
        Some(v) => Some(wib_day_start(parse_wib_date_str(v)?)),
        None => None,
    };
    let to_dt = match to.filter(|s| !s.is_empty()) {
        Some(v) => Some(wib_day_start(parse_wib_date_str(v)?) + ChronoDuration::days(1)),
        None => None,
    };
    Ok((from_dt, to_dt))
}

fn material_from_row(row: &sqlx::postgres::PgRow) -> Result<MaterialDto, sqlx::Error> {
    Ok(MaterialDto {
        id: row.try_get("id")?,
        mmid: row.try_get("mmid")?,
        description: row.try_get("description")?,
        common_name: row.try_get("common_name")?,
        unit: row.try_get("unit")?,
        sap_unit: row.try_get("sap_unit")?,
        aliases: row.try_get("aliases")?,
        decimal_allowed: row.try_get("decimal_allowed")?,
        conversion_reviewed: row.try_get("conversion_reviewed")?,
        unit_locked: row.try_get("unit_locked")?,
        in_stock: row.try_get("in_stock")?,
        category: row.try_get("category")?,
        mrp_type: row.try_get("mrp_type")?,
        critical: row.try_get("critical")?,
        pack_size: dec6_opt(row.try_get::<Option<Decimal>, _>("pack_size")?),
        active: row.try_get("active")?,
        version: row.try_get("version")?,
        source_batch: row.try_get("source_batch")?,
        source_date: row.try_get("source_date")?,
    })
}

fn inventory_from_row(row: &sqlx::postgres::PgRow) -> Result<InventoryItemDto, sqlx::Error> {
    Ok(InventoryItemDto {
        material: material_from_row(row)?,
        inventory_id: row.try_get("inventory_id")?,
        rack: row.try_get("rack")?,
        quantity: dec6(row.try_get::<Decimal, _>("quantity")?),
        initialized: row.try_get("initialized")?,
        inventory_active: row.try_get("inventory_active")?,
        inventory_version: row.try_get("inventory_version")?,
    })
}

pub(crate) fn document_from_row(
    row: &sqlx::postgres::PgRow,
) -> Result<StockDocumentDto, sqlx::Error> {
    Ok(StockDocumentDto {
        id: row.try_get("id")?,
        number: row.try_get("number")?,
        r#type: row.try_get("type")?,
        hec: row.try_get("hec")?,
        wo: row.try_get("wo")?,
        note: row.try_get("note")?,
        channel: row.try_get("channel")?,
        requester_name: row.try_get("requester_name")?,
        requester_nik: row.try_get("requester_nik")?,
        source_ref: row.try_get("source_ref")?,
        reservation_no: row.try_get("reservation_no")?,
        equipment_no: row.try_get("equipment_no")?,
        functional_location: row.try_get("functional_location")?,
        cost_center: row.try_get("cost_center")?,
        required_date: row.try_get("required_date")?,
        line_count: row.try_get("line_count")?,
        actor_id: row.try_get("actor_id")?,
        actor_name: row.try_get("actor_name")?,
        created_at: iso(row.try_get::<DateTime<Utc>, _>("created_at")?),
    })
}

pub(crate) fn movement_from_row(row: &sqlx::postgres::PgRow) -> Result<MovementDto, sqlx::Error> {
    Ok(MovementDto {
        id: row.try_get("id")?,
        material_id: row.try_get("material_id")?,
        document_id: row.try_get("document_id")?,
        line_no: row.try_get("line_no")?,
        common_name: row.try_get("common_name")?,
        sap_unit: row.try_get("sap_unit")?,
        sap_quantity: dec6_opt(row.try_get::<Option<Decimal>, _>("sap_quantity")?),
        mmid: row.try_get("mmid")?,
        description: row.try_get("description")?,
        unit: row.try_get("unit")?,
        r#type: row.try_get("type")?,
        quantity: dec6(row.try_get::<Decimal, _>("quantity")?),
        balance_after: dec6(row.try_get::<Decimal, _>("balance_after")?),
        packs: row.try_get("packs")?,
        pack_size: dec6_opt(row.try_get::<Option<Decimal>, _>("pack_size")?),
        reference: row.try_get("reference")?,
        wo: row.try_get("wo")?,
        job: row.try_get("job")?,
        reason: row.try_get("reason")?,
        actor_id: row.try_get("actor_id")?,
        actor_name: row.try_get("actor_name")?,
        created_at: iso(row.try_get::<DateTime<Utc>, _>("created_at")?),
    })
}

const MAT_SELECT_COLS: &str = r#"
    m.id, m.mmid, m.description, m.common_name, m.unit, m.sap_unit, m.aliases,
    m.decimal_allowed, m.conversion_reviewed,
    EXISTS(SELECT 1 FROM stock_movements used WHERE used.material_id = m.id LIMIT 1) AS unit_locked,
    EXISTS(SELECT 1 FROM inventory inv WHERE inv.material_id = m.id AND inv.location_id = '00000000-0000-4000-8000-000000000022' LIMIT 1) AS in_stock,
    m.category, m.mrp_type, m.critical, m.pack_size, m.active, m.version, m.source_batch, m.source_date
"#;

pub(crate) const DOC_SELECT_COLS: &str = r#"
    d.id, d.number, d.type, d.hec, d.wo, d.note, d.channel, d.requester_name, d.requester_nik,
    d.source_ref, d.reservation_no, d.equipment_no, d.functional_location, d.cost_center,
    to_char(d.required_date, 'YYYY-MM-DD') AS required_date, d.line_count,
    d.actor_id, d.actor_name, d.created_at
"#;

pub(crate) const MOVE_SELECT_COLS: &str = r#"
    v.id, v.material_id, v.document_id, v.line_no, v.common_name, v.sap_unit, v.sap_quantity,
    v.mmid, v.description, v.unit, v.type, v.quantity, v.balance_after, v.packs, v.pack_size,
    v.reference, v.wo, v.job, v.reason, v.actor_id, v.actor_name, v.created_at
"#;

pub async fn search_materials(
    pool: &PgPool,
    meili: &MeiliQueryCtx<'_>,
    q_raw: &str,
    catalog: bool,
) -> Result<MaterialSearchResponseDto, AppError> {
    let q = q_raw.trim();
    if q.is_empty() {
        return Ok(MaterialSearchResponseDto { items: Vec::new() });
    }
    if q.chars().count() > 200 {
        return Err(AppError::bad_request("Pencarian maksimal 200 karakter."));
    }
    let loc_active: Option<bool> =
        sqlx::query_scalar("SELECT active FROM locations WHERE id = $1 LIMIT 1")
            .bind(R22_ROOM_ID)
            .fetch_optional(pool)
            .await
            .map_err(db_err)?;
    if loc_active != Some(true) {
        return Err(AppError::conflict("Konfigurasi R22 belum tersedia."));
    }

    let filter = consumables_material_filter(&MaterialFilterOpts {
        include_inactive: false,
        category: None,
        in_stock_only: !catalog,
        master_only: false,
        critical_only: false,
    });
    if let Some(ids) =
        meili_search_ids(pool, meili, "material", IDX_MATERIALS, q, filter, 24).await?
    {
        if ids.is_empty() {
            return Ok(MaterialSearchResponseDto { items: Vec::new() });
        }
        let mut qb = QueryBuilder::<Postgres>::new("SELECT ");
        qb.push(MAT_SELECT_COLS);
        qb.push(
            r#", i.id AS inventory_id, COALESCE(i.rack, '') AS rack,
               COALESCE(i.quantity, 0::numeric(18,6)) AS quantity,
               COALESCE(i.initialized, false) AS initialized,
               COALESCE(i.active, false) AS inventory_active
               FROM materials m
               LEFT JOIN inventory i ON i.material_id = m.id AND i.location_id = "#,
        );
        qb.push_bind(R22_ROOM_ID);
        qb.push(" WHERE m.active AND m.id = ANY(");
        qb.push_bind(ids.clone());
        qb.push(")");
        if !catalog {
            qb.push(" AND i.active");
        }
        qb.push(" ORDER BY array_position(");
        qb.push_bind(ids);
        qb.push("::text[], m.id::text) ASC LIMIT 8");

        let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
        let items = rows
            .iter()
            .map(|r| {
                Ok(MaterialSearchResultDto {
                    material: material_from_row(r)?,
                    inventory_id: r.try_get("inventory_id")?,
                    rack: r.try_get("rack")?,
                    quantity: dec6(r.try_get::<Decimal, _>("quantity")?),
                    initialized: r.try_get("initialized")?,
                    inventory_active: r.try_get("inventory_active")?,
                })
            })
            .collect::<Result<Vec<_>, sqlx::Error>>()
            .map_err(db_err)?;
        return Ok(MaterialSearchResponseDto { items });
    }

    let terms = like_terms(q)?;
    let escaped = like_escape(q);
    let mut qb = QueryBuilder::<Postgres>::new("SELECT ");
    qb.push(MAT_SELECT_COLS);
    qb.push(
        r#", i.id AS inventory_id, COALESCE(i.rack, '') AS rack,
           COALESCE(i.quantity, 0::numeric(18,6)) AS quantity,
           COALESCE(i.initialized, false) AS initialized,
           COALESCE(i.active, false) AS inventory_active
           FROM materials m
           LEFT JOIN inventory i ON i.material_id = m.id AND i.location_id = "#,
    );
    qb.push_bind(R22_ROOM_ID);
    qb.push(" WHERE m.active");
    if !catalog {
        qb.push(" AND i.active");
    }
    for term in &terms {
        qb.push(" AND m.search_text LIKE plant_fold(");
        qb.push_bind(term.clone());
        qb.push(")");
    }
    qb.push(" ORDER BY CASE WHEN m.mmid = ");
    qb.push_bind(q);
    qb.push(" THEN 0 WHEN m.mmid LIKE ");
    qb.push_bind(format!("{escaped}%"));
    qb.push(" THEN 1 WHEN m.common_name LIKE ");
    qb.push_bind(format!("%{escaped}%"));
    qb.push(" OR m.aliases LIKE ");
    qb.push_bind(format!("%{escaped}%"));
    qb.push(" THEN 2 ELSE 3 END, m.mmid ASC, m.id ASC LIMIT 8");

    let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
    let items = rows
        .iter()
        .map(|r| {
            Ok(MaterialSearchResultDto {
                material: material_from_row(r)?,
                inventory_id: r.try_get("inventory_id")?,
                rack: r.try_get("rack")?,
                quantity: dec6(r.try_get::<Decimal, _>("quantity")?),
                initialized: r.try_get("initialized")?,
                inventory_active: r.try_get("inventory_active")?,
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_err)?;
    Ok(MaterialSearchResponseDto { items })
}

pub async fn hec_suggestions(pool: &PgPool, q: &str) -> Result<StringListDto, AppError> {
    if q.chars().count() > 200 {
        return Err(AppError::bad_request("Pencarian maksimal 200 karakter."));
    }
    let pattern = format!("{}%", like_escape(&normalize_hec(q)));
    let rows = sqlx::query(
        r#"
        SELECT d.hec
        FROM stock_documents d
        WHERE d.location_id = $1 AND d.hec <> '' AND d.hec LIKE $2 ESCAPE '\'
        GROUP BY d.hec
        ORDER BY MAX(d.created_at) DESC, d.hec ASC
        LIMIT 8
        "#,
    )
    .bind(R22_ROOM_ID)
    .bind(&pattern)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;

    let items = rows
        .into_iter()
        .map(|r| r.try_get("hec"))
        .collect::<Result<Vec<String>, _>>()
        .map_err(db_err)?;
    Ok(StringListDto { items })
}

pub struct MaterialListParams<'a> {
    pub q: Option<&'a str>,
    pub category: Option<&'a str>,
    pub active: Option<&'a str>,
    pub cursor: Option<&'a str>,
    pub limit: Option<i64>,
    pub master_only: bool,
}

pub async fn list_materials(
    pool: &PgPool,
    meili: &MeiliQueryCtx<'_>,
    params: MaterialListParams<'_>,
) -> Result<MaterialPageDto, AppError> {
    let q = params.q.unwrap_or("").trim();
    if q.chars().count() > 200 {
        return Err(AppError::bad_request("Pencarian maksimal 200 karakter."));
    }
    let limit = parse_limit(params.limit)?;
    let include_inactive = params.active == Some("all");
    let category = params.category.filter(|s| !s.is_empty());

    if !q.is_empty() {
        let filter = consumables_material_filter(&MaterialFilterOpts {
            include_inactive,
            category,
            in_stock_only: false,
            master_only: params.master_only,
            critical_only: false,
        });
        if let Some(ids) =
            meili_search_ids(pool, meili, "material", IDX_MATERIALS, q, filter, 500).await?
        {
            if ids.is_empty() {
                return Ok(MaterialPageDto {
                    items: Vec::new(),
                    next_cursor: None,
                });
            }
            let offset = decode_search_cursor(params.cursor).unwrap_or(0);
            let mut qb = QueryBuilder::<Postgres>::new("SELECT ");
            qb.push(MAT_SELECT_COLS);
            qb.push(" FROM materials m WHERE 1=1");
            if let Some(cat) = category {
                qb.push(" AND m.category = ");
                qb.push_bind(cat);
            }
            if !include_inactive {
                qb.push(" AND m.active");
            }
            if params.master_only {
                qb.push(" AND NOT EXISTS(SELECT 1 FROM inventory inv WHERE inv.material_id = m.id AND inv.location_id = ");
                qb.push_bind(R22_ROOM_ID);
                qb.push(")");
            }
            qb.push(" AND m.id = ANY(");
            qb.push_bind(ids.clone());
            qb.push(") ORDER BY array_position(");
            qb.push_bind(ids);
            qb.push("::text[], m.id::text) ASC LIMIT ");
            qb.push_bind((limit + 1) as i64);
            qb.push(" OFFSET ");
            qb.push_bind(offset as i64);

            let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
            let has_more = rows.len() > limit;
            let items = rows
                .iter()
                .take(limit)
                .map(material_from_row)
                .collect::<Result<Vec<_>, _>>()
                .map_err(db_err)?;
            return Ok(MaterialPageDto {
                items,
                next_cursor: if has_more {
                    Some(encode_search_cursor(offset + limit))
                } else {
                    None
                },
            });
        }
    }

    let cursor = decode_fallback_cursor(params.cursor, q)?;
    let terms = like_terms(q)?;
    let mut qb = QueryBuilder::<Postgres>::new("SELECT ");
    qb.push(MAT_SELECT_COLS);
    qb.push(" FROM materials m WHERE 1=1");
    if let Some(cat) = category {
        qb.push(" AND m.category = ");
        qb.push_bind(cat);
    }
    if !include_inactive {
        qb.push(" AND m.active");
    }
    if params.master_only {
        qb.push(" AND NOT EXISTS(SELECT 1 FROM inventory inv WHERE inv.material_id = m.id AND inv.location_id = ");
        qb.push_bind(R22_ROOM_ID);
        qb.push(")");
    }
    for term in &terms {
        qb.push(" AND m.search_text LIKE plant_fold(");
        qb.push_bind(term.clone());
        qb.push(")");
    }
    if let FallbackCursor::Keyset(Some((ref sort, ref id))) = cursor {
        qb.push(" AND (m.mmid > ");
        qb.push_bind(sort.clone());
        qb.push(" OR (m.mmid = ");
        qb.push_bind(sort.clone());
        qb.push(" AND m.id > ");
        qb.push_bind(id.clone());
        qb.push("))");
    }
    qb.push(" ORDER BY m.mmid ASC, m.id ASC LIMIT ");
    qb.push_bind((limit + 1) as i64);
    if let FallbackCursor::SearchOffset(offset) = cursor {
        qb.push(" OFFSET ");
        qb.push_bind(offset as i64);
    }

    let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
    let has_more = rows.len() > limit;
    let items = rows
        .iter()
        .take(limit)
        .map(material_from_row)
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    let next_cursor = if has_more {
        match cursor {
            FallbackCursor::SearchOffset(offset) => Some(encode_search_cursor(offset + limit)),
            FallbackCursor::Keyset(_) => items.last().map(|m| encode_page_cursor(&m.mmid, &m.id)),
        }
    } else {
        None
    };
    Ok(MaterialPageDto { items, next_cursor })
}

pub struct InventoryListParams<'a> {
    pub q: Option<&'a str>,
    pub material_id: Option<&'a str>,
    pub category: Option<&'a str>,
    pub active: Option<&'a str>,
    pub availability: Option<&'a str>,
    pub sort: Option<&'a str>,
    pub cursor: Option<&'a str>,
    pub limit: Option<i64>,
    pub include_counts: bool,
}

const INVENTORY_COUNTS_SELECT: &str = r#"
    SELECT COUNT(*)::bigint AS all_count,
           COUNT(*) FILTER (WHERE i.initialized AND i.quantity > 0)::bigint AS available,
           COUNT(*) FILTER (WHERE i.initialized AND i.quantity = 0)::bigint AS empty,
           COUNT(*) FILTER (WHERE NOT i.initialized)::bigint AS uncounted,
           COUNT(*) FILTER (WHERE m.critical AND i.initialized AND i.quantity = 0)::bigint AS critical
    FROM inventory i
    JOIN materials m ON m.id = i.material_id
    JOIN locations l ON l.id = i.location_id
"#;

const INVENTORY_CLEAN_NAME_ORDER_EXPR: &str = r#"
    LOWER(BTRIM(REGEXP_REPLACE(
        COALESCE(NULLIF(BTRIM(m.common_name COLLATE "C"), ''), m.description COLLATE "C"),
        '^komponen\s*/\s*material\s*:\s*',
        '',
        'i'
    )))
"#;

fn inventory_counts_from_row(
    row: &sqlx::postgres::PgRow,
) -> Result<InventoryCountsDto, sqlx::Error> {
    Ok(InventoryCountsDto {
        all: row.try_get::<i64, _>("all_count")?.max(0) as usize,
        available: row.try_get::<i64, _>("available")?.max(0) as usize,
        empty: row.try_get::<i64, _>("empty")?.max(0) as usize,
        uncounted: row.try_get::<i64, _>("uncounted")?.max(0) as usize,
        critical: row.try_get::<i64, _>("critical")?.max(0) as usize,
    })
}

async fn query_inventory_counts(
    pool: &PgPool,
    query: Option<QueryBuilder<'_, Postgres>>,
) -> Result<Option<InventoryCountsDto>, AppError> {
    let Some(mut query) = query else {
        return Ok(None);
    };
    let row = query.build().fetch_one(pool).await.map_err(db_err)?;
    inventory_counts_from_row(&row).map(Some).map_err(db_err)
}

fn push_inventory_order(qb: &mut QueryBuilder<'_, Postgres>, sort: Option<&str>) {
    match sort {
        Some("name_asc") => {
            qb.push(" ORDER BY ");
            qb.push(INVENTORY_CLEAN_NAME_ORDER_EXPR);
            qb.push(" ASC, m.mmid ASC, i.id ASC");
        }
        Some("qty_asc") => {
            qb.push(" ORDER BY i.quantity ASC, m.mmid ASC, i.id ASC");
        }
        Some("qty_desc") => {
            qb.push(" ORDER BY i.quantity DESC, m.mmid ASC, i.id ASC");
        }
        _ => {
            qb.push(" ORDER BY m.mmid ASC, i.id ASC");
        }
    }
}

pub async fn list_inventory(
    pool: &PgPool,
    meili: &MeiliQueryCtx<'_>,
    params: InventoryListParams<'_>,
) -> Result<InventoryPageDto, AppError> {
    let availability = params.availability.filter(|s| !s.is_empty());
    if let Some(av) = availability
        && !matches!(av, "available" | "empty" | "uncounted" | "critical")
    {
        return Err(AppError::bad_request("Filter ketersediaan tidak valid."));
    }
    let sort = params.sort.filter(|s| !s.is_empty());
    if let Some(s) = sort
        && !matches!(s, "mmid_asc" | "name_asc" | "qty_asc" | "qty_desc")
    {
        return Err(AppError::bad_request("Urutan tidak valid."));
    }
    let q = params.q.unwrap_or("").trim();
    if q.chars().count() > 200 {
        return Err(AppError::bad_request("Pencarian maksimal 200 karakter."));
    }
    let limit = parse_limit(params.limit)?;
    let include_inactive = params.active == Some("all");
    let category = params.category.filter(|s| !s.is_empty());
    let material_id = params.material_id.filter(|s| !s.is_empty());

    let push_base = |qb: &mut QueryBuilder<'_, Postgres>| {
        qb.push(" WHERE i.location_id = ");
        qb.push_bind(R22_ROOM_ID);
        if let Some(mid) = material_id {
            qb.push(" AND i.material_id = ");
            qb.push_bind(mid.to_string());
        }
        if let Some(cat) = category {
            qb.push(" AND m.category = ");
            qb.push_bind(cat.to_string());
        }
        if !include_inactive {
            qb.push(" AND i.active AND m.active AND l.active");
        }
    };

    let push_availability = |qb: &mut QueryBuilder<'_, Postgres>| match availability {
        Some("available") => {
            qb.push(" AND i.initialized AND i.quantity > 0");
        }
        Some("empty") => {
            qb.push(" AND i.initialized AND i.quantity = 0");
        }
        Some("uncounted") => {
            qb.push(" AND NOT i.initialized");
        }
        Some("critical") => {
            qb.push(" AND m.critical AND i.initialized AND i.quantity = 0");
        }
        _ => {}
    };

    if !q.is_empty() && material_id.is_none() {
        let filter = consumables_material_filter(&MaterialFilterOpts {
            include_inactive,
            category,
            in_stock_only: true,
            master_only: false,
            critical_only: false,
        });
        if let Some(ids) =
            meili_search_ids(pool, meili, "material", IDX_MATERIALS, q, filter, 500).await?
        {
            if ids.is_empty() {
                return Ok(InventoryPageDto {
                    items: Vec::new(),
                    next_cursor: None,
                    counts: params.include_counts.then(InventoryCountsDto::default),
                });
            }
            let offset = decode_search_cursor(params.cursor).unwrap_or(0);

            let count_query = params.include_counts.then(|| {
                let mut query = QueryBuilder::<Postgres>::new(INVENTORY_COUNTS_SELECT);
                push_base(&mut query);
                query.push(" AND m.id = ANY(");
                query.push_bind(ids.clone());
                query.push(")");
                query
            });

            let mut qb = QueryBuilder::<Postgres>::new("SELECT ");
            qb.push(MAT_SELECT_COLS);
            qb.push(
                r#", i.id AS inventory_id, i.rack, i.quantity, i.initialized,
                   i.active AS inventory_active, i.version AS inventory_version
                   FROM inventory i
                   JOIN materials m ON m.id = i.material_id
                   JOIN locations l ON l.id = i.location_id"#,
            );
            push_base(&mut qb);
            push_availability(&mut qb);
            qb.push(" AND m.id = ANY(");
            qb.push_bind(ids.clone());
            qb.push(")");
            if sort.is_some() {
                push_inventory_order(&mut qb, sort);
            } else {
                qb.push(" ORDER BY array_position(");
                qb.push_bind(ids);
                qb.push("::text[], m.id::text) ASC");
            }
            qb.push(" LIMIT ");
            qb.push_bind((limit + 1) as i64);
            qb.push(" OFFSET ");
            qb.push_bind(offset as i64);

            let (counts, rows) =
                tokio::try_join!(query_inventory_counts(pool, count_query), async {
                    qb.build().fetch_all(pool).await.map_err(db_err)
                })?;
            let has_more = rows.len() > limit;
            let items = rows
                .iter()
                .take(limit)
                .map(inventory_from_row)
                .collect::<Result<Vec<_>, _>>()
                .map_err(db_err)?;
            return Ok(InventoryPageDto {
                items,
                next_cursor: if has_more {
                    Some(encode_search_cursor(offset + limit))
                } else {
                    None
                },
                counts,
            });
        }
    }

    let custom_sort = matches!(sort, Some("name_asc" | "qty_asc" | "qty_desc"));
    let cursor = if custom_sort {
        match params.cursor.filter(|s| !s.is_empty()) {
            Some(raw) => match decode_search_cursor(Some(raw)) {
                Some(offset) => FallbackCursor::SearchOffset(offset),
                None => return Err(AppError::bad_request("Cursor tidak valid.")),
            },
            None => FallbackCursor::SearchOffset(0),
        }
    } else {
        decode_fallback_cursor(params.cursor, q)?
    };
    let terms = like_terms(q)?;

    let count_query = params.include_counts.then(|| {
        let mut query = QueryBuilder::<Postgres>::new(INVENTORY_COUNTS_SELECT);
        push_base(&mut query);
        for term in &terms {
            query.push(" AND m.search_text LIKE plant_fold(");
            query.push_bind(term.clone());
            query.push(")");
        }
        query
    });

    let mut qb = QueryBuilder::<Postgres>::new("SELECT ");
    qb.push(MAT_SELECT_COLS);
    qb.push(
        r#", i.id AS inventory_id, i.rack, i.quantity, i.initialized,
           i.active AS inventory_active, i.version AS inventory_version
           FROM inventory i
           JOIN materials m ON m.id = i.material_id
           JOIN locations l ON l.id = i.location_id"#,
    );
    push_base(&mut qb);
    push_availability(&mut qb);
    for term in &terms {
        qb.push(" AND m.search_text LIKE plant_fold(");
        qb.push_bind(term.clone());
        qb.push(")");
    }
    if let FallbackCursor::Keyset(Some((ref sort_key, ref id))) = cursor {
        qb.push(" AND (m.mmid > ");
        qb.push_bind(sort_key.clone());
        qb.push(" OR (m.mmid = ");
        qb.push_bind(sort_key.clone());
        qb.push(" AND i.id > ");
        qb.push_bind(id.clone());
        qb.push("))");
    }
    push_inventory_order(&mut qb, sort);
    qb.push(" LIMIT ");
    qb.push_bind((limit + 1) as i64);
    if let FallbackCursor::SearchOffset(offset) = cursor
        && offset > 0
    {
        qb.push(" OFFSET ");
        qb.push_bind(offset as i64);
    }

    let (counts, rows) = tokio::try_join!(query_inventory_counts(pool, count_query), async {
        qb.build().fetch_all(pool).await.map_err(db_err)
    })?;
    let has_more = rows.len() > limit;
    let items = rows
        .iter()
        .take(limit)
        .map(inventory_from_row)
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    let next_cursor = if has_more {
        match cursor {
            FallbackCursor::SearchOffset(offset) => Some(encode_search_cursor(offset + limit)),
            FallbackCursor::Keyset(_) => items
                .last()
                .map(|i| encode_page_cursor(&i.material.mmid, &i.inventory_id)),
        }
    } else {
        None
    };
    Ok(InventoryPageDto {
        items,
        next_cursor,
        counts,
    })
}

pub async fn list_categories(pool: &PgPool) -> Result<StringListDto, AppError> {
    let rows = sqlx::query(
        "SELECT DISTINCT category FROM materials WHERE category <> '' ORDER BY category ASC",
    )
    .fetch_all(pool)
    .await
    .map_err(db_err)?;
    let items = rows
        .into_iter()
        .map(|r| r.try_get("category"))
        .collect::<Result<Vec<String>, _>>()
        .map_err(db_err)?;
    Ok(StringListDto { items })
}

pub async fn next_local_mmid(pool: &PgPool) -> Result<NextLocalMmidDto, AppError> {
    let rows = sqlx::query("SELECT mmid FROM materials WHERE mmid LIKE 'R22-LOC-%'")
        .fetch_all(pool)
        .await
        .map_err(db_err)?;
    let existing: Vec<String> = rows
        .into_iter()
        .map(|r| r.try_get("mmid"))
        .collect::<Result<_, _>>()
        .map_err(db_err)?;
    let mmid = format_next_local_mmid(existing.iter().map(String::as_str));
    Ok(NextLocalMmidDto { mmid })
}

pub async fn material_detail(pool: &PgPool, id: &str) -> Result<MaterialDetailDto, AppError> {
    let mat_sql = format!("SELECT {MAT_SELECT_COLS} FROM materials m WHERE m.id = $1 LIMIT 1");
    let mat_row = sqlx::query(&mat_sql)
        .bind(id)
        .fetch_optional(pool)
        .await
        .map_err(db_err)?
        .ok_or_else(|| AppError::not_found("Material tidak ditemukan."))?;
    let material = material_from_row(&mat_row).map_err(db_err)?;

    let inv_sql = format!(
        r#"SELECT {MAT_SELECT_COLS}, i.id AS inventory_id, i.rack, i.quantity, i.initialized,
                  i.active AS inventory_active, i.version AS inventory_version
           FROM inventory i
           JOIN materials m ON m.id = i.material_id
           JOIN locations l ON l.id = i.location_id
           WHERE m.id = $1 AND i.location_id = $2
           LIMIT 1"#
    );
    let stock_row = sqlx::query(&inv_sql)
        .bind(id)
        .bind(R22_ROOM_ID)
        .fetch_optional(pool)
        .await
        .map_err(db_err)?;
    let stock = stock_row
        .as_ref()
        .map(inventory_from_row)
        .transpose()
        .map_err(db_err)?;

    Ok(MaterialDetailDto { material, stock })
}

pub struct DocumentListParams<'a> {
    pub q: Option<&'a str>,
    pub doc_type: Option<&'a str>,
    pub reservation_no: Option<&'a str>,
    pub from: Option<&'a str>,
    pub to: Option<&'a str>,
    pub cursor: Option<&'a str>,
    pub limit: Option<i64>,
}

pub async fn list_documents(
    pool: &PgPool,
    meili: &MeiliQueryCtx<'_>,
    params: DocumentListParams<'_>,
) -> Result<StockDocumentPageDto, AppError> {
    let q = params.q.unwrap_or("").trim();
    if q.chars().count() > 200 {
        return Err(AppError::bad_request("Pencarian maksimal 200 karakter."));
    }
    let limit = parse_limit(params.limit)?;
    let (from_dt, to_dt) = parse_date_bounds(params.from, params.to)?;
    let doc_type = params.doc_type.filter(|s| !s.is_empty());
    if let Some(t) = doc_type
        && !matches!(t, "consume" | "return" | "picklist")
    {
        return Err(AppError::bad_request("Jenis dokumen tidak valid."));
    }
    let reservation_no = params.reservation_no.filter(|s| !s.is_empty());

    let push_common = |qb: &mut QueryBuilder<'_, Postgres>| {
        qb.push(" WHERE d.location_id = ");
        qb.push_bind(R22_ROOM_ID);
        if let Some(f) = from_dt {
            qb.push(" AND d.created_at >= ");
            qb.push_bind(f);
        }
        if let Some(t) = to_dt {
            qb.push(" AND d.created_at < ");
            qb.push_bind(t);
        }
        if let Some(dt) = doc_type {
            qb.push(" AND d.type = ");
            qb.push_bind(dt.to_string());
        }
        if let Some(res) = reservation_no {
            qb.push(" AND d.reservation_no = ");
            qb.push_bind(res.to_string());
        }
    };

    if !q.is_empty() {
        let filter = consumables_document_filter(&DocumentFilterOpts {
            doc_type,
            reservation_no,
            from_ms: from_dt.map(|d| d.timestamp_millis()),
            to_ms: to_dt.map(|d| d.timestamp_millis()),
        });
        if let Some(ids) = meili_search_ids(
            pool,
            meili,
            "document",
            IDX_STOCK_DOCUMENTS,
            q,
            Some(filter),
            500,
        )
        .await?
        {
            if ids.is_empty() {
                return Ok(StockDocumentPageDto {
                    items: Vec::new(),
                    next_cursor: None,
                });
            }
            let offset = decode_search_cursor(params.cursor).unwrap_or(0);
            let mut qb = QueryBuilder::<Postgres>::new("SELECT ");
            qb.push(DOC_SELECT_COLS);
            qb.push(" FROM stock_documents d");
            push_common(&mut qb);
            qb.push(" AND d.id = ANY(");
            qb.push_bind(ids.clone());
            qb.push(") ORDER BY array_position(");
            qb.push_bind(ids);
            qb.push("::text[], d.id::text) ASC LIMIT ");
            qb.push_bind((limit + 1) as i64);
            qb.push(" OFFSET ");
            qb.push_bind(offset as i64);

            let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
            let has_more = rows.len() > limit;
            let items = rows
                .iter()
                .take(limit)
                .map(document_from_row)
                .collect::<Result<Vec<_>, _>>()
                .map_err(db_err)?;
            return Ok(StockDocumentPageDto {
                items,
                next_cursor: if has_more {
                    Some(encode_search_cursor(offset + limit))
                } else {
                    None
                },
            });
        }
    }

    let cursor = decode_fallback_cursor(params.cursor, q)?;
    let cursor_ts = match &cursor {
        FallbackCursor::Keyset(Some((sort, id))) => {
            let dt = DateTime::parse_from_rfc3339(sort)
                .map_err(|_| AppError::bad_request("Cursor tidak valid."))?
                .with_timezone(&Utc);
            Some((dt, id.clone()))
        }
        FallbackCursor::Keyset(None) | FallbackCursor::SearchOffset(_) => None,
    };
    let terms = like_terms(q)?;
    let mut qb = QueryBuilder::<Postgres>::new("SELECT ");
    qb.push(DOC_SELECT_COLS);
    qb.push(" FROM stock_documents d");
    push_common(&mut qb);
    for term in &terms {
        qb.push(" AND (d.number LIKE ");
        qb.push_bind(term.clone());
        qb.push(" OR d.hec LIKE ");
        qb.push_bind(term.clone());
        qb.push(" OR d.wo LIKE ");
        qb.push_bind(term.clone());
        qb.push(" OR d.cost_center LIKE ");
        qb.push_bind(term.clone());
        qb.push(" OR d.reservation_no LIKE ");
        qb.push_bind(term.clone());
        qb.push(" OR d.requester_name LIKE ");
        qb.push_bind(term.clone());
        qb.push(" OR d.actor_name LIKE ");
        qb.push_bind(term.clone());
        qb.push(" OR d.note LIKE ");
        qb.push_bind(term.clone());
        qb.push(")");
    }
    if let Some((dt, id)) = cursor_ts {
        qb.push(" AND (d.created_at < ");
        qb.push_bind(dt);
        qb.push(" OR (d.created_at = ");
        qb.push_bind(dt);
        qb.push(" AND d.id < ");
        qb.push_bind(id);
        qb.push("))");
    }
    qb.push(" ORDER BY d.created_at DESC, d.id DESC LIMIT ");
    qb.push_bind((limit + 1) as i64);
    if let FallbackCursor::SearchOffset(offset) = cursor {
        qb.push(" OFFSET ");
        qb.push_bind(offset as i64);
    }

    let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
    let has_more = rows.len() > limit;
    let items = rows
        .iter()
        .take(limit)
        .map(document_from_row)
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    let next_cursor = if has_more {
        match cursor {
            FallbackCursor::SearchOffset(offset) => Some(encode_search_cursor(offset + limit)),
            FallbackCursor::Keyset(_) => items
                .last()
                .map(|d| encode_page_cursor(&d.created_at, &d.id)),
        }
    } else {
        None
    };
    Ok(StockDocumentPageDto { items, next_cursor })
}

pub async fn document_detail(pool: &PgPool, id: &str) -> Result<DocumentDetailDto, AppError> {
    let doc_sql = format!(
        "SELECT {DOC_SELECT_COLS} FROM stock_documents d WHERE d.id = $1 AND d.location_id = $2 LIMIT 1"
    );
    let doc_row = sqlx::query(&doc_sql)
        .bind(id)
        .bind(R22_ROOM_ID)
        .fetch_optional(pool)
        .await
        .map_err(db_err)?
        .ok_or_else(|| AppError::not_found("Dokumen tidak ditemukan."))?;
    let document = document_from_row(&doc_row).map_err(db_err)?;

    let lines_sql = format!(
        "SELECT {MOVE_SELECT_COLS} FROM stock_movements v WHERE v.document_id = $1 AND v.line_no IS NOT NULL ORDER BY v.line_no ASC"
    );
    let line_rows = sqlx::query(&lines_sql)
        .bind(id)
        .fetch_all(pool)
        .await
        .map_err(db_err)?;
    let lines = line_rows
        .iter()
        .map(movement_from_row)
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;

    Ok(DocumentDetailDto { document, lines })
}

pub struct MovementListParams<'a> {
    pub q: Option<&'a str>,
    pub material_id: Option<&'a str>,
    pub document_id: Option<&'a str>,
    pub move_type: Option<&'a str>,
    pub from: Option<&'a str>,
    pub to: Option<&'a str>,
    pub cursor: Option<&'a str>,
    pub limit: Option<i64>,
}

pub async fn list_movements(
    pool: &PgPool,
    params: MovementListParams<'_>,
) -> Result<MovementPageDto, AppError> {
    let limit = parse_limit(params.limit)?;
    let (from_dt, to_dt) = parse_date_bounds(params.from, params.to)?;
    let move_type = params.move_type.filter(|s| !s.is_empty());
    if let Some(mt) = move_type
        && !matches!(
            mt,
            "opening" | "receipt" | "issue" | "return" | "adjustment"
        )
    {
        return Err(AppError::bad_request("Jenis transaksi tidak valid."));
    }
    let cursor = decode_page_cursor(params.cursor)?;
    let cursor_ts = match &cursor {
        Some((sort, id)) => {
            let dt = DateTime::parse_from_rfc3339(sort)
                .map_err(|_| AppError::bad_request("Cursor tidak valid."))?
                .with_timezone(&Utc);
            Some((dt, id.clone()))
        }
        None => None,
    };
    let terms = like_terms(params.q.unwrap_or(""))?;

    let mut qb = QueryBuilder::<Postgres>::new("SELECT ");
    qb.push(MOVE_SELECT_COLS);
    qb.push(" FROM stock_movements v WHERE v.location_id = ");
    qb.push_bind(R22_ROOM_ID);
    if let Some(mid) = params.material_id.filter(|s| !s.is_empty()) {
        qb.push(" AND v.material_id = ");
        qb.push_bind(mid);
    }
    if let Some(did) = params.document_id.filter(|s| !s.is_empty()) {
        qb.push(" AND v.document_id = ");
        qb.push_bind(did);
    }
    if let Some(mt) = move_type {
        qb.push(" AND v.type = ");
        qb.push_bind(mt);
    }
    if let Some(f) = from_dt {
        qb.push(" AND v.created_at >= ");
        qb.push_bind(f);
    }
    if let Some(t) = to_dt {
        qb.push(" AND v.created_at < ");
        qb.push_bind(t);
    }
    for term in &terms {
        qb.push(" AND (v.mmid LIKE ");
        qb.push_bind(term.clone());
        qb.push(" OR v.description LIKE ");
        qb.push_bind(term.clone());
        qb.push(" OR v.reference LIKE ");
        qb.push_bind(term.clone());
        qb.push(" OR v.wo LIKE ");
        qb.push_bind(term.clone());
        qb.push(" OR v.job LIKE ");
        qb.push_bind(term.clone());
        qb.push(" OR v.reason LIKE ");
        qb.push_bind(term.clone());
        qb.push(" OR v.actor_name LIKE ");
        qb.push_bind(term.clone());
        qb.push(")");
    }
    if let Some((dt, id)) = cursor_ts {
        qb.push(" AND (v.created_at < ");
        qb.push_bind(dt);
        qb.push(" OR (v.created_at = ");
        qb.push_bind(dt);
        qb.push(" AND v.id < ");
        qb.push_bind(id);
        qb.push("))");
    }
    qb.push(" ORDER BY v.created_at DESC, v.id DESC LIMIT ");
    qb.push_bind((limit + 1) as i64);

    let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
    let has_more = rows.len() > limit;
    let items = rows
        .iter()
        .take(limit)
        .map(movement_from_row)
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    let next_cursor = if has_more {
        items
            .last()
            .map(|m| encode_page_cursor(&m.created_at, &m.id))
    } else {
        None
    };
    Ok(MovementPageDto { items, next_cursor })
}

pub async fn movement_detail(pool: &PgPool, id: &str) -> Result<MovementDetailDto, AppError> {
    let sql_str = format!(
        "SELECT {MOVE_SELECT_COLS} FROM stock_movements v WHERE v.id = $1 AND v.location_id = $2 LIMIT 1"
    );
    let row = sqlx::query(&sql_str)
        .bind(id)
        .bind(R22_ROOM_ID)
        .fetch_optional(pool)
        .await
        .map_err(db_err)?
        .ok_or_else(|| AppError::not_found("Transaksi tidak ditemukan."))?;
    Ok(MovementDetailDto {
        movement: movement_from_row(&row).map_err(db_err)?,
    })
}

pub async fn audit_list(
    pool: &PgPool,
    cursor_raw: Option<&str>,
    limit_raw: Option<i64>,
) -> Result<ConsumablesAuditPageDto, AppError> {
    let limit = parse_limit(limit_raw)?;
    let cursor = decode_page_cursor(cursor_raw)?;
    let cursor_ts = match &cursor {
        Some((sort, id)) => {
            let dt = DateTime::parse_from_rfc3339(sort)
                .map_err(|_| AppError::bad_request("Cursor tidak valid."))?
                .with_timezone(&Utc);
            Some((dt, id.clone()))
        }
        None => None,
    };

    let mut qb = QueryBuilder::<Postgres>::new(
        "SELECT id, action, actor_name, target_id, details, created_at FROM consumables_audit WHERE 1=1",
    );
    if let Some((dt, id)) = cursor_ts {
        qb.push(" AND (created_at < ");
        qb.push_bind(dt);
        qb.push(" OR (created_at = ");
        qb.push_bind(dt);
        qb.push(" AND id < ");
        qb.push_bind(id);
        qb.push("))");
    }
    qb.push(" ORDER BY created_at DESC, id DESC LIMIT ");
    qb.push_bind((limit + 1) as i64);

    let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
    let has_more = rows.len() > limit;
    let items: Vec<ConsumablesAuditItemDto> = rows
        .iter()
        .take(limit)
        .map(|r| {
            Ok(ConsumablesAuditItemDto {
                id: r.try_get("id")?,
                action: r.try_get("action")?,
                actor_name: r.try_get("actor_name")?,
                target_id: r.try_get("target_id")?,
                details: r.try_get("details")?,
                created_at: iso(r.try_get::<DateTime<Utc>, _>("created_at")?),
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_err)?;
    let next_cursor = if has_more {
        items
            .last()
            .map(|a| encode_page_cursor(&a.created_at, &a.id))
    } else {
        None
    };
    Ok(ConsumablesAuditPageDto { items, next_cursor })
}

pub async fn reconcile(pool: &PgPool) -> Result<ReconciliationResponseDto, AppError> {
    let rows = sqlx::query(
        r#"
        SELECT i.id, i.quantity, COALESCE(SUM(v.quantity), 0) AS ledger
        FROM inventory i
        LEFT JOIN stock_movements v ON v.inventory_id = i.id
        GROUP BY i.id, i.quantity
        HAVING i.quantity <> COALESCE(SUM(v.quantity), 0)
        "#,
    )
    .fetch_all(pool)
    .await
    .map_err(db_err)?;

    let items = rows
        .into_iter()
        .map(|r| {
            let qty: Decimal = r.try_get("quantity")?;
            let ledger: Decimal = r.try_get("ledger")?;
            Ok(ReconciliationDiffDto {
                id: r.try_get("id")?,
                quantity: dec6(qty),
                ledger: ledger.to_string(),
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_err)?;
    Ok(ReconciliationResponseDto { items })
}

struct StockCounts {
    operational: usize,
    available: usize,
    empty: usize,
    critical_empty: usize,
    uncounted: usize,
}

async fn stock_counts(pool: &PgPool) -> Result<StockCounts, AppError> {
    let row = sqlx::query(
        r#"
        SELECT COUNT(*)::bigint AS operational,
               COUNT(*) FILTER (WHERE i.initialized AND i.quantity > 0)::bigint AS available,
               COUNT(*) FILTER (WHERE i.initialized AND i.quantity = 0)::bigint AS empty,
               COUNT(*) FILTER (WHERE i.initialized AND i.quantity = 0 AND m.critical)::bigint AS critical_empty,
               COUNT(*) FILTER (WHERE NOT i.initialized)::bigint AS uncounted
        FROM inventory i
        JOIN materials m ON m.id = i.material_id
        JOIN locations l ON l.id = i.location_id
        WHERE i.location_id = $1 AND i.active AND m.active AND l.active
        "#,
    )
    .bind(R22_ROOM_ID)
    .fetch_one(pool)
    .await
    .map_err(db_err)?;

    Ok(StockCounts {
        operational: row.try_get::<i64, _>("operational").map_err(db_err)?.max(0) as usize,
        available: row.try_get::<i64, _>("available").map_err(db_err)?.max(0) as usize,
        empty: row.try_get::<i64, _>("empty").map_err(db_err)?.max(0) as usize,
        critical_empty: row
            .try_get::<i64, _>("critical_empty")
            .map_err(db_err)?
            .max(0) as usize,
        uncounted: row.try_get::<i64, _>("uncounted").map_err(db_err)?.max(0) as usize,
    })
}

pub async fn stock_dashboard(
    pool: &PgPool,
    meili: &MeiliQueryCtx<'_>,
    year_opt: Option<i32>,
    now: DateTime<Utc>,
) -> Result<StockDashboardDto, AppError> {
    let current_year = now.with_timezone(&wib_offset()).year();
    let year = year_opt.unwrap_or(current_year);
    if year < 2000 || year > current_year {
        return Err(AppError::bad_request("Tahun tidak valid."));
    }
    let start = wib_day_start(NaiveDate::from_ymd_opt(year, 1, 1).expect("valid jan 1"));
    let end = wib_day_start(NaiveDate::from_ymd_opt(year + 1, 1, 1).expect("valid next jan 1"));

    let (counts, summary_rows, legacy_count, recent_page) = tokio::try_join!(
        stock_counts(pool),
        async {
            sqlx::query(
                r#"
                SELECT EXTRACT(QUARTER FROM v.created_at AT TIME ZONE 'Asia/Jakarta')::int AS quarter,
                       v.type,
                       COUNT(*)::bigint AS count
                FROM stock_documents v
                WHERE v.location_id = $1 AND v.created_at >= $2 AND v.created_at < $3
                GROUP BY quarter, v.type
                UNION ALL
                SELECT EXTRACT(QUARTER FROM v.created_at AT TIME ZONE 'Asia/Jakarta')::int AS quarter,
                       v.type,
                       COUNT(*)::bigint AS count
                FROM stock_movements v
                WHERE v.location_id = $1
                  AND v.document_id IS NULL
                  AND v.type IN ('opening', 'adjustment')
                  AND v.created_at >= $2 AND v.created_at < $3
                GROUP BY quarter, v.type
                "#,
            )
            .bind(R22_ROOM_ID)
            .bind(start)
            .bind(end)
            .fetch_all(pool)
            .await
            .map_err(db_err)
        },
        async {
            sqlx::query_scalar::<_, i64>(
                r#"
                SELECT COUNT(*)::bigint
                FROM stock_movements v
                WHERE v.location_id = $1
                  AND v.document_id IS NULL
                  AND v.type IN ('issue', 'receipt')
                  AND v.created_at >= $2 AND v.created_at < $3
                "#,
            )
            .bind(R22_ROOM_ID)
            .bind(start)
            .bind(end)
            .fetch_one(pool)
            .await
            .map_err(db_err)
        },
        list_documents(
            pool,
            meili,
            DocumentListParams {
                q: None,
                doc_type: None,
                reservation_no: None,
                from: None,
                to: None,
                cursor: None,
                limit: Some(8),
            },
        )
    )?;

    let mut series: Vec<StockDashboardQuarterDto> = (1..=4)
        .map(|q| StockDashboardQuarterDto {
            quarter: q,
            opening: 0,
            consume: 0,
            r#return: 0,
            picklist: 0,
            adjustment: 0,
        })
        .collect();
    for r in summary_rows {
        let q: i32 = r.try_get("quarter").map_err(db_err)?;
        let kind: String = r.try_get("type").map_err(db_err)?;
        let count: usize = r.try_get::<i64, _>("count").map_err(db_err)?.max(0) as usize;
        if let Some(slot) = series.get_mut((q - 1) as usize) {
            match kind.as_str() {
                "opening" => slot.opening = count,
                "consume" => slot.consume = count,
                "return" => slot.r#return = count,
                "picklist" => slot.picklist = count,
                "adjustment" => slot.adjustment = count,
                _ => {}
            }
        }
    }

    Ok(StockDashboardDto {
        operational: counts.operational,
        available: counts.available,
        empty: counts.empty,
        critical_empty: counts.critical_empty,
        uncounted: counts.uncounted,
        year,
        current_year,
        series,
        legacy_movement_count: legacy_count.max(0) as usize,
        recent: recent_page.items,
    })
}

struct WibWeek {
    start: String,
    start_at: DateTime<Utc>,
    end_at: DateTime<Utc>,
}

fn wib_week_starts(now: DateTime<Utc>, count: usize) -> Vec<WibWeek> {
    let local = now.with_timezone(&wib_offset()).date_naive();
    let days_from_monday = local.weekday().num_days_from_monday() as i64;
    let current_monday = local - ChronoDuration::days(days_from_monday);
    (0..count)
        .map(|i| {
            let weeks_ago = (count - 1 - i) as i64;
            let monday = current_monday - ChronoDuration::days(weeks_ago * 7);
            let start_at = wib_day_start(monday);
            WibWeek {
                start: monday.format("%Y-%m-%d").to_string(),
                start_at,
                end_at: start_at + ChronoDuration::days(7),
            }
        })
        .collect()
}

fn doc_type_label(doc_type: &str) -> &str {
    match doc_type {
        "consume" => "Consume Order",
        "return" => "Return Order",
        "picklist" => "Penerimaan Picklist",
        _ => doc_type,
    }
}

pub async fn stock_portal_summary(
    pool: &PgPool,
    meili: &MeiliQueryCtx<'_>,
    role: &str,
    briefing: bool,
    now: DateTime<Utc>,
) -> Result<Value, AppError> {
    let weeks = if briefing {
        Vec::new()
    } else {
        wib_week_starts(now, 12)
    };
    let (counts, docs_page, doc_ts_rows) = tokio::try_join!(
        stock_counts(pool),
        list_documents(
            pool,
            meili,
            DocumentListParams {
                q: None,
                doc_type: None,
                reservation_no: None,
                from: None,
                to: None,
                cursor: None,
                limit: Some(5),
            },
        ),
        async {
            if let (Some(first), Some(last)) = (weeks.first(), weeks.last()) {
                sqlx::query_scalar::<_, DateTime<Utc>>(
                    r#"
                    SELECT v.created_at
                    FROM stock_documents v
                    WHERE v.location_id = $1
                      AND v.created_at >= $2
                      AND v.created_at < $3
                      AND v.created_at <= $4
                    "#,
                )
                .bind(R22_ROOM_ID)
                .bind(first.start_at)
                .bind(last.end_at)
                .bind(now + ChronoDuration::seconds(60))
                .fetch_all(pool)
                .await
                .map_err(db_err)
            } else {
                Ok(Vec::new())
            }
        }
    )?;

    let activity_weeks: Vec<Value> = weeks
        .iter()
        .map(|w| {
            let count = doc_ts_rows
                .iter()
                .filter(|ts| **ts >= w.start_at && **ts < w.end_at)
                .count();
            json!({ "start": w.start, "count": count })
        })
        .collect();

    let pct = if counts.operational > 0 {
        format!(
            "{:.1}",
            (counts.available as f64 / counts.operational as f64) * 100.0
        )
        .replace('.', ",")
    } else {
        "0,0".to_string()
    };

    let mut attention = Vec::new();
    if counts.critical_empty > 0 {
        attention.push(json!({
            "key": "r22-critical-empty",
            "group": { "key": "r22-critical", "label": "Kritis, stok nol", "unit": "material" },
            "label": "Kritis, stok nol",
            "value": counts.critical_empty,
            "severity": "danger",
            "href": "/consumables/stock?availability=critical",
            "context": "Material kritis tanpa persediaan",
            "actionLabel": "Lihat stok nol",
        }));
    }
    if counts.empty > counts.critical_empty {
        attention.push(json!({
            "key": "r22-empty",
            "group": { "key": "r22-empty", "label": "Stok nol", "unit": "material" },
            "label": "Material stok nol",
            "value": counts.empty - counts.critical_empty,
            "severity": "warning",
            "href": "/consumables/stock?availability=empty",
            "context": "Material nonkritis tanpa persediaan",
            "actionLabel": "Lihat stok nol",
        }));
    }
    if counts.uncounted > 0 {
        attention.push(json!({
            "key": "r22-uncounted",
            "group": { "key": "r22-uncounted", "label": "Belum dihitung", "unit": "material" },
            "label": "Material belum dihitung",
            "value": counts.uncounted,
            "severity": "warning",
            "href": "/consumables/stock?availability=uncounted",
            "context": "Saldo awal belum dihitung",
            "actionLabel": "Lihat material",
        }));
    }

    let updated_at = docs_page
        .items
        .first()
        .map(|d| d.created_at.clone())
        .unwrap_or_else(|| iso(now));
    let recent: Vec<Value> = docs_page
        .items
        .iter()
        .take(5)
        .map(|d| {
            let hec_label = if d.hec.is_empty() {
                "R22"
            } else {
                d.hec.as_str()
            };
            json!({
                "id": d.id,
                "title": format!("{} · {hec_label}", doc_type_label(&d.r#type)),
                "meta": format!("{} · {}", d.number, d.actor_name),
                "at": d.created_at,
                "href": format!("/consumables/history?document={}", d.id),
                "value": d.line_count,
                "unit": "item",
            })
        })
        .collect();

    let mut payload = json!({
        "appId": "consumables",
        "updatedAt": updated_at,
        "headline": {
            "label": "Tersedia",
            "value": counts.available,
            "total": counts.operational,
            "unit": "material",
            "caption": if counts.operational > 0 {
                format!("{pct}% material dikelola mempunyai stok")
            } else {
                "Belum ada material dikelola".to_string()
            },
            "href": "/consumables/stock",
        },
        "health": {
            "label": "Material tersedia",
            "value": counts.available,
            "total": counts.operational,
            "format": "percent",
            "caption": format!("{} dari {} material dikelola", format_int_id(counts.available), format_int_id(counts.operational)),
            "segments": [
                { "label": "Tersedia", "value": counts.available, "tone": "accent" },
                { "label": "Stok nol", "value": counts.empty, "tone": "danger" },
                { "label": "Belum dihitung", "value": counts.uncounted, "tone": "neutral" },
            ],
            "metrics": [
                {
                    "label": "Stok nol",
                    "value": counts.empty,
                    "tone": if counts.critical_empty > 0 { "danger" } else if counts.empty > 0 { "warning" } else { "neutral" },
                },
                {
                    "label": "Saldo awal belum dihitung",
                    "value": counts.uncounted,
                    "tone": if counts.uncounted > 0 { "warning" } else { "neutral" },
                },
            ],
        },
        "metrics": [
            {
                "key": "empty",
                "label": "Stok nol",
                "value": counts.empty,
                "href": "/consumables/stock?availability=empty",
                "tone": if counts.critical_empty > 0 { "danger" } else if counts.empty > 0 { "warning" } else { "neutral" },
            },
            {
                "key": "uncounted",
                "label": "Belum dihitung",
                "value": counts.uncounted,
                "href": "/consumables/stock?availability=uncounted",
                "tone": "neutral",
            },
        ],
        "attention": attention,
        "activity": {
            "unitSingular": "dokumen",
            "weeks": activity_weeks,
        },
        "recent": recent,
    });

    let action = if can_consume(role, "issue") {
        Some(json!({ "label": "Consume Order", "href": "/consumables/consume", "icon": "issue" }))
    } else if can_consume(role, "receive") {
        Some(
            json!({ "label": "Penerimaan Picklist", "href": "/consumables/picklist", "icon": "receipt" }),
        )
    } else {
        None
    };
    if let (Some(act), Some(obj)) = (action, payload.as_object_mut()) {
        obj.insert("action".into(), act);
    }
    Ok(payload)
}

pub async fn stock_portal_trend(
    pool: &PgPool,
    now: DateTime<Utc>,
) -> Result<ConsumablesPortalTrendDto, AppError> {
    let weeks = wib_week_starts(now, 12);
    let rows = sqlx::query(
        r#"
        SELECT to_char(date_trunc('week', v.created_at AT TIME ZONE 'Asia/Jakarta'), 'YYYY-MM-DD') AS week,
               v.type,
               COUNT(*)::bigint AS count
        FROM stock_documents v
        WHERE v.location_id = $1
          AND v.type IN ('picklist', 'consume')
          AND v.created_at >= $2
          AND v.created_at <= $3
        GROUP BY 1, 2
        "#,
    )
    .bind(R22_ROOM_ID)
    .bind(weeks[0].start_at)
    .bind(now)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;

    let mut counts: HashMap<(String, String), usize> = HashMap::new();
    for r in rows {
        let week: String = r.try_get("week").map_err(db_err)?;
        let kind: String = r.try_get("type").map_err(db_err)?;
        let c: usize = r.try_get::<i64, _>("count").map_err(db_err)?.max(0) as usize;
        counts.insert((week, kind), c);
    }

    let dates: Vec<String> = weeks.iter().map(|w| w.start.clone()).collect();
    let series = [("picklist", "Picklist"), ("consume", "Consume")]
        .into_iter()
        .map(|(key, label)| ConsumablesTrendSeriesDto {
            key: key.to_string(),
            label: label.to_string(),
            values: dates
                .iter()
                .map(|w| {
                    counts
                        .get(&(w.clone(), key.to_string()))
                        .copied()
                        .unwrap_or(0)
                })
                .collect(),
        })
        .collect();

    Ok(ConsumablesPortalTrendDto {
        dates,
        unit: "dokumen".to_string(),
        series,
    })
}

pub async fn discovery(
    pool: &PgPool,
    meili: &MeiliQueryCtx<'_>,
    role: &str,
    q: &str,
    scope_raw: Option<&str>,
    limit_raw: Option<i64>,
) -> Result<Value, AppError> {
    let material_scope = match scope_raw.filter(|s| !s.is_empty()) {
        Some("material") => true,
        Some(_) => return Err(AppError::bad_request("Scope pencarian tidak valid.")),
        None => false,
    };
    let limit = limit_raw
        .map(|v| v.clamp(1, 15))
        .unwrap_or(if material_scope { 15 } else { 8 });

    if material_scope {
        let r22 = list_inventory(
            pool,
            meili,
            InventoryListParams {
                q: Some(q),
                material_id: None,
                category: None,
                active: None,
                availability: None,
                sort: None,
                cursor: None,
                limit: Some(limit),
                include_counts: false,
            },
        )
        .await?;
        let master_materials = if can_consume(role, "manage") {
            let master_limit = limit.min(10);
            list_materials(
                pool,
                meili,
                MaterialListParams {
                    q: Some(q),
                    category: None,
                    active: None,
                    cursor: None,
                    limit: Some(master_limit),
                    master_only: true,
                },
            )
            .await?
            .items
        } else {
            Vec::new()
        };
        return Ok(json!({
            "materials": r22.items,
            "masterMaterials": master_materials,
            "items": [],
        }));
    }

    let (m, d) = tokio::try_join!(
        list_materials(
            pool,
            meili,
            MaterialListParams {
                q: Some(q),
                category: None,
                active: None,
                cursor: None,
                limit: Some(limit),
                master_only: false,
            },
        ),
        list_documents(
            pool,
            meili,
            DocumentListParams {
                q: Some(q),
                doc_type: None,
                reservation_no: None,
                from: None,
                to: None,
                cursor: None,
                limit: Some(limit),
            },
        )
    )?;

    Ok(json!({
        "materials": m.items,
        "items": d.items,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn opting_out_of_inventory_counts_does_not_acquire_a_connection() {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .connect_lazy("postgres://test:test@127.0.0.1/test")
            .unwrap();
        pool.close().await;
        let counts = query_inventory_counts(&pool, None).await.unwrap();
        let page = InventoryPageDto {
            items: vec![],
            next_cursor: None,
            counts,
        };
        assert!(serde_json::to_value(page).unwrap().get("counts").is_none());
    }

    #[test]
    fn quantity_and_mmid_and_cost_center_match_contracts() {
        assert_eq!(format_quantity_id("1200.500000"), "1.200,5");
        assert_eq!(format_quantity_id("0.000000"), "0");
        assert_eq!(format_quantity_id("-15.250000"), "-15,25");
        assert_eq!(
            format_next_local_mmid(["R22-LOC-0001", "R22-LOC-0042", "OTHER-999"]),
            "R22-LOC-0043"
        );
        assert_eq!(
            cost_center_label("G0420"),
            "G0420 · TQ-Mechanical/Plant Maintenance&Worksho"
        );
        assert_eq!(cost_center_label("UNKNOWN"), "UNKNOWN");
        assert_eq!(normalize_hec(" tq.452-bu1 "), "452-BU1");
    }

    #[test]
    fn clean_material_text_and_display_strip_prefix_and_dedupe() {
        assert_eq!(
            clean_material_text("Komponen/material: THINNER;A SPECIAL;5L"),
            "THINNER;A SPECIAL;5L"
        );
        assert_eq!(
            clean_material_text("  komponen / material :  BUSH;P/N: 361  "),
            "BUSH;P/N: 361"
        );
        assert_eq!(
            format_material_display(
                Some("Baut kepala segi enam"),
                "BOLT;HEX;M10;30MM"
            ),
            (
                "Baut kepala segi enam".to_string(),
                "BOLT;HEX;M10;30MM".to_string()
            )
        );
        assert_eq!(
            format_material_display(
                Some("Komponen/material: THINNER;A SPECIAL;5L"),
                "thinner;a special;5l"
            ),
            ("THINNER;A SPECIAL;5L".to_string(), String::new())
        );
        assert_eq!(
            format_material_display(None, "Komponen/material: SEAL;OIL;45X62X8"),
            ("SEAL;OIL;45X62X8".to_string(), String::new())
        );
    }

    #[test]
    fn page_cursor_roundtrips_and_rejects_bad_input() {
        let cur = encode_page_cursor("MMID-001", "mat-001");
        let (sort, id) = decode_page_cursor(Some(&cur)).unwrap().unwrap();
        assert_eq!(sort, "MMID-001");
        assert_eq!(id, "mat-001");
        assert!(decode_page_cursor(Some("bad!")).is_err());

        // Search offset cursor survives PG fallback when q is active, but fails when q is empty.
        let search_cur = encode_search_cursor(50);
        assert_eq!(
            decode_fallback_cursor(Some(&search_cur), "baut").unwrap(),
            FallbackCursor::SearchOffset(50)
        );
        assert!(decode_fallback_cursor(Some(&search_cur), "").is_err());
        assert_eq!(
            decode_fallback_cursor(Some(&cur), "baut").unwrap(),
            FallbackCursor::Keyset(Some(("MMID-001".into(), "mat-001".into())))
        );
        assert!(decode_fallback_cursor(Some("bad!"), "baut").is_err());
    }
}
