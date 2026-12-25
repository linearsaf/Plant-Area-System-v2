//! Daily Inspection writes (draft, discard, atomic submit, immutable correction)
//! and Breakdown progress updates matching `packages/compressed-air-core/src/{inspection,breakdowns}.ts`.
use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Duration, NaiveDate, Utc};
use plant_common::errors::AppError;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use crate::catalog::{
    CasAreaDef, can_cas, cas_area, classify_pressure_is_low, decimal_canonical, decimal_opt,
    is_uuid, iso, iso_opt, parse_cas_number, parse_date_param, wib_date, wib_day_range,
};
use crate::writes_support::{
    CasActor, IDEMPOTENCY_RACE_CODE, IdempotentOutcome, as_strict_object, check_idempotency_replay,
    db_write_err, idempotency_hash, insert_idempotency, is_duplicate, lock_cas_areas,
    opt_pos_i32_nullable, opt_raw_str, opt_trimmed_str, parse_cas_decimal, parse_cas_decimal_opt,
    parse_iso_time, req_pos_i32, req_trimmed_str, require_area, require_cas,
    resolve_idempotent_race, validate_idempotency_key, validation_err, version_conflict,
    write_audit,
};

const MAX_DRAFT_BYTES: usize = 60_000;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CasLineInput {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw_mill: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cooling_tower: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flow: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CasBreakdownInput {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pic: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CasResolutionInput {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_by: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_at: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CasEntryInput {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub element_outlet_c: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_c: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub running_hours: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pdp_c: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inlet_c: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outlet_c: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub condensate: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remarks: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub breakdown: Option<CasBreakdownInput>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolve: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolution: Option<CasResolutionInput>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CasValuesInput {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pressure_bar: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<CasLineInput>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub measured_at: Option<String>,
    pub entries: HashMap<String, CasEntryInput>,
}

#[derive(Clone, Debug)]
pub struct RosterItem {
    pub id: String,
    pub sec: String,
    pub kind: String,
    pub active_breakdown: Option<ActiveBreakdownRef>,
}

#[derive(Clone, Debug)]
pub struct ActiveBreakdownRef {
    pub id: String,
    pub started_at: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CasIssue {
    pub field: String,
    pub message: String,
}

fn has_nonblank(v: Option<&str>) -> bool {
    v.is_some_and(|s| !s.trim().is_empty())
}

fn trim_nonblank(v: Option<&str>) -> Option<String> {
    v.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

fn parse_line_enum(obj: &Map<String, Value>, key: &str) -> Result<Option<String>, AppError> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if s == "run" || s == "stop" => Ok(Some(s.clone())),
        Some(_) => Err(validation_err(format!("Isian line.{key} tidak valid."))),
    }
}

fn parse_entry(raw: &Value) -> Result<CasEntryInput, AppError> {
    let obj = as_strict_object(
        raw,
        &[
            "status",
            "elementOutletC",
            "outputC",
            "runningHours",
            "pdpC",
            "inletC",
            "outletC",
            "condensate",
            "remarks",
            "breakdown",
            "resolve",
            "resolution",
        ],
    )?;
    let breakdown = match obj.get("breakdown") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let b = as_strict_object(v, &["reason", "pic", "action", "startedAt"])?;
            Some(CasBreakdownInput {
                reason: opt_raw_str(b, "reason", 500, "breakdown.reason")?,
                pic: opt_raw_str(b, "pic", 100, "breakdown.pic")?,
                action: opt_raw_str(b, "action", 500, "breakdown.action")?,
                started_at: opt_raw_str(b, "startedAt", 40, "breakdown.startedAt")?,
            })
        }
    };
    let resolve = match obj.get("resolve") {
        None => None,
        Some(Value::Bool(b)) => Some(*b),
        Some(_) => return Err(validation_err("Isian resolve tidak valid.")),
    };
    let resolution = match obj.get("resolution") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let r = as_strict_object(v, &["action", "resolvedBy", "resolvedAt"])?;
            Some(CasResolutionInput {
                action: opt_raw_str(r, "action", 500, "resolution.action")?,
                resolved_by: opt_raw_str(r, "resolvedBy", 100, "resolution.resolvedBy")?,
                resolved_at: opt_raw_str(r, "resolvedAt", 40, "resolution.resolvedAt")?,
            })
        }
    };
    Ok(CasEntryInput {
        status: opt_raw_str(obj, "status", 16, "status")?,
        element_outlet_c: opt_raw_str(obj, "elementOutletC", 16, "elementOutletC")?,
        output_c: opt_raw_str(obj, "outputC", 16, "outputC")?,
        running_hours: opt_raw_str(obj, "runningHours", 16, "runningHours")?,
        pdp_c: opt_raw_str(obj, "pdpC", 16, "pdpC")?,
        inlet_c: opt_raw_str(obj, "inletC", 16, "inletC")?,
        outlet_c: opt_raw_str(obj, "outletC", 16, "outletC")?,
        condensate: opt_raw_str(obj, "condensate", 8, "condensate")?,
        remarks: opt_raw_str(obj, "remarks", 500, "remarks")?,
        breakdown,
        resolve,
        resolution,
    })
}

pub fn parse_values(raw: &Value) -> Result<CasValuesInput, AppError> {
    let obj = as_strict_object(raw, &["pressureBar", "line", "measuredAt", "entries"])?;
    let line = match obj.get("line") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let l = as_strict_object(v, &["rawMill", "coolingTower", "flow"])?;
            Some(CasLineInput {
                raw_mill: parse_line_enum(l, "rawMill")?,
                cooling_tower: parse_line_enum(l, "coolingTower")?,
                flow: opt_raw_str(l, "flow", 16, "line.flow")?,
            })
        }
    };
    let entries_obj = obj
        .get("entries")
        .and_then(Value::as_object)
        .ok_or_else(|| validation_err("Isian entries tidak valid."))?;
    let mut entries = HashMap::with_capacity(entries_obj.len());
    for (k, v) in entries_obj {
        if k.chars().count() > 36 {
            return Err(validation_err("Isian entries tidak valid."));
        }
        entries.insert(k.clone(), parse_entry(v)?);
    }
    Ok(CasValuesInput {
        pressure_bar: opt_raw_str(obj, "pressureBar", 16, "pressureBar")?,
        line,
        measured_at: opt_raw_str(obj, "measuredAt", 40, "measuredAt")?,
        entries,
    })
}

fn number_field(
    issues: &mut Vec<CasIssue>,
    field: String,
    label: &str,
    value: Option<&str>,
    required: bool,
    min: f64,
    max: f64,
) {
    if !has_nonblank(value) {
        if required {
            issues.push(CasIssue {
                field,
                message: format!("{label} wajib diisi."),
            });
        }
        return;
    }
    let Some(n) = value.and_then(parse_cas_number) else {
        issues.push(CasIssue {
            field,
            message: format!("{label} harus angka, maksimal 3 desimal."),
        });
        return;
    };
    if n < min || n > max {
        issues.push(CasIssue {
            field,
            message: format!("{label} harus antara {} dan {}.", min as i64, max as i64),
        });
    }
}

fn iso_field(issues: &mut Vec<CasIssue>, field: String, label: &str, value: Option<&str>) {
    if !has_nonblank(value) {
        return;
    }
    if DateTime::parse_from_rfc3339(value.unwrap().trim()).is_err() {
        issues.push(CasIssue {
            field,
            message: format!("{label} tidak valid."),
        });
    }
}

fn condensate_field(
    issues: &mut Vec<CasIssue>,
    field: String,
    label: &str,
    value: Option<&str>,
    required: bool,
) {
    let Some(v) = value.filter(|s| !s.is_empty()) else {
        if required {
            issues.push(CasIssue {
                field,
                message: format!("{label}: condensate wajib dipilih."),
            });
        }
        return;
    };
    if !matches!(v, "normal" | "abnormal" | "na") {
        issues.push(CasIssue {
            field,
            message: format!("{label}: condensate tidak valid."),
        });
    }
}

fn valid_status_for_kind(kind: &str, status: &str) -> bool {
    match kind {
        "compressor" => matches!(status, "load" | "unload" | "standby" | "breakdown"),
        "dryer" => matches!(status, "load" | "no-load" | "breakdown"),
        _ => false,
    }
}

pub fn effective_status<'a>(item: &RosterItem, entry: &'a CasEntryInput) -> Option<&'a str> {
    if item.active_breakdown.is_some() && !entry.resolve.unwrap_or(false) {
        return Some("breakdown");
    }
    entry.status.as_deref()
}

pub fn applicable_fields(kind: &str, status: Option<&str>) -> &'static [&'static str] {
    if status == Some("breakdown") {
        return &["runningHours", "condensate"];
    }
    match kind {
        "compressor" => &["elementOutletC", "outputC", "runningHours", "condensate"],
        "dryer" => &["pdpC", "inletC", "outletC", "condensate"],
        _ => &[],
    }
}

fn entry_issues(issues: &mut Vec<CasIssue>, item: &RosterItem, entry: &CasEntryInput) {
    let f = |name: &str| format!("entries.{}.{name}", item.id);
    let label = item.sec.as_str();
    if item.active_breakdown.is_some() {
        if !entry.resolve.unwrap_or(false) {
            return;
        }
        let r = entry.resolution.as_ref();
        if !has_nonblank(r.and_then(|x| x.action.as_deref())) {
            issues.push(CasIssue {
                field: f("resolution.action"),
                message: format!("{label}: tindakan perbaikan wajib diisi."),
            });
        }
        if !has_nonblank(r.and_then(|x| x.resolved_by.as_deref())) {
            issues.push(CasIssue {
                field: f("resolution.resolvedBy"),
                message: format!("{label}: penanggung jawab wajib diisi."),
            });
        }
        let resolved_at = r.and_then(|x| x.resolved_at.as_deref());
        if !has_nonblank(resolved_at) {
            issues.push(CasIssue {
                field: f("resolution.resolvedAt"),
                message: format!("{label}: waktu selesai wajib diisi."),
            });
        } else {
            iso_field(
                issues,
                f("resolution.resolvedAt"),
                &format!("{label}: waktu selesai"),
                resolved_at,
            );
        }
        if entry.status.as_deref() == Some("breakdown") {
            issues.push(CasIssue {
                field: f("status"),
                message: format!("{label}: pilih status operasi baru setelah Solved."),
            });
            return;
        }
    }
    let Some(status) = entry.status.as_deref() else {
        issues.push(CasIssue {
            field: f("status"),
            message: format!("{label}: status wajib dipilih."),
        });
        return;
    };
    if !valid_status_for_kind(&item.kind, status) {
        issues.push(CasIssue {
            field: f("status"),
            message: format!("{label}: status wajib dipilih."),
        });
        return;
    }
    if status == "breakdown" {
        let b = entry.breakdown.as_ref();
        if !has_nonblank(b.and_then(|x| x.reason.as_deref())) {
            issues.push(CasIssue {
                field: f("breakdown.reason"),
                message: format!("{label}: alasan breakdown wajib diisi."),
            });
        }
        if !has_nonblank(b.and_then(|x| x.pic.as_deref())) {
            issues.push(CasIssue {
                field: f("breakdown.pic"),
                message: format!("{label}: PIC wajib diisi."),
            });
        }
        iso_field(
            issues,
            f("breakdown.startedAt"),
            &format!("{label}: waktu mulai"),
            b.and_then(|x| x.started_at.as_deref()),
        );
        number_field(
            issues,
            f("runningHours"),
            &format!("{label}: running hours"),
            entry.running_hours.as_deref(),
            false,
            0.0,
            9_999_999.0,
        );
        condensate_field(
            issues,
            f("condensate"),
            label,
            entry.condensate.as_deref(),
            false,
        );
        return;
    }
    if item.kind == "compressor" {
        let operating = matches!(status, "load" | "unload");
        number_field(
            issues,
            f("elementOutletC"),
            &format!("{label}: Element Outlet"),
            entry.element_outlet_c.as_deref(),
            operating,
            -100.0,
            400.0,
        );
        number_field(
            issues,
            f("outputC"),
            &format!("{label}: Output CX"),
            entry.output_c.as_deref(),
            operating,
            -100.0,
            400.0,
        );
        number_field(
            issues,
            f("runningHours"),
            &format!("{label}: running hours"),
            entry.running_hours.as_deref(),
            operating,
            0.0,
            9_999_999.0,
        );
    } else {
        let operating = status == "load";
        number_field(
            issues,
            f("pdpC"),
            &format!("{label}: PDP"),
            entry.pdp_c.as_deref(),
            operating,
            -100.0,
            400.0,
        );
        number_field(
            issues,
            f("inletC"),
            &format!("{label}: inlet"),
            entry.inlet_c.as_deref(),
            operating,
            -100.0,
            400.0,
        );
        number_field(
            issues,
            f("outletC"),
            &format!("{label}: outlet"),
            entry.outlet_c.as_deref(),
            operating,
            -100.0,
            400.0,
        );
    }
    condensate_field(
        issues,
        f("condensate"),
        label,
        entry.condensate.as_deref(),
        true,
    );
}

fn value_at_path_is_blank(record: &Value, field: &str) -> bool {
    let mut cur = Some(record);
    for part in field.split('.') {
        cur = cur.and_then(|v| v.as_object()).and_then(|m| m.get(part));
    }
    match cur {
        None | Some(Value::Null) => true,
        Some(Value::String(s)) => s.trim().is_empty(),
        Some(_) => false,
    }
}

pub fn validate_inspection(
    area_line: Option<i32>,
    roster: &[RosterItem],
    values: &CasValuesInput,
    original_import: Option<&CasValuesInput>,
) -> Vec<CasIssue> {
    let mut issues = Vec::new();
    number_field(
        &mut issues,
        "pressureBar".to_string(),
        "Tekanan PV",
        values.pressure_bar.as_deref(),
        true,
        0.0,
        100.0,
    );
    if let Some(line_no) = area_line {
        let l = values.line.as_ref();
        if l.and_then(|x| x.raw_mill.as_deref()).is_none() {
            issues.push(CasIssue {
                field: "line.rawMill".to_string(),
                message: format!("Status Raw Mill {line_no} wajib dipilih."),
            });
        }
        if l.and_then(|x| x.cooling_tower.as_deref()).is_none() {
            issues.push(CasIssue {
                field: "line.coolingTower".to_string(),
                message: format!("Status Cooling Tower {line_no} wajib dipilih."),
            });
        }
        number_field(
            &mut issues,
            "line.flow".to_string(),
            "Flow Cooling Tower",
            l.and_then(|x| x.flow.as_deref()),
            true,
            0.0,
            9_999_999.0,
        );
    }
    let default_entry = CasEntryInput::default();
    for item in roster {
        if item.kind == "vessel" {
            continue;
        }
        let entry = values.entries.get(&item.id).unwrap_or(&default_entry);
        entry_issues(&mut issues, item, entry);
    }
    iso_field(
        &mut issues,
        "measuredAt".to_string(),
        "Waktu inspeksi",
        values.measured_at.as_deref(),
    );
    if let Some(orig) = original_import
        && !issues.is_empty()
    {
        let orig_issues = validate_inspection(area_line, roster, orig, None);
        let orig_val = serde_json::to_value(orig).unwrap_or(Value::Null);
        let cur_val = serde_json::to_value(values).unwrap_or(Value::Null);
        let gaps: HashSet<String> = orig_issues
            .into_iter()
            .filter(|i| value_at_path_is_blank(&orig_val, &i.field))
            .map(|i| i.field)
            .collect();
        return issues
            .into_iter()
            .filter(|i| !gaps.contains(&i.field) || !value_at_path_is_blank(&cur_val, &i.field))
            .collect();
    }
    issues
}

fn resolve_area(actor: &CasActor<'_>, area_id: &str) -> Result<&'static CasAreaDef, AppError> {
    require_area(actor, area_id, "Area")?;
    cas_area(area_id).ok_or_else(|| AppError::not_found("Area tidak ditemukan."))
}

fn require_editable_date(
    actor: &CasActor<'_>,
    date: NaiveDate,
    now: DateTime<Utc>,
) -> Result<(), AppError> {
    let current = wib_date(now);
    if date > current {
        return Err(AppError::bad_request("Tanggal inspeksi belum berjalan."));
    }
    if date < current && !can_cas(actor.role, "correct") {
        return Err(AppError::forbidden(
            "Inspector hanya dapat mengisi inspeksi untuk hari ini.",
            "FORBIDDEN",
        ));
    }
    Ok(())
}

fn draft_owned(owner_name: &str) -> AppError {
    AppError::conflict_code(
        format!("Draft area ini sedang diisi oleh {owner_name}."),
        "DRAFT_OWNED",
    )
}

fn session_submitted() -> AppError {
    AppError::conflict_code(
        "Inspeksi area ini sudah dikirim untuk tanggal tersebut.",
        "SESSION_SUBMITTED",
    )
}

fn measured_at_for(
    value: Option<&str>,
    date: NaiveDate,
    now: DateTime<Utc>,
) -> Result<DateTime<Utc>, AppError> {
    let (start, end) = wib_day_range(date);
    let Some(raw) = value.filter(|v| !v.trim().is_empty()) else {
        if end > now {
            return Ok(now);
        }
        return Err(AppError::bad_request(
            "Waktu inspeksi wajib diisi untuk tanggal lampau.",
        ));
    };
    let time = parse_iso_time(raw, "Waktu inspeksi")?;
    if time < start || time >= end {
        return Err(AppError::bad_request(
            "Waktu inspeksi harus berada pada tanggal inspeksi.",
        ));
    }
    if time > now + Duration::seconds(60) {
        return Err(AppError::bad_request("Waktu inspeksi belum berjalan."));
    }
    Ok(time)
}

struct UnitBrief {
    id: String,
    display_sec: String,
    kind: String,
}

struct EventRow {
    id: String,
    equipment_id: String,
    started_at: DateTime<Utc>,
    ended_at: Option<DateTime<Utc>>,
    reason: String,
    pic: String,
    action: Option<String>,
    resolution_action: Option<String>,
    resolved_by: Option<String>,
    opened_session_id: String,
    version: i32,
}

async fn roster_on(
    conn: &mut PgConnection,
    area_id: &str,
    date: NaiveDate,
) -> Result<Vec<UnitBrief>, AppError> {
    let rows = sqlx::query(
        "SELECT id, display_sec, kind FROM cas_equipment \
         WHERE area_id = $1 AND effective_from <= $2 AND (retired_on IS NULL OR retired_on > $2) \
         ORDER BY sort_order ASC",
    )
    .bind(area_id)
    .bind(date)
    .fetch_all(conn)
    .await
    .map_err(db_write_err)?;
    rows.into_iter()
        .map(|r| {
            Ok(UnitBrief {
                id: r.try_get("id")?,
                display_sec: r.try_get("display_sec")?,
                kind: r.try_get("kind")?,
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_write_err)
}

async fn events_at_locked(
    conn: &mut PgConnection,
    unit_ids: &[String],
    at: DateTime<Utc>,
) -> Result<Vec<EventRow>, AppError> {
    if unit_ids.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        "SELECT id, equipment_id, started_at, ended_at, reason, pic, action, \
                resolution_action, resolved_by, opened_session_id, version \
         FROM cas_breakdowns \
         WHERE equipment_id = ANY($1) AND started_at <= $2 AND (ended_at IS NULL OR ended_at > $2) \
         FOR UPDATE",
    )
    .bind(unit_ids)
    .bind(at)
    .fetch_all(conn)
    .await
    .map_err(db_write_err)?;
    rows.into_iter()
        .map(|r| {
            Ok(EventRow {
                id: r.try_get("id")?,
                equipment_id: r.try_get("equipment_id")?,
                started_at: r.try_get("started_at")?,
                ended_at: r.try_get("ended_at")?,
                reason: r.try_get("reason")?,
                pic: r.try_get("pic")?,
                action: r.try_get("action")?,
                resolution_action: r.try_get("resolution_action")?,
                resolved_by: r.try_get("resolved_by")?,
                opened_session_id: r.try_get("opened_session_id")?,
                version: r.try_get("version")?,
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_write_err)
}

async fn pv_minimum_at(
    conn: &mut PgConnection,
    area_id: &str,
    at: DateTime<Utc>,
) -> Result<Option<Decimal>, AppError> {
    let row = sqlx::query(
        "SELECT value FROM cas_thresholds \
         WHERE scope_type = 'area' AND scope_id = $1 AND parameter = 'pv_min_bar' AND effective_from <= $2 \
         ORDER BY effective_from DESC LIMIT 1",
    )
    .bind(area_id)
    .bind(at)
    .fetch_optional(conn)
    .await
    .map_err(db_write_err)?;
    match row {
        Some(r) => r.try_get("value").map(Some).map_err(db_write_err),
        None => Ok(None),
    }
}

struct ReadingInsert {
    id: String,
    equipment_id: String,
    kind: String,
    status: Option<String>,
    pressure_bar: Option<Decimal>,
    element_outlet_c: Option<Decimal>,
    output_c: Option<Decimal>,
    running_hours: Option<Decimal>,
    pdp_c: Option<Decimal>,
    inlet_c: Option<Decimal>,
    outlet_c: Option<Decimal>,
    condensate: Option<String>,
    remarks: Option<String>,
    breakdown_id: Option<String>,
    measured_at: DateTime<Utc>,
}

fn build_reading_insert(
    unit: &UnitBrief,
    status: Option<&str>,
    entry: &CasEntryInput,
    measured_at: DateTime<Utc>,
    breakdown_id: Option<String>,
    pressure_bar: Option<Decimal>,
) -> ReadingInsert {
    let keep = applicable_fields(&unit.kind, status);
    let has_field = |f: &str| keep.contains(&f);
    ReadingInsert {
        id: Uuid::new_v4().to_string(),
        equipment_id: unit.id.clone(),
        kind: unit.kind.clone(),
        status: status.map(ToString::to_string),
        pressure_bar,
        element_outlet_c: if has_field("elementOutletC") {
            parse_cas_decimal_opt(entry.element_outlet_c.as_deref())
        } else {
            None
        },
        output_c: if has_field("outputC") {
            parse_cas_decimal_opt(entry.output_c.as_deref())
        } else {
            None
        },
        running_hours: if has_field("runningHours") {
            parse_cas_decimal_opt(entry.running_hours.as_deref())
        } else {
            None
        },
        pdp_c: if has_field("pdpC") {
            parse_cas_decimal_opt(entry.pdp_c.as_deref())
        } else {
            None
        },
        inlet_c: if has_field("inletC") {
            parse_cas_decimal_opt(entry.inlet_c.as_deref())
        } else {
            None
        },
        outlet_c: if has_field("outletC") {
            parse_cas_decimal_opt(entry.outlet_c.as_deref())
        } else {
            None
        },
        condensate: if has_field("condensate") {
            entry.condensate.clone()
        } else {
            None
        },
        remarks: trim_nonblank(entry.remarks.as_deref()),
        breakdown_id,
        measured_at,
    }
}

async fn insert_readings_batch(
    conn: &mut PgConnection,
    session_id: &str,
    revision: i32,
    rows: &[ReadingInsert],
) -> Result<(), AppError> {
    if rows.is_empty() {
        return Ok(());
    }
    let ids: Vec<&str> = rows.iter().map(|r| r.id.as_str()).collect();
    let eq_ids: Vec<&str> = rows.iter().map(|r| r.equipment_id.as_str()).collect();
    let kinds: Vec<&str> = rows.iter().map(|r| r.kind.as_str()).collect();
    let statuses: Vec<Option<&str>> = rows.iter().map(|r| r.status.as_deref()).collect();
    let pressures: Vec<Option<Decimal>> = rows.iter().map(|r| r.pressure_bar).collect();
    let elem_outs: Vec<Option<Decimal>> = rows.iter().map(|r| r.element_outlet_c).collect();
    let out_cs: Vec<Option<Decimal>> = rows.iter().map(|r| r.output_c).collect();
    let run_hrs: Vec<Option<Decimal>> = rows.iter().map(|r| r.running_hours).collect();
    let pdps: Vec<Option<Decimal>> = rows.iter().map(|r| r.pdp_c).collect();
    let inlets: Vec<Option<Decimal>> = rows.iter().map(|r| r.inlet_c).collect();
    let outlets: Vec<Option<Decimal>> = rows.iter().map(|r| r.outlet_c).collect();
    let condensates: Vec<Option<&str>> = rows.iter().map(|r| r.condensate.as_deref()).collect();
    let remarks: Vec<Option<&str>> = rows.iter().map(|r| r.remarks.as_deref()).collect();
    let bd_ids: Vec<Option<&str>> = rows.iter().map(|r| r.breakdown_id.as_deref()).collect();
    let measured_ats: Vec<DateTime<Utc>> = rows.iter().map(|r| r.measured_at).collect();

    sqlx::query(
        "INSERT INTO cas_readings \
         (id, session_id, revision, equipment_id, kind, status, pressure_bar, element_outlet_c, \
          output_c, running_hours, pdp_c, inlet_c, outlet_c, condensate, remarks, breakdown_id, measured_at) \
         SELECT u.id, $1, $2, u.equipment_id, u.kind, u.status, u.pressure_bar, u.element_outlet_c, \
                u.output_c, u.running_hours, u.pdp_c, u.inlet_c, u.outlet_c, u.condensate, u.remarks, \
                u.breakdown_id, u.measured_at \
         FROM UNNEST(\
             $3::varchar[], $4::varchar[], $5::varchar[], $6::varchar[], $7::numeric[], \
             $8::numeric[], $9::numeric[], $10::numeric[], $11::numeric[], $12::numeric[], \
             $13::numeric[], $14::varchar[], $15::text[], $16::varchar[], $17::timestamptz[]\
         ) AS u(\
             id, equipment_id, kind, status, pressure_bar, element_outlet_c, output_c, \
             running_hours, pdp_c, inlet_c, outlet_c, condensate, remarks, breakdown_id, measured_at\
         )",
    )
    .bind(session_id)
    .bind(revision)
    .bind(&ids)
    .bind(&eq_ids)
    .bind(&kinds)
    .bind(&statuses)
    .bind(&pressures)
    .bind(&elem_outs)
    .bind(&out_cs)
    .bind(&run_hrs)
    .bind(&pdps)
    .bind(&inlets)
    .bind(&outlets)
    .bind(&condensates)
    .bind(&remarks)
    .bind(&bd_ids)
    .bind(&measured_ats)
    .execute(conn)
    .await
    .map_err(db_write_err)?;
    Ok(())
}

fn line_columns(
    area: &CasAreaDef,
    values: &CasValuesInput,
) -> (Option<String>, Option<String>, Option<Decimal>) {
    if area.line.is_none() {
        return (None, None, None);
    }
    let Some(l) = values.line.as_ref() else {
        return (None, None, None);
    };
    (
        l.raw_mill.clone(),
        l.cooling_tower.clone(),
        parse_cas_decimal_opt(l.flow.as_deref()),
    )
}

/// `POST /compressed-air/api/inspections/{area}/{date}/draft`
pub async fn save_draft(
    pool: &PgPool,
    actor: &CasActor<'_>,
    area_id: &str,
    date_input: &str,
    input: &Value,
) -> Result<Value, AppError> {
    require_cas(actor, "inspect")?;
    resolve_area(actor, area_id)?;
    let date = parse_date_param(date_input, "Tanggal")?;
    require_editable_date(actor, date, Utc::now())?;

    let obj = as_strict_object(input, &["expectedVersion", "values"])?;
    let expected_version = opt_pos_i32_nullable(obj, "expectedVersion")?;
    let values_raw = obj
        .get("values")
        .ok_or_else(|| validation_err("Isian values wajib diisi."))?;
    let values = parse_values(values_raw)?;
    let draft_json = serde_json::to_string(&values)
        .map_err(|_| AppError::internal("Gagal menyusun draft inspeksi."))?;
    if draft_json.len() > MAX_DRAFT_BYTES {
        return Err(AppError::bad_request("Draft terlalu besar."));
    }

    for attempt in 0..2 {
        let mut tx = pool.begin().await.map_err(db_write_err)?;
        let now = Utc::now();
        let existing = sqlx::query(
            "SELECT id, status, owner_id, owner_name, draft, version, updated_at \
             FROM cas_sessions WHERE area_id = $1 AND business_date = $2 FOR UPDATE",
        )
        .bind(area_id)
        .bind(date)
        .fetch_optional(&mut *tx)
        .await
        .map_err(db_write_err)?;

        let Some(row) = existing else {
            if expected_version.is_some() {
                return Err(version_conflict());
            }
            let id = Uuid::new_v4().to_string();
            let res = sqlx::query(
                "INSERT INTO cas_sessions \
                 (id, area_id, business_date, status, owner_id, owner_name, draft, version, created_at, updated_at) \
                 VALUES ($1, $2, $3, 'draft', $4, $5, $6, 1, $7, $7)",
            )
            .bind(&id)
            .bind(area_id)
            .bind(date)
            .bind(actor.id)
            .bind(actor.name)
            .bind(&draft_json)
            .bind(now)
            .execute(&mut *tx)
            .await;
            match res {
                Ok(_) => {
                    tx.commit().await.map_err(db_write_err)?;
                    return Ok(json!({
                        "session": {
                            "id": id,
                            "status": "draft",
                            "version": 1,
                            "updatedAt": iso(now),
                        },
                        "created": true,
                    }));
                }
                Err(e) if attempt == 0 && is_duplicate(&e, "cas_sessions_area_date_uq") => {
                    let _ = tx.rollback().await;
                    continue;
                }
                Err(e) => return Err(db_write_err(e)),
            }
        };

        let status: String = row.try_get("status").map_err(db_write_err)?;
        if status == "submitted" {
            return Err(session_submitted());
        }
        let owner_id: String = row.try_get("owner_id").map_err(db_write_err)?;
        let owner_name: String = row.try_get("owner_name").map_err(db_write_err)?;
        if owner_id != actor.id {
            return Err(draft_owned(&owner_name));
        }
        let row_id: String = row.try_get("id").map_err(db_write_err)?;
        let version: i32 = row.try_get("version").map_err(db_write_err)?;
        let updated_at: DateTime<Utc> = row.try_get("updated_at").map_err(db_write_err)?;
        if expected_version.is_none() {
            let stored_draft: Option<String> = row.try_get("draft").map_err(db_write_err)?;
            let parsed_values: Value = stored_draft
                .as_deref()
                .and_then(|s| serde_json::from_str(s).ok())
                .unwrap_or(Value::Null);
            tx.commit().await.map_err(db_write_err)?;
            return Ok(json!({
                "session": {
                    "id": row_id,
                    "status": "draft",
                    "version": version,
                    "updatedAt": iso(updated_at),
                },
                "created": false,
                "values": parsed_values,
            }));
        }
        if Some(version) != expected_version {
            return Err(version_conflict());
        }
        let next_version = version + 1;
        sqlx::query(
            "UPDATE cas_sessions SET draft = $1, version = $2, updated_at = $3 WHERE id = $4",
        )
        .bind(&draft_json)
        .bind(next_version)
        .bind(now)
        .bind(&row_id)
        .execute(&mut *tx)
        .await
        .map_err(db_write_err)?;
        tx.commit().await.map_err(db_write_err)?;
        return Ok(json!({
            "session": {
                "id": row_id,
                "status": "draft",
                "version": next_version,
                "updatedAt": iso(now),
            },
            "created": false,
        }));
    }
    Err(version_conflict())
}

/// `POST /compressed-air/api/inspections/{area}/{date}/discard`
pub async fn discard_draft(
    pool: &PgPool,
    actor: &CasActor<'_>,
    area_id: &str,
    date_input: &str,
    input: &Value,
) -> Result<Value, AppError> {
    require_cas(actor, "inspect")?;
    resolve_area(actor, area_id)?;
    let date = parse_date_param(date_input, "Tanggal")?;
    let obj = as_strict_object(input, &["expectedVersion"])?;
    let expected_version = req_pos_i32(obj, "expectedVersion")?;

    let mut tx = pool.begin().await.map_err(db_write_err)?;
    let row = sqlx::query(
        "SELECT id, status, owner_id, owner_name, version \
         FROM cas_sessions WHERE area_id = $1 AND business_date = $2 FOR UPDATE",
    )
    .bind(area_id)
    .bind(date)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_write_err)?;
    if let Some(row) = row {
        let status: String = row.try_get("status").map_err(db_write_err)?;
        if status == "submitted" {
            return Err(session_submitted());
        }
        let owner_id: String = row.try_get("owner_id").map_err(db_write_err)?;
        let owner_name: String = row.try_get("owner_name").map_err(db_write_err)?;
        if owner_id != actor.id {
            return Err(draft_owned(&owner_name));
        }
        let version: i32 = row.try_get("version").map_err(db_write_err)?;
        if version != expected_version {
            return Err(version_conflict());
        }
        let id: String = row.try_get("id").map_err(db_write_err)?;
        sqlx::query("DELETE FROM cas_sessions WHERE id = $1")
            .bind(&id)
            .execute(&mut *tx)
            .await
            .map_err(db_write_err)?;
    }
    tx.commit().await.map_err(db_write_err)?;
    Ok(json!({ "ok": true }))
}

/// `POST /compressed-air/api/inspections/{area}/{date}/submit`
pub async fn submit_inspection(
    pool: &PgPool,
    actor: &CasActor<'_>,
    area_id: &str,
    date_input: &str,
    input: &Value,
    key: Option<&str>,
) -> Result<IdempotentOutcome, AppError> {
    require_cas(actor, "inspect")?;
    let area = resolve_area(actor, area_id)?;
    let date = parse_date_param(date_input, "Tanggal")?;
    require_editable_date(actor, date, Utc::now())?;

    let obj = as_strict_object(input, &["expectedVersion", "values"])?;
    let expected_version = opt_pos_i32_nullable(obj, "expectedVersion")?;
    let values_raw = obj
        .get("values")
        .ok_or_else(|| validation_err("Isian values wajib diisi."))?;
    let values = parse_values(values_raw)?;

    let key = validate_idempotency_key(key)?;
    let payload_for_hash = json!({
        "areaId": area_id,
        "date": date.format("%Y-%m-%d").to_string(),
        "expectedVersion": expected_version,
        "values": values_raw,
    });
    let hash = idempotency_hash("inspection.submit", &payload_for_hash);
    if let Some(replayed) =
        check_idempotency_replay(pool, actor.id, key, "inspection.submit", &hash).await?
    {
        return Ok(replayed);
    }

    let result = submit_inspection_tx(
        pool,
        actor,
        area,
        date,
        expected_version,
        &values,
        key,
        &hash,
    )
    .await;
    match result {
        Ok(outcome) => Ok(outcome),
        Err(err) => {
            resolve_idempotent_race(pool, err, actor.id, key, "inspection.submit", &hash).await
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn submit_inspection_tx(
    pool: &PgPool,
    actor: &CasActor<'_>,
    area: &CasAreaDef,
    date: NaiveDate,
    expected_version: Option<i32>,
    values: &CasValuesInput,
    key: &str,
    hash: &str,
) -> Result<IdempotentOutcome, AppError> {
    let mut tx = pool.begin().await.map_err(db_write_err)?;
    lock_cas_areas(&mut tx, &[area.id.to_string()]).await?;
    let now = Utc::now();
    let measured_at = measured_at_for(values.measured_at.as_deref(), date, now)?;

    let existing = sqlx::query(
        "SELECT id, status, owner_id, owner_name, version \
         FROM cas_sessions WHERE area_id = $1 AND business_date = $2 FOR UPDATE",
    )
    .bind(area.id)
    .bind(date)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_write_err)?;

    let existing_meta = match existing {
        Some(row) => {
            let status: String = row.try_get("status").map_err(db_write_err)?;
            if status == "submitted" {
                return Err(session_submitted());
            }
            let owner_id: String = row.try_get("owner_id").map_err(db_write_err)?;
            let owner_name: String = row.try_get("owner_name").map_err(db_write_err)?;
            if owner_id != actor.id {
                return Err(draft_owned(&owner_name));
            }
            let version: i32 = row.try_get("version").map_err(db_write_err)?;
            let id: String = row.try_get("id").map_err(db_write_err)?;
            Some((id, version))
        }
        None => None,
    };

    if existing_meta.as_ref().map(|(_, v)| *v) != expected_version {
        return Err(version_conflict());
    }

    let units = roster_on(&mut tx, area.id, date).await?;
    if units.iter().filter(|u| u.kind == "vessel").count() != 1 {
        return Err(AppError::conflict_code(
            "Area harus memiliki tepat satu pressure vessel aktif pada tanggal inspeksi.",
            "VESSEL_ROSTER",
        ));
    }
    let unit_ids: Vec<String> = units.iter().map(|u| u.id.clone()).collect();
    let unit_id_set: HashSet<&str> = unit_ids.iter().map(String::as_str).collect();
    for id in values.entries.keys() {
        if !unit_id_set.contains(id.as_str()) {
            return Err(AppError::bad_request_code(
                "Isian berisi aset di luar roster area pada tanggal ini.",
                "INSPECTION_INVALID",
            ));
        }
    }

    let events = events_at_locked(&mut tx, &unit_ids, measured_at).await?;
    let event_by_unit: HashMap<&str, &EventRow> = events
        .iter()
        .map(|e| (e.equipment_id.as_str(), e))
        .collect();
    let roster: Vec<RosterItem> = units
        .iter()
        .map(|u| RosterItem {
            id: u.id.clone(),
            sec: u.display_sec.clone(),
            kind: u.kind.clone(),
            active_breakdown: event_by_unit
                .get(u.id.as_str())
                .map(|e| ActiveBreakdownRef {
                    id: e.id.clone(),
                    started_at: iso(e.started_at),
                }),
        })
        .collect();

    let issues = validate_inspection(area.line, &roster, values, None);
    if let Some(first) = issues.first() {
        return Err(AppError::bad_request_code(
            first.message.clone(),
            "INSPECTION_INVALID",
        ));
    }

    let session_id = existing_meta
        .as_ref()
        .map(|(id, _)| id.clone())
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let mut opened: Vec<String> = Vec::new();
    let mut solved: Vec<String> = Vec::new();
    let mut carried: usize = 0;
    let mut rows_to_insert: Vec<ReadingInsert> = Vec::with_capacity(units.len());
    let pressure =
        parse_cas_decimal(values.pressure_bar.as_deref().unwrap_or("")).ok_or_else(|| {
            AppError::bad_request_code("Tekanan PV wajib diisi.", "INSPECTION_INVALID")
        })?;
    let default_entry = CasEntryInput::default();

    for (i, unit) in units.iter().enumerate() {
        if unit.kind == "vessel" {
            rows_to_insert.push(build_reading_insert(
                unit,
                None,
                &default_entry,
                measured_at,
                None,
                Some(pressure),
            ));
            continue;
        }
        let entry = values.entries.get(&unit.id).unwrap_or(&default_entry);
        let event = event_by_unit.get(unit.id.as_str()).copied();
        let status = effective_status(&roster[i], entry).unwrap_or("");
        let mut breakdown_id: Option<String> = None;

        if let Some(ev) = event {
            if !entry.resolve.unwrap_or(false) {
                breakdown_id = Some(ev.id.clone());
                carried += 1;
            } else {
                if ev.ended_at.is_some() {
                    return Err(AppError::conflict_code(
                        format!(
                            "{}: breakdown ini sudah Solved setelah waktu inspeksi; inspeksi lampau tidak dapat menutupnya.",
                            unit.display_sec
                        ),
                        "BREAKDOWN_CHRONOLOGY",
                    ));
                }
                let res_in = entry.resolution.as_ref();
                let resolved_at = parse_iso_time(
                    res_in.and_then(|r| r.resolved_at.as_deref()).unwrap_or(""),
                    &format!("{}: waktu selesai", unit.display_sec),
                )?;
                if resolved_at < ev.started_at || resolved_at > measured_at {
                    return Err(AppError::bad_request_code(
                        format!(
                            "{}: waktu selesai harus antara awal breakdown dan waktu inspeksi.",
                            unit.display_sec
                        ),
                        "INSPECTION_INVALID",
                    ));
                }
                let res = sqlx::query(
                    "UPDATE cas_breakdowns \
                     SET ended_at = $1, active_key = NULL, resolution_action = $2, resolved_by = $3, \
                         closed_session_id = $4, closed_by_id = $5, closed_by_name = $6, \
                         version = $7, updated_at = $8 \
                     WHERE id = $9 AND version = $10",
                )
                .bind(resolved_at)
                .bind(trim_nonblank(res_in.and_then(|r| r.action.as_deref())))
                .bind(trim_nonblank(res_in.and_then(|r| r.resolved_by.as_deref())))
                .bind(&session_id)
                .bind(actor.id)
                .bind(actor.name)
                .bind(ev.version + 1)
                .bind(now)
                .bind(&ev.id)
                .bind(ev.version)
                .execute(&mut *tx)
                .await
                .map_err(db_write_err)?;
                if res.rows_affected() == 0 {
                    return Err(version_conflict());
                }
                breakdown_id = Some(ev.id.clone());
                solved.push(ev.id.clone());
                write_audit(
                    &mut tx,
                    actor.id,
                    actor.name,
                    "breakdown.solved",
                    "breakdown",
                    &ev.id,
                    Some(area.id),
                    &json!({
                        "sec": unit.display_sec,
                        "resolvedAt": iso(resolved_at),
                        "newStatus": status,
                    }),
                    now,
                )
                .await?;
            }
        }

        if status == "breakdown" && event.is_none() {
            let b = entry.breakdown.as_ref();
            let started_at = match b
                .and_then(|x| x.started_at.as_deref())
                .filter(|s| !s.trim().is_empty())
            {
                Some(raw) => parse_iso_time(raw, &format!("{}: waktu mulai", unit.display_sec))?,
                None => measured_at,
            };
            if started_at > measured_at {
                return Err(AppError::bad_request_code(
                    format!(
                        "{}: waktu mulai breakdown tidak boleh setelah waktu inspeksi.",
                        unit.display_sec
                    ),
                    "INSPECTION_INVALID",
                ));
            }
            let overlap: Option<String> = sqlx::query_scalar(
                "SELECT id FROM cas_breakdowns \
                 WHERE equipment_id = $1 AND (ended_at IS NULL OR ended_at > $2) LIMIT 1",
            )
            .bind(&unit.id)
            .bind(started_at)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db_write_err)?;
            if overlap.is_some() {
                return Err(AppError::conflict_code(
                    format!(
                        "{}: waktu breakdown bertabrakan dengan event lain. Muat ulang data.",
                        unit.display_sec
                    ),
                    "BREAKDOWN_CHRONOLOGY",
                ));
            }
            let bd_id = Uuid::new_v4().to_string();
            let reason = trim_nonblank(b.and_then(|x| x.reason.as_deref())).unwrap_or_default();
            let pic = trim_nonblank(b.and_then(|x| x.pic.as_deref())).unwrap_or_default();
            let action = trim_nonblank(b.and_then(|x| x.action.as_deref()));
            let remarks = trim_nonblank(entry.remarks.as_deref());
            let ins = sqlx::query(
                "INSERT INTO cas_breakdowns \
                 (id, equipment_id, area_id, started_at, reason, pic, action, remarks, \
                  opened_session_id, opened_by_id, opened_by_name, active_key, version, created_at, updated_at) \
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 1, $13, $13)",
            )
            .bind(&bd_id)
            .bind(&unit.id)
            .bind(area.id)
            .bind(started_at)
            .bind(&reason)
            .bind(&pic)
            .bind(&action)
            .bind(&remarks)
            .bind(&session_id)
            .bind(actor.id)
            .bind(actor.name)
            .bind(&unit.id)
            .bind(now)
            .execute(&mut *tx)
            .await;
            if let Err(e) = ins {
                if is_duplicate(&e, "cas_breakdowns_active_uq") {
                    return Err(AppError::conflict_code(
                        format!(
                            "{} sudah memiliki breakdown aktif. Muat ulang data.",
                            unit.display_sec
                        ),
                        "BREAKDOWN_ACTIVE",
                    ));
                }
                return Err(db_write_err(e));
            }
            breakdown_id = Some(bd_id.clone());
            opened.push(bd_id.clone());
            write_audit(
                &mut tx,
                actor.id,
                actor.name,
                "breakdown.opened",
                "breakdown",
                &bd_id,
                Some(area.id),
                &json!({
                    "sec": unit.display_sec,
                    "startedAt": iso(started_at),
                    "reason": reason,
                    "pic": pic,
                }),
                now,
            )
            .await?;
        }

        rows_to_insert.push(build_reading_insert(
            unit,
            Some(status),
            entry,
            measured_at,
            breakdown_id,
            None,
        ));
    }

    let next_version = existing_meta.as_ref().map(|(_, v)| v + 1).unwrap_or(1);
    if let Some((row_id, _)) = &existing_meta {
        sqlx::query(
            "UPDATE cas_sessions \
             SET status = 'submitted', draft = NULL, current_revision = 1, \
                 version = $1, submitted_at = $2, updated_at = $2 \
             WHERE id = $3",
        )
        .bind(next_version)
        .bind(now)
        .bind(row_id)
        .execute(&mut *tx)
        .await
        .map_err(db_write_err)?;
    } else {
        let ins = sqlx::query(
            "INSERT INTO cas_sessions \
             (id, area_id, business_date, status, owner_id, owner_name, current_revision, \
              version, created_at, updated_at, submitted_at) \
             VALUES ($1, $2, $3, 'submitted', $4, $5, 1, 1, $6, $6, $6)",
        )
        .bind(&session_id)
        .bind(area.id)
        .bind(date)
        .bind(actor.id)
        .bind(actor.name)
        .bind(now)
        .execute(&mut *tx)
        .await;
        if let Err(e) = ins {
            if is_duplicate(&e, "cas_sessions_area_date_uq") {
                return Err(version_conflict());
            }
            return Err(db_write_err(e));
        }
    }

    let (raw_mill, cooling_tower, flow) = line_columns(area, values);
    sqlx::query(
        "INSERT INTO cas_session_revisions \
         (id, session_id, revision, measured_at, submitted_at, submitted_by_id, submitted_by_name, \
          raw_mill, cooling_tower, flow) \
         VALUES ($1, $2, 1, $3, $4, $5, $6, $7, $8, $9)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&session_id)
    .bind(measured_at)
    .bind(now)
    .bind(actor.id)
    .bind(actor.name)
    .bind(&raw_mill)
    .bind(&cooling_tower)
    .bind(flow)
    .execute(&mut *tx)
    .await
    .map_err(db_write_err)?;

    insert_readings_batch(&mut tx, &session_id, 1, &rows_to_insert).await?;

    let minimum = pv_minimum_at(&mut tx, area.id, measured_at).await?;
    let pressure_str = decimal_canonical(pressure);
    let low = minimum.is_some_and(|m| {
        let p_f = parse_cas_number(&pressure_str).unwrap_or(0.0);
        let m_f = parse_cas_number(&decimal_canonical(m)).unwrap_or(0.0);
        classify_pressure_is_low(p_f, m_f)
    });
    write_audit(
        &mut tx,
        actor.id,
        actor.name,
        "inspection.submitted",
        "session",
        &session_id,
        Some(area.id),
        &json!({
            "date": date.format("%Y-%m-%d").to_string(),
            "revision": 1,
            "pressureBar": pressure_str,
            "low": low,
            "opened": opened.len(),
            "solved": solved.len(),
            "carried": carried,
        }),
        now,
    )
    .await?;

    let body = json!({
        "session": {
            "id": session_id,
            "status": "submitted",
            "version": next_version,
        },
        "opened": opened,
        "solved": solved,
        "carried": carried,
    });
    if let Err(e) = insert_idempotency(
        &mut tx,
        actor.id,
        key,
        hash,
        "inspection.submit",
        &session_id,
        201,
        &body,
        now,
    )
    .await
    {
        if is_duplicate(&e, "cas_idempotency_actor_key_uq") {
            return Err(AppError::conflict_code("race", IDEMPOTENCY_RACE_CODE));
        }
        return Err(db_write_err(e));
    }
    tx.commit().await.map_err(db_write_err)?;
    Ok(IdempotentOutcome {
        status: 201,
        body,
        replayed: false,
    })
}

struct StoredReading {
    equipment_id: String,
    kind: String,
    status: Option<String>,
    pressure_bar: Option<Decimal>,
    element_outlet_c: Option<Decimal>,
    output_c: Option<Decimal>,
    running_hours: Option<Decimal>,
    pdp_c: Option<Decimal>,
    inlet_c: Option<Decimal>,
    outlet_c: Option<Decimal>,
    condensate: Option<String>,
    remarks: Option<String>,
    breakdown_id: Option<String>,
    measured_at: DateTime<Utc>,
}

async fn load_revision_values(
    conn: &mut PgConnection,
    session_id: &str,
    revision: i32,
) -> Result<(CasValuesInput, Vec<StoredReading>, DateTime<Utc>), AppError> {
    let rev_row = sqlx::query(
        "SELECT measured_at, raw_mill, cooling_tower, flow \
         FROM cas_session_revisions WHERE session_id = $1 AND revision = $2",
    )
    .bind(session_id)
    .bind(revision)
    .fetch_one(&mut *conn)
    .await
    .map_err(db_write_err)?;
    let rev_measured_at: DateTime<Utc> = rev_row.try_get("measured_at").map_err(db_write_err)?;
    let raw_mill: Option<String> = rev_row.try_get("raw_mill").map_err(db_write_err)?;
    let cooling_tower: Option<String> = rev_row.try_get("cooling_tower").map_err(db_write_err)?;
    let flow: Option<Decimal> = rev_row.try_get("flow").map_err(db_write_err)?;

    let reading_rows = sqlx::query(
        "SELECT equipment_id, kind, status, pressure_bar, element_outlet_c, output_c, \
                running_hours, pdp_c, inlet_c, outlet_c, condensate, remarks, breakdown_id, measured_at \
         FROM cas_readings WHERE session_id = $1 AND revision = $2",
    )
    .bind(session_id)
    .bind(revision)
    .fetch_all(&mut *conn)
    .await
    .map_err(db_write_err)?;

    let mut stored = Vec::with_capacity(reading_rows.len());
    let mut bd_ids: Vec<String> = Vec::new();
    for r in reading_rows {
        let bd: Option<String> = r.try_get("breakdown_id").map_err(db_write_err)?;
        if let Some(ref id) = bd {
            bd_ids.push(id.clone());
        }
        stored.push(StoredReading {
            equipment_id: r.try_get("equipment_id").map_err(db_write_err)?,
            kind: r.try_get("kind").map_err(db_write_err)?,
            status: r.try_get("status").map_err(db_write_err)?,
            pressure_bar: r.try_get("pressure_bar").map_err(db_write_err)?,
            element_outlet_c: r.try_get("element_outlet_c").map_err(db_write_err)?,
            output_c: r.try_get("output_c").map_err(db_write_err)?,
            running_hours: r.try_get("running_hours").map_err(db_write_err)?,
            pdp_c: r.try_get("pdp_c").map_err(db_write_err)?,
            inlet_c: r.try_get("inlet_c").map_err(db_write_err)?,
            outlet_c: r.try_get("outlet_c").map_err(db_write_err)?,
            condensate: r.try_get("condensate").map_err(db_write_err)?,
            remarks: r.try_get("remarks").map_err(db_write_err)?,
            breakdown_id: bd,
            measured_at: r.try_get("measured_at").map_err(db_write_err)?,
        });
    }

    let events_by_id: HashMap<String, EventRow> = if bd_ids.is_empty() {
        HashMap::new()
    } else {
        let ev_rows = sqlx::query(
            "SELECT id, equipment_id, started_at, ended_at, reason, pic, action, \
                    resolution_action, resolved_by, opened_session_id, version \
             FROM cas_breakdowns WHERE id = ANY($1)",
        )
        .bind(&bd_ids)
        .fetch_all(&mut *conn)
        .await
        .map_err(db_write_err)?;
        let mut map = HashMap::with_capacity(ev_rows.len());
        for r in ev_rows {
            let ev = EventRow {
                id: r.try_get("id").map_err(db_write_err)?,
                equipment_id: r.try_get("equipment_id").map_err(db_write_err)?,
                started_at: r.try_get("started_at").map_err(db_write_err)?,
                ended_at: r.try_get("ended_at").map_err(db_write_err)?,
                reason: r.try_get("reason").map_err(db_write_err)?,
                pic: r.try_get("pic").map_err(db_write_err)?,
                action: r.try_get("action").map_err(db_write_err)?,
                resolution_action: r.try_get("resolution_action").map_err(db_write_err)?,
                resolved_by: r.try_get("resolved_by").map_err(db_write_err)?,
                opened_session_id: r.try_get("opened_session_id").map_err(db_write_err)?,
                version: r.try_get("version").map_err(db_write_err)?,
            };
            map.insert(ev.id.clone(), ev);
        }
        map
    };

    let pressure_bar = stored
        .iter()
        .find(|r| r.kind == "vessel")
        .and_then(|r| decimal_opt(r.pressure_bar))
        .unwrap_or_default();
    let line = if raw_mill.is_some() || cooling_tower.is_some() || flow.is_some() {
        Some(CasLineInput {
            raw_mill,
            cooling_tower,
            flow: decimal_opt(flow),
        })
    } else {
        None
    };

    let mut entries = HashMap::new();
    for r in &stored {
        if r.kind == "vessel" {
            continue;
        }
        let ev = r
            .breakdown_id
            .as_deref()
            .and_then(|id| events_by_id.get(id));
        let mut entry = CasEntryInput {
            status: r.status.clone(),
            element_outlet_c: decimal_opt(r.element_outlet_c),
            output_c: decimal_opt(r.output_c),
            running_hours: decimal_opt(r.running_hours),
            pdp_c: decimal_opt(r.pdp_c),
            inlet_c: decimal_opt(r.inlet_c),
            outlet_c: decimal_opt(r.outlet_c),
            condensate: r.condensate.clone(),
            remarks: r.remarks.clone(),
            breakdown: None,
            resolve: None,
            resolution: None,
        };
        if let Some(e) = ev {
            if r.status.as_deref() == Some("breakdown") && e.opened_session_id == session_id {
                entry.breakdown = Some(CasBreakdownInput {
                    reason: Some(e.reason.clone()),
                    pic: Some(e.pic.clone()),
                    action: e.action.clone(),
                    started_at: Some(iso(e.started_at)),
                });
            }
            if r.status.as_deref() != Some("breakdown") {
                entry.resolution = Some(CasResolutionInput {
                    action: e.resolution_action.clone(),
                    resolved_by: e.resolved_by.clone(),
                    resolved_at: iso_opt(e.ended_at),
                });
            }
        }
        entries.insert(r.equipment_id.clone(), entry);
    }

    let values = CasValuesInput {
        pressure_bar: Some(pressure_bar),
        line,
        measured_at: Some(iso(rev_measured_at)),
        entries,
    };
    Ok((values, stored, rev_measured_at))
}

/// `POST /compressed-air/api/sessions/{id}/corrections`
pub async fn correct_inspection(
    pool: &PgPool,
    actor: &CasActor<'_>,
    session_id: &str,
    input: &Value,
    key: Option<&str>,
) -> Result<IdempotentOutcome, AppError> {
    require_cas(actor, "correct")?;
    if !is_uuid(session_id) {
        return Err(AppError::not_found("Sesi tidak ditemukan."));
    }
    let obj = as_strict_object(input, &["expectedVersion", "reason", "values"])?;
    let expected_version = req_pos_i32(obj, "expectedVersion")?;
    let reason = req_trimmed_str(
        obj,
        "reason",
        5,
        500,
        "Alasan koreksi minimal 5 karakter.",
        "reason",
    )?;
    let values_raw = obj
        .get("values")
        .ok_or_else(|| validation_err("Isian values wajib diisi."))?;
    let parsed_values = parse_values(values_raw)?;

    let target_area: Option<String> =
        sqlx::query_scalar("SELECT area_id FROM cas_sessions WHERE id = $1")
            .bind(session_id)
            .fetch_optional(pool)
            .await
            .map_err(db_write_err)?;
    let Some(target_area) = target_area else {
        return Err(AppError::not_found("Sesi tidak ditemukan."));
    };
    if !actor.can_area(&target_area) {
        return Err(AppError::not_found("Sesi tidak ditemukan."));
    }

    let key = validate_idempotency_key(key)?;
    let payload_for_hash = json!({
        "sessionId": session_id,
        "expectedVersion": expected_version,
        "reason": reason,
        "values": values_raw,
    });
    let hash = idempotency_hash("inspection.correct", &payload_for_hash);
    if let Some(replayed) =
        check_idempotency_replay(pool, actor.id, key, "inspection.correct", &hash).await?
    {
        return Ok(replayed);
    }

    let result = correct_inspection_tx(
        pool,
        actor,
        session_id,
        &target_area,
        expected_version,
        &reason,
        &parsed_values,
        key,
        &hash,
    )
    .await;
    match result {
        Ok(outcome) => Ok(outcome),
        Err(err) => {
            resolve_idempotent_race(pool, err, actor.id, key, "inspection.correct", &hash).await
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn correct_inspection_tx(
    pool: &PgPool,
    actor: &CasActor<'_>,
    session_id: &str,
    target_area: &str,
    expected_version: i32,
    reason: &str,
    parsed_values: &CasValuesInput,
    key: &str,
    hash: &str,
) -> Result<IdempotentOutcome, AppError> {
    let mut tx = pool.begin().await.map_err(db_write_err)?;
    lock_cas_areas(&mut tx, &[target_area.to_string()]).await?;
    let now = Utc::now();

    let row = sqlx::query(
        "SELECT id, area_id, business_date, status, current_revision, version, import_batch_id \
         FROM cas_sessions WHERE id = $1 FOR UPDATE",
    )
    .bind(session_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_write_err)?;
    let Some(row) = row else {
        return Err(AppError::not_found("Sesi tidak ditemukan."));
    };
    let area_id: String = row.try_get("area_id").map_err(db_write_err)?;
    if !actor.can_area(&area_id) {
        return Err(AppError::not_found("Sesi tidak ditemukan."));
    }
    let status: String = row.try_get("status").map_err(db_write_err)?;
    let current_revision: Option<i32> = row.try_get("current_revision").map_err(db_write_err)?;
    let Some(cur_rev) = current_revision.filter(|_| status == "submitted") else {
        return Err(AppError::conflict_code(
            "Hanya inspeksi terkirim yang dapat dikoreksi.",
            "CONFLICT",
        ));
    };
    let version: i32 = row.try_get("version").map_err(db_write_err)?;
    if version != expected_version {
        return Err(version_conflict());
    }
    let business_date: NaiveDate = row.try_get("business_date").map_err(db_write_err)?;
    let import_batch_id: Option<String> = row.try_get("import_batch_id").map_err(db_write_err)?;
    let area = cas_area(&area_id).ok_or_else(|| AppError::not_found("Area tidak ditemukan."))?;

    let (before_values, before_readings, rev_measured_at) =
        load_revision_values(&mut tx, session_id, cur_rev).await?;
    let orig_eq_ids: Vec<String> = before_readings
        .iter()
        .map(|r| r.equipment_id.clone())
        .collect();
    let units: Vec<UnitBrief> = if orig_eq_ids.is_empty() {
        Vec::new()
    } else {
        sqlx::query(
            "SELECT id, display_sec, kind FROM cas_equipment \
             WHERE id = ANY($1) ORDER BY sort_order ASC",
        )
        .bind(&orig_eq_ids)
        .fetch_all(&mut *tx)
        .await
        .map_err(db_write_err)?
        .into_iter()
        .map(|r| {
            Ok(UnitBrief {
                id: r.try_get("id")?,
                display_sec: r.try_get("display_sec")?,
                kind: r.try_get("kind")?,
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_write_err)?
    };
    let original_by_eq: HashMap<&str, &StoredReading> = before_readings
        .iter()
        .map(|r| (r.equipment_id.as_str(), r))
        .collect();
    for id in parsed_values.entries.keys() {
        if !original_by_eq.contains_key(id.as_str()) {
            return Err(AppError::bad_request_code(
                "Isian berisi aset di luar revisi yang dikoreksi.",
                "INSPECTION_INVALID",
            ));
        }
    }

    let roster: Vec<RosterItem> = units
        .iter()
        .map(|u| {
            let orig = original_by_eq[u.id.as_str()];
            let active_bd = if orig.status.as_deref() == Some("breakdown") {
                orig.breakdown_id.as_ref().map(|id| ActiveBreakdownRef {
                    id: id.clone(),
                    started_at: String::new(),
                })
            } else {
                None
            };
            RosterItem {
                id: u.id.clone(),
                sec: u.display_sec.clone(),
                kind: u.kind.clone(),
                active_breakdown: active_bd,
            }
        })
        .collect();

    // Strip breakdown/resolution/resolve fields during correction.
    let mut cleaned_entries = HashMap::with_capacity(parsed_values.entries.len());
    for (id, e) in &parsed_values.entries {
        let mut stripped = e.clone();
        stripped.breakdown = None;
        stripped.resolution = None;
        stripped.resolve = None;
        cleaned_entries.insert(id.clone(), stripped);
    }
    let values = CasValuesInput {
        pressure_bar: parsed_values.pressure_bar.clone(),
        line: parsed_values.line.clone(),
        measured_at: None,
        entries: cleaned_entries,
    };

    let default_entry = CasEntryInput::default();
    for item in &roster {
        let entry = values.entries.get(&item.id).unwrap_or(&default_entry);
        if item.active_breakdown.is_none() && entry.status.as_deref() == Some("breakdown") {
            return Err(AppError::bad_request_code(
                format!("{}: koreksi tidak dapat membuka breakdown baru.", item.sec),
                "INSPECTION_INVALID",
            ));
        }
    }
    if !roster.iter().any(|i| i.kind == "vessel")
        && trim_nonblank(values.pressure_bar.as_deref()).is_some()
    {
        return Err(AppError::bad_request_code(
            "Revisi ini tidak memiliki bacaan pressure vessel.",
            "INSPECTION_INVALID",
        ));
    }

    let issues = validate_inspection(
        area.line,
        &roster,
        &values,
        if import_batch_id.is_some() {
            Some(&before_values)
        } else {
            None
        },
    );
    if let Some(first) = issues.first() {
        return Err(AppError::bad_request_code(
            first.message.clone(),
            "INSPECTION_INVALID",
        ));
    }

    let next_revision = cur_rev + 1;
    let next_version = version + 1;
    let pressure = parse_cas_decimal_opt(values.pressure_bar.as_deref());
    let rows_to_insert: Vec<ReadingInsert> = units
        .iter()
        .enumerate()
        .map(|(i, u)| {
            let orig = original_by_eq[u.id.as_str()];
            if u.kind == "vessel" {
                build_reading_insert(u, None, &default_entry, orig.measured_at, None, pressure)
            } else {
                let entry = values.entries.get(&u.id).unwrap_or(&default_entry);
                build_reading_insert(
                    u,
                    effective_status(&roster[i], entry),
                    entry,
                    orig.measured_at,
                    orig.breakdown_id.clone(),
                    None,
                )
            }
        })
        .collect();

    let (raw_mill, cooling_tower, flow) = line_columns(area, &values);
    sqlx::query(
        "INSERT INTO cas_session_revisions \
         (id, session_id, revision, measured_at, submitted_at, submitted_by_id, submitted_by_name, \
          reason, raw_mill, cooling_tower, flow) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(session_id)
    .bind(next_revision)
    .bind(rev_measured_at)
    .bind(now)
    .bind(actor.id)
    .bind(actor.name)
    .bind(reason)
    .bind(&raw_mill)
    .bind(&cooling_tower)
    .bind(flow)
    .execute(&mut *tx)
    .await
    .map_err(db_write_err)?;

    insert_readings_batch(&mut tx, session_id, next_revision, &rows_to_insert).await?;

    sqlx::query(
        "UPDATE cas_sessions SET current_revision = $1, version = $2, updated_at = $3 WHERE id = $4",
    )
    .bind(next_revision)
    .bind(next_version)
    .bind(now)
    .bind(session_id)
    .execute(&mut *tx)
    .await
    .map_err(db_write_err)?;

    let mut after_audit = values.clone();
    after_audit.measured_at = Some(iso(rev_measured_at));
    write_audit(
        &mut tx,
        actor.id,
        actor.name,
        "inspection.corrected",
        "session",
        session_id,
        Some(&area_id),
        &json!({
            "date": business_date.format("%Y-%m-%d").to_string(),
            "revision": next_revision,
            "reason": reason,
            "before": before_values,
            "after": after_audit,
        }),
        now,
    )
    .await?;

    let body = json!({
        "session": {
            "id": session_id,
            "status": "submitted",
            "version": next_version,
            "revision": next_revision,
        },
    });
    if let Err(e) = insert_idempotency(
        &mut tx,
        actor.id,
        key,
        hash,
        "inspection.correct",
        session_id,
        201,
        &body,
        now,
    )
    .await
    {
        if is_duplicate(&e, "cas_idempotency_actor_key_uq") {
            return Err(AppError::conflict_code("race", IDEMPOTENCY_RACE_CODE));
        }
        return Err(db_write_err(e));
    }
    tx.commit().await.map_err(db_write_err)?;
    Ok(IdempotentOutcome {
        status: 201,
        body,
        replayed: false,
    })
}

/// `POST /compressed-air/api/breakdowns/{id}/updates`
pub async fn add_breakdown_update(
    pool: &PgPool,
    actor: &CasActor<'_>,
    breakdown_id: &str,
    input: &Value,
    key: Option<&str>,
) -> Result<IdempotentOutcome, AppError> {
    require_cas(actor, "progress")?;
    if !is_uuid(breakdown_id) {
        return Err(AppError::not_found("Breakdown tidak ditemukan."));
    }
    let area_id: Option<String> =
        sqlx::query_scalar("SELECT area_id FROM cas_breakdowns WHERE id = $1")
            .bind(breakdown_id)
            .fetch_optional(pool)
            .await
            .map_err(db_write_err)?;
    let Some(area_id) = area_id.filter(|a| actor.can_area(a)) else {
        return Err(AppError::not_found("Breakdown tidak ditemukan."));
    };

    let obj = as_strict_object(input, &["note", "pic"])?;
    let note = req_trimmed_str(
        obj,
        "note",
        3,
        1000,
        "Catatan progres minimal 3 karakter.",
        "note",
    )?;
    let pic = opt_trimmed_str(obj, "pic", 100, "pic")?;

    let key = validate_idempotency_key(key)?;
    let payload_for_hash = json!({
        "id": breakdown_id,
        "note": note,
        "pic": pic,
    });
    let hash = idempotency_hash("breakdown.progress", &payload_for_hash);
    if let Some(replayed) =
        check_idempotency_replay(pool, actor.id, key, "breakdown.progress", &hash).await?
    {
        return Ok(replayed);
    }

    let result = add_breakdown_update_tx(
        pool,
        actor,
        breakdown_id,
        &area_id,
        &note,
        pic.as_deref(),
        key,
        &hash,
    )
    .await;
    match result {
        Ok(outcome) => Ok(outcome),
        Err(err) => {
            resolve_idempotent_race(pool, err, actor.id, key, "breakdown.progress", &hash).await
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn add_breakdown_update_tx(
    pool: &PgPool,
    actor: &CasActor<'_>,
    breakdown_id: &str,
    area_id: &str,
    note: &str,
    pic: Option<&str>,
    key: &str,
    hash: &str,
) -> Result<IdempotentOutcome, AppError> {
    let mut tx = pool.begin().await.map_err(db_write_err)?;
    lock_cas_areas(&mut tx, &[area_id.to_string()]).await?;
    let locked =
        sqlx::query("SELECT id, area_id, ended_at FROM cas_breakdowns WHERE id = $1 FOR UPDATE")
            .bind(breakdown_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db_write_err)?;
    let Some(locked) = locked else {
        return Err(AppError::conflict_code(
            "Breakdown sudah Solved; progres tidak dapat ditambahkan.",
            "BREAKDOWN_SOLVED",
        ));
    };
    let ended_at: Option<DateTime<Utc>> = locked.try_get("ended_at").map_err(db_write_err)?;
    if ended_at.is_some() {
        return Err(AppError::conflict_code(
            "Breakdown sudah Solved; progres tidak dapat ditambahkan.",
            "BREAKDOWN_SOLVED",
        ));
    }

    let now = Utc::now();
    let update_id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO cas_breakdown_updates (id, breakdown_id, note, pic, actor_id, actor_name, created_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(&update_id)
    .bind(breakdown_id)
    .bind(note)
    .bind(pic)
    .bind(actor.id)
    .bind(actor.name)
    .bind(now)
    .execute(&mut *tx)
    .await
    .map_err(db_write_err)?;

    write_audit(
        &mut tx,
        actor.id,
        actor.name,
        "breakdown.progress",
        "breakdown",
        breakdown_id,
        Some(area_id),
        &json!({ "note": note, "pic": pic }),
        now,
    )
    .await?;

    let body = json!({
        "update": {
            "id": update_id,
            "note": note,
            "pic": pic,
            "actorName": actor.name,
            "createdAt": iso(now),
        }
    });
    if let Err(e) = insert_idempotency(
        &mut tx,
        actor.id,
        key,
        hash,
        "breakdown.progress",
        &update_id,
        201,
        &body,
        now,
    )
    .await
    {
        if is_duplicate(&e, "cas_idempotency_actor_key_uq") {
            return Err(AppError::conflict_code("race", IDEMPOTENCY_RACE_CODE));
        }
        return Err(db_write_err(e));
    }
    tx.commit().await.map_err(db_write_err)?;
    Ok(IdempotentOutcome {
        status: 201,
        body,
        replayed: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_roster() -> Vec<RosterItem> {
        vec![
            RosterItem {
                id: "pv-1".to_string(),
                sec: "D31-PV1".to_string(),
                kind: "vessel".to_string(),
                active_breakdown: None,
            },
            RosterItem {
                id: "cx-1".to_string(),
                sec: "D31-CX1".to_string(),
                kind: "compressor".to_string(),
                active_breakdown: None,
            },
            RosterItem {
                id: "ay-1".to_string(),
                sec: "D31-AY1".to_string(),
                kind: "dryer".to_string(),
                active_breakdown: None,
            },
        ]
    }

    #[test]
    fn validate_inspection_requires_operating_fields_and_line() {
        let roster = sample_roster();
        let values = CasValuesInput {
            pressure_bar: Some("7.0".to_string()),
            line: Some(CasLineInput {
                raw_mill: Some("run".to_string()),
                cooling_tower: Some("run".to_string()),
                flow: Some("120".to_string()),
            }),
            measured_at: None,
            entries: HashMap::from([
                (
                    "cx-1".to_string(),
                    CasEntryInput {
                        status: Some("load".to_string()),
                        element_outlet_c: Some("80".to_string()),
                        output_c: Some("40".to_string()),
                        running_hours: Some("1000".to_string()),
                        condensate: Some("normal".to_string()),
                        ..Default::default()
                    },
                ),
                (
                    "ay-1".to_string(),
                    CasEntryInput {
                        status: Some("no-load".to_string()),
                        condensate: Some("na".to_string()),
                        ..Default::default()
                    },
                ),
            ]),
        };
        assert!(validate_inspection(Some(1), &roster, &values, None).is_empty());

        let missing_line = CasValuesInput {
            line: None,
            ..values.clone()
        };
        let issues = validate_inspection(Some(1), &roster, &missing_line, None);
        assert_eq!(issues.len(), 3);
    }

    #[test]
    fn validate_inspection_carry_forward_and_resolve() {
        let mut roster = sample_roster();
        roster[1].active_breakdown = Some(ActiveBreakdownRef {
            id: "bd-1".to_string(),
            started_at: "2026-12-20T01:00:00.000Z".to_string(),
        });
        let values = CasValuesInput {
            pressure_bar: Some("7.0".to_string()),
            line: None,
            measured_at: None,
            entries: HashMap::from([(
                "ay-1".to_string(),
                CasEntryInput {
                    status: Some("no-load".to_string()),
                    condensate: Some("na".to_string()),
                    ..Default::default()
                },
            )]),
        };
        // Carry-forward without resolve passes without readings.
        assert!(validate_inspection(None, &roster, &values, None).is_empty());
        assert_eq!(
            effective_status(&roster[1], &CasEntryInput::default()),
            Some("breakdown")
        );

        // Resolving requires action, resolvedBy, resolvedAt, and non-breakdown new status.
        let mut resolving = values;
        resolving.entries.insert(
            "cx-1".to_string(),
            CasEntryInput {
                resolve: Some(true),
                status: Some("breakdown".to_string()),
                ..Default::default()
            },
        );
        let issues = validate_inspection(None, &roster, &resolving, None);
        assert!(
            issues
                .iter()
                .any(|i| i.field == "entries.cx-1.resolution.action")
        );
        assert!(issues.iter().any(|i| i.field == "entries.cx-1.status"));
    }

    #[test]
    fn validate_inspection_respects_original_import_gaps() {
        let roster = sample_roster();
        let orig = CasValuesInput {
            pressure_bar: Some("7.0".to_string()),
            line: None,
            measured_at: None,
            entries: HashMap::from([
                (
                    "cx-1".to_string(),
                    CasEntryInput {
                        status: Some("load".to_string()),
                        element_outlet_c: Some("80".to_string()),
                        output_c: None, // blank gap in original import
                        running_hours: Some("1000".to_string()),
                        condensate: Some("normal".to_string()),
                        ..Default::default()
                    },
                ),
                (
                    "ay-1".to_string(),
                    CasEntryInput {
                        status: Some("no-load".to_string()),
                        condensate: Some("na".to_string()),
                        ..Default::default()
                    },
                ),
            ]),
        };
        assert!(!validate_inspection(None, &roster, &orig, None).is_empty());
        assert!(validate_inspection(None, &roster, &orig, Some(&orig)).is_empty());
    }
}
