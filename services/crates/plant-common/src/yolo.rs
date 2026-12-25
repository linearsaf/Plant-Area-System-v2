//! Unified typed YOLO Admin Workbench engine shared by Auth, Bag Filter, Consumables, and Drawings.
//!
//! Security properties:
//! - Static allowlists (`YoloTableSpec`, `YoloColSpec`): zero free-form SQL identifiers.
//! - All row values, search patterns, and primary keys are bound via parameterized SQL (`QueryBuilder::push_bind`).
//! - Masked columns (`token`, `password`, `*_token`, `value`) return `"••••••••"` and cannot be edited.
//! - Read-only tables and `primary_key` / `read_only` / `masked` / `generated` columns are rejected.

use axum::http::HeaderMap;
use chrono::{DateTime, NaiveDate, SecondsFormat, Utc};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool, Postgres, QueryBuilder, Row};

use crate::errors::AppError;

pub const YOLO_HEADER: &str = "x-plant-yolo";
pub const YOLO_FORBIDDEN_MSG: &str =
    "Akses YOLO-MODE hanya untuk developer yang terdaftar di YOLO_ADMIN_EMAILS.";
pub const YOLO_HEADER_REQUIRED_MSG: &str = "Aktifkan YOLO-MODE pada menu akun terlebih dahulu.";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct YoloColumnMeta {
    pub name: String,
    #[serde(rename = "type")]
    pub col_type: String,
    pub nullable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub primary_key: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read_only: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub masked: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub generated: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_length: Option<usize>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct YoloTableMeta {
    pub name: String,
    pub label: String,
    pub primary_key: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read_only: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_audit: Option<bool>,
    pub row_count: i64,
    pub columns: Vec<YoloColumnMeta>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct YoloTablePage {
    pub table: YoloTableMeta,
    pub rows: Vec<Map<String, Value>>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct YoloImpactPreview {
    pub target_count: usize,
    pub summary: String,
    pub impacts: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warnings: Option<Vec<String>>,
    pub heavy_cascade: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_audit: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub can_force_clamp_zero: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct YoloUtilityMeta {
    pub id: String,
    pub label: String,
    pub description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destructive: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub require_typed: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct YoloUtilityResult {
    pub ok: bool,
    pub summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum YoloColType {
    /// `varchar` / `char`
    Str,
    /// `text`
    Text,
    /// `integer` (`i32`)
    Int,
    /// `bigint` (`i64`) exposed as JSON number
    BigInt,
    /// `bigint` (`i64`) exposed as JSON string (e.g. `installations.id` to avoid JS precision loss)
    BigIntStr,
    /// `numeric(18, 6)` exposed as decimal string
    Decimal,
    /// `boolean`
    Bool,
    /// `timestamp with time zone` exposed as ISO-8601 UTC string
    DateTime,
    /// `date` exposed as `YYYY-MM-DD`
    Date,
    /// JSON stored in text/jsonb column
    Json,
}

impl YoloColType {
    pub const fn wire_type(self) -> &'static str {
        match self {
            Self::Str | Self::BigIntStr => "string",
            Self::Text => "text",
            Self::Int | Self::BigInt => "number",
            Self::Decimal => "decimal",
            Self::Bool => "boolean",
            Self::DateTime => "datetime",
            Self::Date => "date",
            Self::Json => "json",
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct YoloColSpec {
    pub name: &'static str,
    pub col_type: YoloColType,
    pub nullable: bool,
    pub primary_key: bool,
    pub read_only: bool,
    pub masked: bool,
    pub generated: bool,
    pub max_length: Option<usize>,
}

pub const fn col(
    name: &'static str,
    col_type: YoloColType,
    nullable: bool,
    primary_key: bool,
    read_only: bool,
    masked: bool,
    max_length: Option<usize>,
) -> YoloColSpec {
    YoloColSpec {
        name,
        col_type,
        nullable,
        primary_key,
        read_only,
        masked,
        generated: false,
        max_length,
    }
}

pub const fn col_generated(
    name: &'static str,
    col_type: YoloColType,
    nullable: bool,
) -> YoloColSpec {
    YoloColSpec {
        name,
        col_type,
        nullable,
        primary_key: false,
        read_only: true,
        masked: false,
        generated: true,
        max_length: None,
    }
}

#[derive(Clone, Copy, Debug)]
pub struct YoloTableSpec {
    pub name: &'static str,
    pub label: &'static str,
    pub primary_key: &'static [&'static str],
    pub default_sort_col: &'static str,
    pub default_sort_asc: bool,
    pub search_columns: &'static [&'static str],
    pub read_only: bool,
    pub is_audit: bool,
    pub columns: &'static [YoloColSpec],
}

impl YoloTableSpec {
    pub fn to_meta(self, row_count: i64) -> YoloTableMeta {
        YoloTableMeta {
            name: self.name.into(),
            label: self.label.into(),
            primary_key: self.primary_key.iter().map(|s| (*s).into()).collect(),
            read_only: self.read_only.then_some(true),
            is_audit: self.is_audit.then_some(true),
            row_count,
            columns: self
                .columns
                .iter()
                .map(|c| YoloColumnMeta {
                    name: c.name.into(),
                    col_type: c.col_type.wire_type().into(),
                    nullable: c.nullable,
                    primary_key: c.primary_key.then_some(true),
                    read_only: c.read_only.then_some(true),
                    masked: c.masked.then_some(true),
                    generated: c.generated.then_some(true),
                    max_length: c.max_length,
                })
                .collect(),
        }
    }
}

pub fn require_yolo_header(headers: &HeaderMap) -> Result<(), AppError> {
    if headers.get(YOLO_HEADER).and_then(|v| v.to_str().ok()) != Some("1") {
        return Err(AppError::forbidden(
            YOLO_HEADER_REQUIRED_MSG,
            "YOLO_MODE_REQUIRED",
        ));
    }
    Ok(())
}

pub fn optional_yolo_flag(value: Option<&Value>) -> Result<bool, AppError> {
    match value {
        None => Ok(false),
        Some(Value::Bool(b)) => Ok(*b),
        Some(_) => Err(AppError::bad_request("Opsi YOLO harus berupa boolean.")),
    }
}

pub fn pg_error_code(err: &sqlx::Error) -> Option<String> {
    match err {
        sqlx::Error::Database(db_err) => db_err.code().map(|c| c.into_owned()),
        _ => None,
    }
}

pub fn translate_workbench_error(err: sqlx::Error, is_delete: bool) -> AppError {
    match pg_error_code(&err).as_deref() {
        Some("23505") => AppError::conflict("Nilai unik sudah digunakan oleh baris lain."),
        Some("23503") if is_delete => AppError::conflict(
            "Baris masih dirujuk oleh tabel lain (foreign key). Gunakan hapus domain Smart Cascade atau hapus baris anak lebih dulu.",
        ),
        Some("23503") => AppError::bad_request("Nilai referensi foreign key tidak ditemukan."),
        Some("23514") => {
            AppError::bad_request("Nilai melanggar batasan tabel (mis. quantity harus >= 0).")
        }
        Some("22001" | "22003" | "22P02") => {
            AppError::bad_request("Format atau panjang nilai tidak valid untuk kolom target.")
        }
        _ => {
            tracing::error!(error = %err, is_delete, "yolo workbench SQL error");
            AppError::internal("Operasi tabel gagal.")
        }
    }
}

pub fn find_table<'a>(
    specs: &'a [YoloTableSpec],
    name: &str,
) -> Result<&'a YoloTableSpec, AppError> {
    specs
        .iter()
        .find(|t| t.name == name)
        .ok_or_else(|| AppError::not_found("Tabel tidak ditemukan."))
}

pub fn escape_like(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

pub fn is_valid_decimal_literal(s: &str) -> bool {
    let rest = s.strip_prefix('-').unwrap_or(s);
    if rest.is_empty() {
        return false;
    }
    match rest.split_once('.') {
        Some((int_part, frac_part)) => {
            (1..=12).contains(&int_part.len())
                && (1..=6).contains(&frac_part.len())
                && int_part.bytes().all(|b| b.is_ascii_digit())
                && frac_part.bytes().all(|b| b.is_ascii_digit())
        }
        None => (1..=12).contains(&rest.len()) && rest.bytes().all(|b| b.is_ascii_digit()),
    }
}

#[derive(Clone, Debug)]
enum BoundVal {
    Null,
    Str(String),
    Int(i32),
    BigInt(i64),
    Decimal(Decimal),
    Bool(bool),
    DateTime(DateTime<Utc>),
    Date(NaiveDate),
}

impl BoundVal {
    fn to_json_key_val(&self) -> Value {
        match self {
            Self::Str(s) => Value::String(s.clone()),
            Self::Int(n) => Value::Number((*n).into()),
            Self::BigInt(n) => Value::Number((*n).into()),
            _ => Value::Null,
        }
    }

    fn to_json_key_val_for(&self, col_type: YoloColType) -> Value {
        match (self, col_type) {
            (Self::BigInt(n), YoloColType::BigIntStr) => Value::String(n.to_string()),
            _ => self.to_json_key_val(),
        }
    }
}

fn push_bound(qb: &mut QueryBuilder<'_, Postgres>, val: BoundVal) {
    match val {
        BoundVal::Null => {
            qb.push("NULL");
        }
        BoundVal::Str(s) => {
            qb.push_bind(s);
        }
        BoundVal::Int(n) => {
            qb.push_bind(n);
        }
        BoundVal::BigInt(n) => {
            qb.push_bind(n);
        }
        BoundVal::Decimal(d) => {
            qb.push_bind(d);
        }
        BoundVal::Bool(b) => {
            qb.push_bind(b);
        }
        BoundVal::DateTime(dt) => {
            qb.push_bind(dt);
        }
        BoundVal::Date(d) => {
            qb.push_bind(d);
        }
    }
}

fn coerce_col(c: &YoloColSpec, val: &Value) -> Result<BoundVal, AppError> {
    if val.is_null() {
        if !c.nullable {
            return Err(AppError::bad_request(format!(
                "Kolom {} tidak boleh NULL.",
                c.name
            )));
        }
        return Ok(BoundVal::Null);
    }
    match c.col_type {
        YoloColType::Bool => {
            let b = match val {
                Value::Bool(b) => *b,
                Value::Number(n) if n.as_i64() == Some(1) => true,
                Value::Number(n) if n.as_i64() == Some(0) => false,
                Value::String(s) if s == "true" || s == "1" => true,
                Value::String(s) if s == "false" || s == "0" => false,
                _ => {
                    return Err(AppError::bad_request(format!(
                        "Kolom {} harus boolean.",
                        c.name
                    )));
                }
            };
            Ok(BoundVal::Bool(b))
        }
        YoloColType::Int => {
            let parsed = match val {
                Value::Number(n) => n.as_i64(),
                Value::String(s) if !s.trim().is_empty() => s.trim().parse::<i64>().ok(),
                _ => None,
            };
            let n = parsed.and_then(|v| i32::try_from(v).ok()).ok_or_else(|| {
                AppError::bad_request(format!("Kolom {} harus bilangan bulat.", c.name))
            })?;
            Ok(BoundVal::Int(n))
        }
        YoloColType::BigInt | YoloColType::BigIntStr => {
            let parsed = match val {
                Value::Number(n) => n.as_i64(),
                Value::String(s) if !s.trim().is_empty() => s.trim().parse::<i64>().ok(),
                _ => None,
            };
            let n = parsed.ok_or_else(|| {
                AppError::bad_request(format!("Kolom {} harus bilangan bulat.", c.name))
            })?;
            Ok(BoundVal::BigInt(n))
        }
        YoloColType::Decimal => {
            let s = match val {
                Value::Number(n) => n.to_string(),
                Value::String(s) => s.trim().to_string(),
                _ => String::new(),
            };
            if !is_valid_decimal_literal(&s) {
                return Err(AppError::bad_request(format!(
                    "Kolom {} harus angka desimal (maks 12 digit, 6 desimal).",
                    c.name
                )));
            }
            let d = s.parse::<Decimal>().map_err(|_| {
                AppError::bad_request(format!(
                    "Kolom {} harus angka desimal (maks 12 digit, 6 desimal).",
                    c.name
                ))
            })?;
            Ok(BoundVal::Decimal(d))
        }
        YoloColType::DateTime => {
            let s = val
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    AppError::bad_request(format!(
                        "Kolom {} harus tanggal/waktu ISO yang valid.",
                        c.name
                    ))
                })?;
            let normalized = if s.len() >= 19 && s.as_bytes()[10] == b' ' {
                let mut t = s.replacen(' ', "T", 1);
                if !t.ends_with('Z') && !t.contains('+') {
                    t.push('Z');
                }
                t
            } else {
                s.to_string()
            };
            let dt = DateTime::parse_from_rfc3339(&normalized)
                .map(|d| d.with_timezone(&Utc))
                .map_err(|_| {
                    AppError::bad_request(format!("Format tanggal/waktu {} tidak valid.", c.name))
                })?;
            Ok(BoundVal::DateTime(dt))
        }
        YoloColType::Date => {
            let s = val
                .as_str()
                .map(str::trim)
                .filter(|s| s.len() == 10)
                .ok_or_else(|| {
                    AppError::bad_request(format!("Kolom {} harus format YYYY-MM-DD.", c.name))
                })?;
            let d = NaiveDate::parse_from_str(s, "%Y-%m-%d").map_err(|_| {
                AppError::bad_request(format!("Kolom {} harus format YYYY-MM-DD.", c.name))
            })?;
            Ok(BoundVal::Date(d))
        }
        YoloColType::Json => {
            let s = match val {
                Value::String(s) => {
                    serde_json::from_str::<Value>(s).map_err(|_| {
                        AppError::bad_request(format!("Kolom {} harus JSON yang valid.", c.name))
                    })?;
                    s.clone()
                }
                other => other.to_string(),
            };
            Ok(BoundVal::Str(s))
        }
        YoloColType::Str | YoloColType::Text => {
            let s = val.as_str().ok_or_else(|| {
                AppError::bad_request(format!("Kolom {} harus berupa teks.", c.name))
            })?;
            if let Some(max) = c.max_length
                && s.chars().count() > max
            {
                return Err(AppError::bad_request(format!(
                    "Kolom {} maksimal {max} karakter.",
                    c.name
                )));
            }
            Ok(BoundVal::Str(s.to_string()))
        }
    }
}

fn validate_key(
    spec: &YoloTableSpec,
    raw: &Value,
) -> Result<Vec<(&'static str, YoloColType, BoundVal)>, AppError> {
    let obj = raw
        .as_object()
        .ok_or_else(|| AppError::bad_request("Kunci baris tidak valid."))?;
    if obj.len() != spec.primary_key.len()
        || spec.primary_key.iter().any(|pk| !obj.contains_key(*pk))
    {
        return Err(AppError::bad_request("Primary key baris tidak lengkap."));
    }
    let mut out = Vec::with_capacity(spec.primary_key.len());
    for pk in spec.primary_key {
        let col_spec = spec
            .columns
            .iter()
            .find(|c| c.name == *pk)
            .ok_or_else(|| AppError::internal("Metadata primary key tidak ditemukan."))?;
        let raw_v = obj
            .get(*pk)
            .ok_or_else(|| AppError::bad_request("Primary key baris tidak lengkap."))?;
        let bound = match col_spec.col_type {
            YoloColType::Int => {
                let n = match raw_v {
                    Value::Number(num) => num.as_i64(),
                    Value::String(s) => s.trim().parse::<i64>().ok(),
                    _ => None,
                }
                .filter(|v| *v >= 0)
                .and_then(|v| i32::try_from(v).ok())
                .ok_or_else(|| {
                    AppError::bad_request(format!("Kunci {pk} harus bilangan bulat."))
                })?;
                BoundVal::Int(n)
            }
            YoloColType::BigInt => {
                let n = match raw_v {
                    Value::Number(num) => num.as_i64(),
                    Value::String(s) => s.trim().parse::<i64>().ok(),
                    _ => None,
                }
                .filter(|v| *v >= 0)
                .ok_or_else(|| {
                    AppError::bad_request(format!("Kunci {pk} harus bilangan bulat."))
                })?;
                BoundVal::BigInt(n)
            }
            YoloColType::BigIntStr => {
                let n = match raw_v {
                    Value::String(s) if !s.trim().is_empty() => s.trim().parse::<i64>().ok(),
                    Value::Number(num) => num
                        .as_i64()
                        .filter(|v| *v >= 0 && *v <= 9_007_199_254_740_991),
                    _ => None,
                }
                .filter(|v| *v >= 0)
                .ok_or_else(|| AppError::bad_request("Gunakan ID pemasangan dalam format teks."))?;
                BoundVal::BigInt(n)
            }
            _ => {
                let s = raw_v.as_str().filter(|s| !s.is_empty()).ok_or_else(|| {
                    AppError::bad_request(format!("Kunci {pk} harus berupa string."))
                })?;
                BoundVal::Str(s.to_string())
            }
        };
        out.push((*pk, col_spec.col_type, bound));
    }
    Ok(out)
}

pub fn mask_row(spec: &YoloTableSpec, row: &sqlx::postgres::PgRow) -> Map<String, Value> {
    let mut map = Map::new();
    for c in spec.columns {
        let val = match c.col_type {
            YoloColType::Str | YoloColType::Text | YoloColType::Json => {
                let raw: Option<String> = row.try_get(c.name).unwrap_or(None);
                if c.masked {
                    if raw.as_deref().is_some_and(|s| !s.is_empty()) {
                        Value::String("••••••••".into())
                    } else {
                        Value::Null
                    }
                } else {
                    raw.map(Value::String).unwrap_or(Value::Null)
                }
            }
            YoloColType::Bool => row
                .try_get::<Option<bool>, _>(c.name)
                .unwrap_or(None)
                .map(Value::Bool)
                .unwrap_or(Value::Null),
            YoloColType::Int => row
                .try_get::<Option<i32>, _>(c.name)
                .unwrap_or(None)
                .map(|n| Value::Number(n.into()))
                .unwrap_or(Value::Null),
            YoloColType::BigInt => row
                .try_get::<Option<i64>, _>(c.name)
                .unwrap_or(None)
                .map(|n| Value::Number(n.into()))
                .unwrap_or(Value::Null),
            YoloColType::BigIntStr => row
                .try_get::<Option<i64>, _>(c.name)
                .unwrap_or(None)
                .map(|n| Value::String(n.to_string()))
                .unwrap_or(Value::Null),
            YoloColType::Decimal => row
                .try_get::<Option<Decimal>, _>(c.name)
                .unwrap_or(None)
                .map(|d| Value::String(d.to_string()))
                .unwrap_or(Value::Null),
            YoloColType::DateTime => row
                .try_get::<Option<DateTime<Utc>>, _>(c.name)
                .unwrap_or(None)
                .map(|dt| Value::String(dt.to_rfc3339_opts(SecondsFormat::Millis, true)))
                .unwrap_or(Value::Null),
            YoloColType::Date => row
                .try_get::<Option<NaiveDate>, _>(c.name)
                .unwrap_or(None)
                .map(|d| Value::String(d.format("%Y-%m-%d").to_string()))
                .unwrap_or(Value::Null),
        };
        map.insert(c.name.into(), val);
    }
    map
}

pub async fn list_workbench_tables(
    pool: &PgPool,
    specs: &[YoloTableSpec],
) -> Result<Vec<YoloTableMeta>, AppError> {
    let mut out = Vec::with_capacity(specs.len());
    for spec in specs {
        let sql = format!("SELECT COUNT(*) FROM \"{}\"", spec.name);
        let (cnt,): (i64,) = sqlx::query_as(&sql).fetch_one(pool).await.map_err(|err| {
            tracing::error!(error = %err, table = spec.name, "yolo count failed");
            AppError::internal("Gagal menghitung baris tabel.")
        })?;
        out.push(spec.to_meta(cnt));
    }
    Ok(out)
}

pub async fn browse_workbench_table(
    pool: &PgPool,
    specs: &[YoloTableSpec],
    table_name: &str,
    q: &str,
    page: i64,
    page_size: i64,
) -> Result<YoloTablePage, AppError> {
    let spec = find_table(specs, table_name)?;
    let page = if page >= 1 { page } else { 1 };
    let page_size = if (1..=100).contains(&page_size) {
        page_size
    } else {
        25
    };
    let q = q.trim();
    if q.chars().count() > 200 {
        return Err(AppError::bad_request(
            "Kata kunci pencarian maksimal 200 karakter.",
        ));
    }

    let like_pat = if !q.is_empty() && !spec.search_columns.is_empty() {
        Some(format!("%{}%", escape_like(&q.to_lowercase())))
    } else {
        None
    };

    let mut count_qb: QueryBuilder<Postgres> =
        QueryBuilder::new(format!("SELECT COUNT(*) FROM \"{}\"", spec.name));
    if let Some(ref pat) = like_pat {
        count_qb.push(" WHERE (");
        for (i, col_name) in spec.search_columns.iter().enumerate() {
            if i > 0 {
                count_qb.push(" OR ");
            }
            // COLLATE "default" strips non-deterministic ICU collations (plant_ci) so LIKE works on PG 18.
            count_qb.push(format!(
                "lower(CAST(\"{col_name}\" AS TEXT) COLLATE \"default\") LIKE "
            ));
            count_qb.push_bind(pat.clone());
        }
        count_qb.push(")");
    }
    let (total,): (i64,) = count_qb
        .build_query_as()
        .fetch_one(pool)
        .await
        .map_err(|err| {
            tracing::error!(error = %err, table = spec.name, "yolo browse count failed");
            AppError::internal("Gagal menghitung hasil tabel.")
        })?;

    let select_cols = spec
        .columns
        .iter()
        .map(|c| format!("\"{}\"", c.name))
        .collect::<Vec<_>>()
        .join(", ");
    let sort_dir = if spec.default_sort_asc { "ASC" } else { "DESC" };
    let pk_tie: Vec<String> = spec
        .primary_key
        .iter()
        .filter(|pk| **pk != spec.default_sort_col)
        .map(|pk| format!("\"{pk}\" {sort_dir}"))
        .collect();
    let order_sql = if pk_tie.is_empty() {
        format!("\"{}\" {sort_dir}", spec.default_sort_col)
    } else {
        format!(
            "\"{}\" {sort_dir}, {}",
            spec.default_sort_col,
            pk_tie.join(", ")
        )
    };

    let mut rows_qb: QueryBuilder<Postgres> =
        QueryBuilder::new(format!("SELECT {select_cols} FROM \"{}\"", spec.name));
    if let Some(ref pat) = like_pat {
        rows_qb.push(" WHERE (");
        for (i, col_name) in spec.search_columns.iter().enumerate() {
            if i > 0 {
                rows_qb.push(" OR ");
            }
            rows_qb.push(format!(
                "lower(CAST(\"{col_name}\" AS TEXT) COLLATE \"default\") LIKE "
            ));
            rows_qb.push_bind(pat.clone());
        }
        rows_qb.push(")");
    }
    rows_qb.push(format!(" ORDER BY {order_sql} LIMIT "));
    rows_qb.push_bind(page_size);
    rows_qb.push(" OFFSET ");
    rows_qb.push_bind((page - 1) * page_size);

    let pg_rows = rows_qb.build().fetch_all(pool).await.map_err(|err| {
        tracing::error!(error = %err, table = spec.name, "yolo browse rows failed");
        AppError::internal("Gagal membaca baris tabel.")
    })?;

    let rows = pg_rows.iter().map(|r| mask_row(spec, r)).collect();

    Ok(YoloTablePage {
        table: spec.to_meta(total),
        rows,
        total,
        page,
        page_size,
    })
}

pub struct UpdateRowOutcome {
    pub row: Map<String, Value>,
    pub key: Map<String, Value>,
}

impl UpdateRowOutcome {
    pub fn to_response_json(self) -> Value {
        json!({ "updated": true, "row": Value::Object(self.row) })
    }
}

pub async fn update_workbench_row_conn(
    conn: &mut PgConnection,
    specs: &[YoloTableSpec],
    table_name: &str,
    key_val: &Value,
    patch_val: &Value,
) -> Result<UpdateRowOutcome, AppError> {
    let spec = find_table(specs, table_name)?;
    if spec.read_only {
        return Err(AppError::forbidden(
            format!("Tabel {} bersifat read-only.", spec.name),
            "FORBIDDEN",
        ));
    }
    let key = validate_key(spec, key_val)?;
    let patch = patch_val
        .as_object()
        .filter(|m| !m.is_empty())
        .ok_or_else(|| AppError::bad_request("Minimal satu kolom harus diubah."))?;

    let mut coerced_sets: Vec<(&'static str, BoundVal)> = Vec::with_capacity(patch.len());
    for (col_name, raw_v) in patch {
        let c = spec
            .columns
            .iter()
            .find(|c| c.name == col_name.as_str())
            .ok_or_else(|| {
                AppError::bad_request(format!(
                    "Kolom {col_name} tidak terdaftar pada tabel {}.",
                    spec.name
                ))
            })?;
        if c.primary_key || c.read_only || c.masked || c.generated {
            return Err(AppError::bad_request(format!(
                "Kolom {col_name} tidak dapat diedit."
            )));
        }
        coerced_sets.push((c.name, coerce_col(c, raw_v)?));
    }

    let mut qb: QueryBuilder<Postgres> =
        QueryBuilder::new(format!("UPDATE \"{}\" SET ", spec.name));
    for (i, (col_name, val)) in coerced_sets.into_iter().enumerate() {
        if i > 0 {
            qb.push(", ");
        }
        qb.push(format!("\"{col_name}\" = "));
        push_bound(&mut qb, val);
    }
    qb.push(" WHERE ");
    for (i, (pk, _, val)) in key.iter().enumerate() {
        if i > 0 {
            qb.push(" AND ");
        }
        qb.push(format!("\"{pk}\" = "));
        push_bound(&mut qb, val.clone());
    }

    qb.build()
        .execute(&mut *conn)
        .await
        .map_err(|e| translate_workbench_error(e, false))?;

    let select_cols = spec
        .columns
        .iter()
        .map(|c| format!("\"{}\"", c.name))
        .collect::<Vec<_>>()
        .join(", ");
    let mut sel_qb: QueryBuilder<Postgres> = QueryBuilder::new(format!(
        "SELECT {select_cols} FROM \"{}\" WHERE ",
        spec.name
    ));
    for (i, (pk, _, val)) in key.iter().enumerate() {
        if i > 0 {
            sel_qb.push(" AND ");
        }
        sel_qb.push(format!("\"{pk}\" = "));
        push_bound(&mut sel_qb, val.clone());
    }

    let row = sel_qb
        .build()
        .fetch_optional(&mut *conn)
        .await
        .map_err(|e| translate_workbench_error(e, false))?
        .ok_or_else(|| AppError::not_found("Baris tidak ditemukan."))?;

    let mut key_obj = Map::new();
    for (pk, col_type, val) in &key {
        key_obj.insert((*pk).into(), val.to_json_key_val_for(*col_type));
    }

    Ok(UpdateRowOutcome {
        row: mask_row(spec, &row),
        key: key_obj,
    })
}

pub struct DeleteRowsOutcome {
    pub deleted_count: u64,
    pub keys: Vec<Value>,
}

impl DeleteRowsOutcome {
    pub fn to_response_json(&self) -> Value {
        json!({ "deletedCount": self.deleted_count, "keys": self.keys })
    }
}

pub struct ParsedDeleteKeys {
    coerced: Vec<Vec<(&'static str, YoloColType, BoundVal)>>,
    keys_json: Vec<Value>,
}

impl ParsedDeleteKeys {
    pub fn keys_json(&self) -> &[Value] {
        &self.keys_json
    }
}

pub fn parse_workbench_delete_keys(
    spec: &YoloTableSpec,
    keys_val: &Value,
) -> Result<ParsedDeleteKeys, AppError> {
    if spec.read_only {
        return Err(AppError::forbidden(
            format!("Tabel {} bersifat read-only.", spec.name),
            "FORBIDDEN",
        ));
    }
    let arr = keys_val
        .as_array()
        .filter(|a| !a.is_empty() && a.len() <= 100)
        .ok_or_else(|| AppError::bad_request("Pilih 1 sampai 100 baris untuk dihapus."))?;

    let mut coerced_keys = Vec::with_capacity(arr.len());
    let mut keys_json = Vec::with_capacity(arr.len());
    for k in arr {
        let key = validate_key(spec, k)?;
        let mut obj = Map::new();
        for (pk, col_type, val) in &key {
            obj.insert((*pk).into(), val.to_json_key_val_for(*col_type));
        }
        keys_json.push(Value::Object(obj));
        coerced_keys.push(key);
    }
    Ok(ParsedDeleteKeys {
        coerced: coerced_keys,
        keys_json,
    })
}

pub async fn delete_workbench_rows_conn(
    conn: &mut PgConnection,
    specs: &[YoloTableSpec],
    table_name: &str,
    keys_val: &Value,
) -> Result<DeleteRowsOutcome, AppError> {
    let spec = find_table(specs, table_name)?;
    let parsed = parse_workbench_delete_keys(spec, keys_val)?;
    execute_delete_keys(conn, spec, parsed).await
}

pub async fn execute_delete_keys(
    conn: &mut PgConnection,
    spec: &YoloTableSpec,
    parsed: ParsedDeleteKeys,
) -> Result<DeleteRowsOutcome, AppError> {
    let mut del_qb: QueryBuilder<Postgres> =
        QueryBuilder::new(format!("DELETE FROM \"{}\" WHERE ", spec.name));
    for (i, key) in parsed.coerced.into_iter().enumerate() {
        if i > 0 {
            del_qb.push(" OR ");
        }
        del_qb.push("(");
        for (j, (pk, _, val)) in key.into_iter().enumerate() {
            if j > 0 {
                del_qb.push(" AND ");
            }
            del_qb.push(format!("\"{pk}\" = "));
            push_bound(&mut del_qb, val);
        }
        del_qb.push(")");
    }

    let deleted_count = del_qb
        .build()
        .execute(&mut *conn)
        .await
        .map_err(|e| translate_workbench_error(e, true))?
        .rows_affected();

    Ok(DeleteRowsOutcome {
        deleted_count,
        keys: parsed.keys_json,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    const SAMPLE_TABLES: &[YoloTableSpec] = &[YoloTableSpec {
        name: "sample",
        label: "Sample",
        primary_key: &["type", "year"],
        default_sort_col: "year",
        default_sort_asc: false,
        search_columns: &["type"],
        read_only: false,
        is_audit: false,
        columns: &[
            col("type", YoloColType::Str, false, true, true, false, None),
            col("year", YoloColType::Int, false, true, true, false, None),
            col(
                "qty",
                YoloColType::Decimal,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "required_date",
                YoloColType::Date,
                true,
                false,
                false,
                false,
                None,
            ),
            col("secret", YoloColType::Str, true, false, true, true, None),
            col_generated("gen_col", YoloColType::Str, true),
        ],
    }];

    #[test]
    fn require_yolo_header_is_strict() {
        let mut h = HeaderMap::new();
        assert!(require_yolo_header(&h).is_err());
        h.insert(YOLO_HEADER, HeaderValue::from_static("true"));
        assert!(require_yolo_header(&h).is_err());
        h.insert(YOLO_HEADER, HeaderValue::from_static("1"));
        assert!(require_yolo_header(&h).is_ok());
    }

    #[test]
    fn optional_yolo_flag_rejects_non_booleans() {
        assert!(!optional_yolo_flag(None).unwrap());
        assert!(optional_yolo_flag(Some(&json!(true))).unwrap());
        assert!(!optional_yolo_flag(Some(&json!(false))).unwrap());
        assert!(optional_yolo_flag(Some(&json!("true"))).is_err());
        assert!(optional_yolo_flag(Some(&json!(1))).is_err());
    }

    #[test]
    fn composite_key_and_column_coercion_work() {
        let spec = find_table(SAMPLE_TABLES, "sample").unwrap();
        let key = validate_key(spec, &json!({ "type": "consume", "year": 2026 })).unwrap();
        assert_eq!(key.len(), 2);
        assert!(validate_key(spec, &json!({ "type": "consume" })).is_err());
        assert!(validate_key(spec, &json!({ "type": "consume", "year": -1 })).is_err());

        let qty_col = &spec.columns[2];
        assert!(coerce_col(qty_col, &json!("123.456789")).is_ok());
        assert!(coerce_col(qty_col, &json!("123.1234567")).is_err());
        assert!(coerce_col(qty_col, &Value::Null).is_err());

        let date_col = &spec.columns[3];
        assert!(coerce_col(date_col, &json!("2026-12-23")).is_ok());
        assert!(coerce_col(date_col, &json!("23/12/2026")).is_err());
        assert!(coerce_col(date_col, &Value::Null).is_ok());
    }

    #[test]
    fn escape_like_escapes_wildcards_and_backslash() {
        assert_eq!(escape_like(r"100%_a\b"), r"100\%\_a\\b");
    }

    #[test]
    fn metadata_omits_false_optional_flags() {
        let meta = SAMPLE_TABLES[0].to_meta(42);
        let serialized = serde_json::to_value(&meta).unwrap();
        assert_eq!(serialized["rowCount"], 42);
        assert!(serialized.get("readOnly").is_none());
        assert_eq!(serialized["columns"][4]["masked"], true);
        assert_eq!(serialized["columns"][5]["generated"], true);
    }

    #[test]
    fn bigint_str_key_validation_and_coercion() {
        const BIGINT_TABLE: YoloTableSpec = YoloTableSpec {
            name: "installations",
            label: "Installations",
            primary_key: &["id"],
            default_sort_col: "id",
            default_sort_asc: false,
            search_columns: &[],
            read_only: false,
            is_audit: false,
            columns: &[
                col("id", YoloColType::BigIntStr, false, true, true, false, None),
                col(
                    "updated_at",
                    YoloColType::DateTime,
                    false,
                    false,
                    false,
                    false,
                    None,
                ),
                col(
                    "active",
                    YoloColType::Bool,
                    false,
                    false,
                    false,
                    false,
                    None,
                ),
            ],
        };

        let k_str = validate_key(&BIGINT_TABLE, &json!({ "id": "42" })).unwrap();
        assert!(matches!(k_str[0].2, BoundVal::BigInt(42)));
        assert_eq!(k_str[0].2.to_json_key_val_for(k_str[0].1), json!("42"));

        let k_num = validate_key(&BIGINT_TABLE, &json!({ "id": 42 })).unwrap();
        assert!(matches!(k_num[0].2, BoundVal::BigInt(42)));

        let k_large_str =
            validate_key(&BIGINT_TABLE, &json!({ "id": "9007199254740992" })).unwrap();
        assert!(matches!(
            k_large_str[0].2,
            BoundVal::BigInt(9_007_199_254_740_992)
        ));

        assert!(validate_key(&BIGINT_TABLE, &json!({ "id": -1 })).is_err());
        assert!(validate_key(&BIGINT_TABLE, &json!({ "id": 9_007_199_254_740_992_i64 })).is_err());
        assert!(validate_key(&BIGINT_TABLE, &json!({ "id": "abc" })).is_err());

        let dt_col = &BIGINT_TABLE.columns[1];
        assert!(matches!(
            coerce_col(dt_col, &json!("2026-12-23 01:02:03")).unwrap(),
            BoundVal::DateTime(dt) if dt.to_rfc3339_opts(SecondsFormat::Secs, true) == "2026-12-23T01:02:03Z"
        ));
        assert!(coerce_col(dt_col, &json!("2026-12-23T01:02:03+07:00")).is_ok());
        assert!(coerce_col(dt_col, &json!("not-a-date")).is_err());

        let bool_col = &BIGINT_TABLE.columns[2];
        assert!(matches!(
            coerce_col(bool_col, &json!(true)).unwrap(),
            BoundVal::Bool(true)
        ));
        assert!(matches!(
            coerce_col(bool_col, &json!(1)).unwrap(),
            BoundVal::Bool(true)
        ));
        assert!(matches!(
            coerce_col(bool_col, &json!("0")).unwrap(),
            BoundVal::Bool(false)
        ));
        assert!(coerce_col(bool_col, &json!("bad")).is_err());
    }
}
