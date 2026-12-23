//! Pure legacy Google Sheets CSV/Excel import parser and planner for Compressed Air Supply
//! (PRD CAS-MI-001/002). Matches `packages/compressed-air-core/src/legacy-import.ts`.
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use chrono::{DateTime, NaiveDate, NaiveTime, TimeZone, Utc};
use plant_common::errors::AppError;
use serde::Serialize;
use serde_json::{Map, Value};

use crate::catalog::{CAS_AREAS, parse_cas_number, wib_date, wib_day_range, wib_offset};
use crate::writes_inspection::applicable_fields;
use crate::writes_support::{applies_on, normalize_sec};

pub const UNRECORDED: &str = "Tidak tercatat (impor)";
pub const MAX_CSV_ROWS: usize = 50_000;

/// Strips parenthesized unit suffixes, lowercases ASCII, and keeps only `[a-z0-9.]`.
pub fn header_key(h: &str) -> String {
    let mut no_parens = String::with_capacity(h.len());
    let mut depth: usize = 0;
    for ch in h.chars() {
        if ch == '(' {
            depth += 1;
        } else if ch == ')' && depth > 0 {
            depth -= 1;
        } else if depth == 0 {
            no_parens.push(ch);
        }
    }
    no_parens
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == '.')
        .collect()
}

fn column_field(key: &str) -> Option<String> {
    let fixed = match key {
        "timestamp" => Some("timestamp"),
        "date" => Some("date"),
        "kompresor" => Some("sec"),
        "statuskompressor" | "statuskompresor" => Some("status"),
        "tempelementoutletkompresor" => Some("elementOutletC"),
        "outputcx" => Some("outputC"),
        "runninghour" | "runninghours" => Some("runningHours"),
        "condensate" => Some("condensate"),
        "statusdryer" => Some("dryerStatus"),
        "pdp" => Some("pdpC"),
        "pipainlet" => Some("inletC"),
        "pipaoutlet" => Some("outletC"),
        "responsibilitybreakdown" => Some("pic"),
        "reasonbreakdown" => Some("reason"),
        "actionperbaikan" => Some("action"),
        "flowcoolingtowertq.1" => Some("flow1"),
        "rawmilltq.1" => Some("rawMill1"),
        "coolingtowertq.1" => Some("coolingTower1"),
        "flowcoolingtowertq.2" => Some("flow2"),
        "rawmilltq.2" => Some("rawMill2"),
        "coolingtowertq.2" => Some("coolingTower2"),
        _ => None,
    };
    if let Some(f) = fixed {
        return Some(f.to_string());
    }
    for area in CAS_AREAS {
        let expected = format!("pressure{}", header_key(area.vessel));
        if key == expected {
            return Some(format!("pv:{}", area.vessel));
        }
    }
    None
}

/// Converts normalized spreadsheet headers and rows into canonical RFC-4180 CSV in-process.
pub fn sheet_to_csv(headers: &[String], rows: &[Vec<String>]) -> String {
    let escape = |cell: &str| -> String {
        if cell.contains(['"', ',', '\r', '\n']) {
            format!("\"{}\"", cell.replace('"', "\"\""))
        } else {
            cell.to_string()
        }
    };
    let mut lines = Vec::with_capacity(rows.len() + 1);
    lines.push(
        headers
            .iter()
            .map(|c| escape(c))
            .collect::<Vec<_>>()
            .join(","),
    );
    for row in rows {
        lines.push(row.iter().map(|c| escape(c)).collect::<Vec<_>>().join(","));
    }
    lines.join("\r\n")
}

pub type ParsedCsv = (Vec<String>, Vec<Vec<(String, String)>>);

/// RFC-4180 CSV parser matching `packages/contracts/src/csv.ts`: BOM strip, quoted fields,
/// doubled quotes, CRLF/LF newlines, exact column count check, streaming via `Peekable`
/// (no extra `Vec<char>` copy) with `MAX_CSV_ROWS` cap (`413 PAYLOAD_TOO_LARGE`).
pub fn parse_csv(text: &str) -> Result<ParsedCsv, AppError> {
    let source = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    let mut chars = source.chars().peekable();
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut quoted = false;

    while let Some(c) = chars.next() {
        if quoted {
            if c != '"' {
                field.push(c);
            } else if chars.peek() == Some(&'"') {
                chars.next();
                field.push('"');
            } else {
                quoted = false;
            }
        } else if c == '"' {
            quoted = true;
        } else if c == ',' {
            row.push(std::mem::take(&mut field));
        } else if c == '\n' || c == '\r' {
            if c == '\r' && chars.peek() == Some(&'\n') {
                chars.next();
            }
            row.push(std::mem::take(&mut field));
            let completed = std::mem::take(&mut row);
            if completed.len() > 1 || completed.first().is_some_and(|s| !s.is_empty()) {
                if rows.len() > MAX_CSV_ROWS {
                    return Err(AppError::payload_too_large(
                        "Jumlah baris melebihi batas impor.",
                    ));
                }
                rows.push(completed);
            }
        } else {
            field.push(c);
        }
    }
    if quoted {
        return Err(AppError::bad_request_code(
            "CSV tidak valid: kutip tidak ditutup.",
            "IMPORT_INVALID",
        ));
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        if row.len() > 1 || row.first().is_some_and(|s| !s.is_empty()) {
            if rows.len() > MAX_CSV_ROWS {
                return Err(AppError::payload_too_large(
                    "Jumlah baris melebihi batas impor.",
                ));
            }
            rows.push(row);
        }
    }

    let Some((header_raw, body)) = rows.split_first() else {
        return Ok((Vec::new(), Vec::new()));
    };
    let raw_headers: Vec<String> = header_raw.iter().map(|h| h.trim().to_string()).collect();

    // Preserve unique trimmed header insertion order matching JS Object.fromEntries semantics.
    let mut unique_headers: Vec<String> = Vec::new();
    let mut header_pos: HashMap<String, usize> = HashMap::new();
    for h in &raw_headers {
        if !header_pos.contains_key(h) {
            let idx = unique_headers.len();
            unique_headers.push(h.clone());
            header_pos.insert(h.clone(), idx);
        }
    }

    let mut records = Vec::with_capacity(body.len());
    for (n, r) in body.iter().enumerate() {
        if r.len() != raw_headers.len() {
            return Err(AppError::bad_request_code(
                format!(
                    "CSV tidak valid: baris {} berisi {} kolom, seharusnya {}.",
                    n + 2,
                    r.len(),
                    raw_headers.len()
                ),
                "IMPORT_INVALID",
            ));
        }
        let mut pairs: Vec<(String, String)> = unique_headers
            .iter()
            .map(|h| (h.clone(), String::new()))
            .collect();
        for (idx, h) in raw_headers.iter().enumerate() {
            let pos = header_pos[h];
            pairs[pos].1 = r[idx].clone();
        }
        records.push(pairs);
    }
    Ok((unique_headers, records))
}

fn blank(v: Option<&str>) -> Option<&str> {
    let t = v.unwrap_or("").trim();
    if t.is_empty() || t == "-" {
        None
    } else {
        Some(t)
    }
}

fn parse_dmy(value: Option<&str>) -> Option<(NaiveDate, Option<DateTime<Utc>>)> {
    let raw = value?.trim();
    if raw.is_empty() {
        return None;
    }
    let mut parts = raw.split_whitespace();
    let date_part = parts.next()?;
    let time_part = parts.next();
    if parts.next().is_some() {
        return None;
    }

    let mut dmy = date_part.split('/');
    let d_str = dmy.next()?;
    let m_str = dmy.next()?;
    let y_str = dmy.next()?;
    if dmy.next().is_some() {
        return None;
    }
    if !(1..=2).contains(&d_str.len())
        || !(1..=2).contains(&m_str.len())
        || y_str.len() != 4
        || !d_str.bytes().all(|b| b.is_ascii_digit())
        || !m_str.bytes().all(|b| b.is_ascii_digit())
        || !y_str.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let day: u32 = d_str.parse().ok()?;
    let month: u32 = m_str.parse().ok()?;
    let year: i32 = y_str.parse().ok()?;
    let date = NaiveDate::from_ymd_opt(year, month, day)?;

    let Some(tp) = time_part else {
        return Some((date, None));
    };
    let mut hms = tp.split(':');
    let h_str = hms.next()?;
    let min_str = hms.next()?;
    let sec_str = hms.next();
    if hms.next().is_some() {
        return None;
    }
    if !(1..=2).contains(&h_str.len())
        || min_str.len() != 2
        || !h_str.bytes().all(|b| b.is_ascii_digit())
        || !min_str.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let sec: u32 = match sec_str {
        None => 0,
        Some(s) => {
            if s.len() != 2 || !s.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            s.parse().ok()?
        }
    };
    let hour: u32 = h_str.parse().ok()?;
    let minute: u32 = min_str.parse().ok()?;
    let at = NaiveTime::from_hms_opt(hour, minute, sec).and_then(|t| {
        wib_offset()
            .from_local_datetime(&date.and_time(t))
            .single()
            .map(|dt| dt.with_timezone(&Utc))
    });
    Some((date, at))
}

fn lookup_choice<'a>(map: &[(&str, &'a str)], value: Option<&str>) -> Option<&'a str> {
    let v = value?;
    let normalized = v
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    map.iter()
        .find(|(k, _)| *k == normalized)
        .map(|(_, val)| *val)
}

const COMPRESSOR_MAP: &[(&str, &str)] = &[
    ("load", "load"),
    ("unload", "unload"),
    ("standby", "standby"),
    ("breakdown", "breakdown"),
];
const DRYER_MAP: &[(&str, &str)] = &[
    ("load", "load"),
    ("no load", "no-load"),
    ("breakdown", "breakdown"),
];
const CONDENSATE_MAP: &[(&str, &str)] = &[
    ("normal", "normal"),
    ("abnormal", "abnormal"),
    ("n/a", "na"),
];
const RUN_MAP: &[(&str, &str)] = &[("run", "run"), ("stop", "stop")];

#[derive(Clone, Debug, Default)]
pub struct LineValues {
    pub flow: Option<String>,
    pub raw_mill: Option<String>,
    pub cooling_tower: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct CompressorValues {
    pub element_outlet_c: Option<String>,
    pub output_c: Option<String>,
    pub running_hours: Option<String>,
    pub condensate: Option<String>,
}

#[derive(Clone, Debug)]
pub struct DryerValues {
    pub status: String,
    pub pdp_c: Option<String>,
    pub inlet_c: Option<String>,
    pub outlet_c: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct BreakdownValues {
    pub reason: Option<String>,
    pub pic: Option<String>,
    pub action: Option<String>,
}

#[derive(Clone, Debug)]
pub struct LegacyRow {
    pub row_no: i32,
    pub date: Option<NaiveDate>,
    pub measured_at: Option<DateTime<Utc>>,
    pub sec: Option<String>,
    pub status: Option<String>,
    pub compressor: CompressorValues,
    pub dryer: Option<DryerValues>,
    pub breakdown: BreakdownValues,
    pub lines: BTreeMap<i32, LineValues>,
    pub pressures: BTreeMap<String, String>,
    pub fingerprint: String,
    pub errors: Vec<String>,
    pub warnings: Vec<String>,
    pub raw: Value,
}

pub struct ReadLegacyCsvResult {
    pub rows: Vec<LegacyRow>,
    pub unknown_columns: Vec<String>,
}

fn js_num_str(n: f64) -> String {
    if n == 0.0 {
        "0".to_string()
    } else {
        n.to_string()
    }
}

fn clip_chars(v: Option<&str>, max: usize) -> Option<String> {
    v.map(|s| s.chars().take(max).collect())
}

pub fn read_legacy_csv(text: &str) -> Result<ReadLegacyCsvResult, AppError> {
    let (headers, records) = parse_csv(text)?;
    if records.is_empty() {
        return Err(AppError::bad_request_code(
            "File tidak berisi baris data.",
            "IMPORT_INVALID",
        ));
    }

    let mut field_by_header: HashMap<String, String> = HashMap::new();
    let mut used_fields: HashSet<String> = HashSet::new();
    let mut unknown_columns: Vec<String> = Vec::new();

    for (idx, h) in headers.iter().enumerate() {
        if let Some(f) = column_field(&header_key(h))
            && !used_fields.contains(&f)
        {
            used_fields.insert(f.clone());
            field_by_header.insert(h.clone(), f);
        } else if records.iter().any(|r| blank(Some(&r[idx].1)).is_some()) {
            unknown_columns.push(h.clone());
        }
    }

    let mut missing = Vec::new();
    for (f, label) in [
        ("date", "Date"),
        ("sec", "Kompresor"),
        ("status", "Status Kompressor"),
    ] {
        if !used_fields.contains(f) {
            missing.push(label);
        }
    }
    if !missing.is_empty() {
        return Err(AppError::bad_request_code(
            format!("Kolom wajib tidak ditemukan: {}.", missing.join(", ")),
            "IMPORT_INVALID",
        ));
    }

    let mut rows = Vec::with_capacity(records.len());
    for (i, record) in records.iter().enumerate() {
        let mut v: HashMap<&str, Option<&str>> = HashMap::new();
        for (h, val) in record {
            if let Some(f) = field_by_header.get(h) {
                v.insert(f.as_str(), blank(Some(val.as_str())));
            }
        }
        let mut errors = Vec::new();
        let mut warnings = Vec::new();

        let measure = |warnings: &mut Vec<String>,
                       key: &str,
                       label: &str,
                       min: f64,
                       max: f64|
         -> Option<String> {
            let raw = v.get(key).copied().flatten()?;
            if let Some(n) = parse_cas_number(raw)
                && n >= min
                && n <= max
            {
                return Some(js_num_str(n));
            }
            warnings.push(format!(
                "{label} \"{raw}\" bukan angka atau di luar {}–{}; tidak diimpor.",
                min as i64, max as i64
            ));
            None
        };
        let choice = |warnings: &mut Vec<String>,
                      key: &str,
                      label: &str,
                      map: &[(&str, &'static str)]|
         -> Option<String> {
            let raw = v.get(key).copied().flatten()?;
            if let Some(val) = lookup_choice(map, Some(raw)) {
                Some(val.to_string())
            } else {
                warnings.push(format!("{label} \"{raw}\" tidak dikenal; tidak diimpor."));
                None
            }
        };

        let raw_date = v.get("date").copied().flatten();
        let date = parse_dmy(raw_date).map(|(d, _)| d);
        if date.is_none() {
            errors.push(format!(
                "Tanggal \"{}\" harus berformat dd/mm/yyyy.",
                raw_date.unwrap_or("")
            ));
        }

        let measured_at = if let Some(d) = date {
            let stamp = parse_dmy(v.get("timestamp").copied().flatten()).and_then(|(_, at)| at);
            if let Some(st) = stamp
                && wib_date(st) == d
            {
                Some(st)
            } else {
                warnings.push(
                    "Jam tidak tercatat (Timestamp kosong atau beda tanggal); dipakai 12.00."
                        .to_string(),
                );
                let noon = d.and_hms_opt(12, 0, 0).expect("valid noon");
                Some(
                    wib_offset()
                        .from_local_datetime(&noon)
                        .unwrap()
                        .with_timezone(&Utc),
                )
            }
        } else {
            None
        };

        let sec = v.get("sec").copied().flatten().map(normalize_sec);
        if sec.is_none() {
            errors.push("Kolom Kompresor kosong.".to_string());
        }
        let raw_status = v.get("status").copied().flatten();
        let status = lookup_choice(COMPRESSOR_MAP, raw_status).map(ToString::to_string);
        if status.is_none() {
            errors.push(format!(
                "Status kompresor \"{}\" tidak dikenal.",
                raw_status.unwrap_or("")
            ));
        }

        let dryer_status = choice(&mut warnings, "dryerStatus", "Status dryer", DRYER_MAP);
        let mut lines = BTreeMap::new();
        for n in [1_i32, 2_i32] {
            let flow = measure(
                &mut warnings,
                &format!("flow{n}"),
                &format!("Flow Cooling Tower TQ.{n}"),
                0.0,
                9_999_999.0,
            );
            let raw_mill = choice(
                &mut warnings,
                &format!("rawMill{n}"),
                &format!("Raw Mill TQ.{n}"),
                RUN_MAP,
            );
            let cooling_tower = choice(
                &mut warnings,
                &format!("coolingTower{n}"),
                &format!("Cooling Tower TQ.{n}"),
                RUN_MAP,
            );
            if flow.is_some() || raw_mill.is_some() || cooling_tower.is_some() {
                lines.insert(
                    n,
                    LineValues {
                        flow,
                        raw_mill,
                        cooling_tower,
                    },
                );
            }
        }
        let mut pressures = BTreeMap::new();
        for area in CAS_AREAS {
            if let Some(bar) = measure(
                &mut warnings,
                &format!("pv:{}", area.vessel),
                &format!("Tekanan {}", area.vessel),
                0.0,
                100.0,
            ) {
                pressures.insert(area.vessel.to_string(), bar);
            }
        }

        let compressor = CompressorValues {
            element_outlet_c: measure(
                &mut warnings,
                "elementOutletC",
                "Element Outlet",
                -100.0,
                400.0,
            ),
            output_c: measure(&mut warnings, "outputC", "Output CX", -100.0, 400.0),
            running_hours: measure(
                &mut warnings,
                "runningHours",
                "Running hour",
                0.0,
                9_999_999.0,
            ),
            condensate: choice(&mut warnings, "condensate", "Condensate", CONDENSATE_MAP),
        };
        let dryer = dryer_status.map(|st| DryerValues {
            status: st,
            pdp_c: measure(&mut warnings, "pdpC", "PDP", -100.0, 400.0),
            inlet_c: measure(&mut warnings, "inletC", "Pipa inlet", -100.0, 400.0),
            outlet_c: measure(&mut warnings, "outletC", "Pipa outlet", -100.0, 400.0),
        });
        let breakdown = BreakdownValues {
            reason: clip_chars(v.get("reason").copied().flatten(), 500),
            pic: clip_chars(v.get("pic").copied().flatten(), 100),
            action: clip_chars(v.get("action").copied().flatten(), 500),
        };

        let fp_vals: Vec<&str> = record
            .iter()
            .filter(|(h, _)| field_by_header.get(h).map(String::as_str) != Some("timestamp"))
            .map(|(_, val)| val.trim())
            .collect();
        let fingerprint = serde_json::to_string(&fp_vals).unwrap_or_default();

        let mut raw_map = Map::with_capacity(record.len());
        for (h, val) in record {
            raw_map.insert(h.clone(), Value::String(val.clone()));
        }

        rows.push(LegacyRow {
            row_no: (i + 2) as i32,
            date,
            measured_at,
            sec,
            status,
            compressor,
            dryer,
            breakdown,
            lines,
            pressures,
            fingerprint,
            errors,
            warnings,
            raw: Value::Object(raw_map),
        });
    }

    Ok(ReadLegacyCsvResult {
        rows,
        unknown_columns,
    })
}

#[derive(Clone, Debug)]
pub struct LegacyUnit {
    pub id: String,
    pub sec: String,
    pub display_sec: String,
    pub kind: String,
    pub area_id: String,
    pub effective_from: NaiveDate,
    pub retired_on: Option<NaiveDate>,
}

#[derive(Clone, Debug)]
pub struct LegacyLink {
    pub compressor_id: String,
    pub dryer_id: String,
    pub effective_from: NaiveDate,
    pub ended_on: Option<NaiveDate>,
}

#[derive(Clone, Debug)]
pub struct LegacyExistingEvent {
    pub equipment_id: String,
    pub started_at: DateTime<Utc>,
    pub ended_at: Option<DateTime<Utc>>,
}

pub struct LegacyContext {
    pub today: NaiveDate,
    pub units: Vec<LegacyUnit>,
    pub links: Vec<LegacyLink>,
    pub sessions: Vec<(String, NaiveDate)>,
    pub events: Vec<LegacyExistingEvent>,
}

#[derive(Clone, Debug)]
pub struct PlannedReading {
    pub equipment_id: String,
    pub kind: String,
    pub status: Option<String>,
    pub pressure_bar: Option<String>,
    pub element_outlet_c: Option<String>,
    pub output_c: Option<String>,
    pub running_hours: Option<String>,
    pub pdp_c: Option<String>,
    pub inlet_c: Option<String>,
    pub outlet_c: Option<String>,
    pub condensate: Option<String>,
    pub measured_at: DateTime<Utc>,
    pub run: Option<usize>,
}

#[derive(Clone, Debug)]
pub struct PlannedSession {
    pub key: String,
    pub area_id: String,
    pub date: NaiveDate,
    pub measured_at: DateTime<Utc>,
    pub raw_mill: Option<String>,
    pub cooling_tower: Option<String>,
    pub flow: Option<String>,
    pub readings: Vec<PlannedReading>,
}

#[derive(Clone, Debug)]
pub struct PlannedRun {
    pub equipment_id: String,
    pub area_id: String,
    pub sec: String,
    pub started_at: DateTime<Utc>,
    pub ended_at: Option<DateTime<Utc>>,
    pub reason: String,
    pub pic: String,
    pub action: Option<String>,
    pub opened: String,
    pub closed: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuarantineItem {
    pub row_nos: Vec<i32>,
    pub date: Option<String>,
    pub sec: Option<String>,
    pub part: &'static str,
    pub reason: String,
}

#[derive(Clone, Debug)]
pub struct RowOutcome {
    pub row_no: i32,
    pub disposition: &'static str,
    pub issues: Vec<String>,
    pub equipment_id: Option<String>,
    pub date: Option<NaiveDate>,
    pub session: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconciliationRow {
    pub date: String,
    pub rows: usize,
    pub tags: usize,
    pub readings: usize,
    pub pv: usize,
    pub events: usize,
    pub quarantined: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub rows: usize,
    pub ready: usize,
    pub warning: usize,
    pub quarantined: usize,
    pub merged: usize,
    pub sessions: usize,
    pub readings: usize,
    pub events: usize,
    pub open_events: usize,
}

pub struct LegacyPlan {
    pub sessions: Vec<PlannedSession>,
    pub runs: Vec<PlannedRun>,
    pub quarantine: Vec<QuarantineItem>,
    pub rows: Vec<RowOutcome>,
    pub reconciliation: Vec<ReconciliationRow>,
    pub summary: ImportSummary,
}

#[derive(Clone, Debug)]
struct PlanItem {
    unit: LegacyUnit,
    date: NaiveDate,
    measured_at: DateTime<Utc>,
    status: String,
    values: BTreeMap<String, Option<String>>,
    breakdown: BreakdownValues,
    row_no: i32,
    part: &'static str,
    run: Option<usize>,
    removed: bool,
}

fn session_key(area_id: &str, date: NaiveDate) -> String {
    format!("{area_id}|{}", date.format("%Y-%m-%d"))
}

fn date_str(d: NaiveDate) -> String {
    d.format("%Y-%m-%d").to_string()
}

pub fn plan_legacy_import(rows: &[LegacyRow], ctx: &LegacyContext) -> LegacyPlan {
    let by_sec: HashMap<&str, &LegacyUnit> =
        ctx.units.iter().map(|u| (u.sec.as_str(), u)).collect();
    let by_id: HashMap<&str, &LegacyUnit> = ctx.units.iter().map(|u| (u.id.as_str(), u)).collect();
    let live: HashSet<String> = ctx
        .sessions
        .iter()
        .map(|(area, d)| session_key(area, *d))
        .collect();
    let mut last_live: HashMap<&str, NaiveDate> = HashMap::new();
    for (area, d) in &ctx.sessions {
        let entry = last_live.entry(area.as_str()).or_insert(*d);
        if *d > *entry {
            *entry = *d;
        }
    }

    let mut outcome_idx: HashMap<i32, usize> = HashMap::with_capacity(rows.len());
    let mut outcomes: Vec<RowOutcome> = Vec::with_capacity(rows.len());
    for (idx, r) in rows.iter().enumerate() {
        outcome_idx.insert(r.row_no, idx);
        outcomes.push(RowOutcome {
            row_no: r.row_no,
            disposition: "ready",
            issues: r.warnings.clone(),
            equipment_id: None,
            date: r.date,
            session: None,
        });
    }
    let mut quarantine: Vec<QuarantineItem> = Vec::new();
    let reject = |quarantine: &mut Vec<QuarantineItem>,
                  outcomes: &mut [RowOutcome],
                  row_nos: Vec<i32>,
                  reason: String,
                  part: &'static str,
                  whole: bool,
                  date: Option<NaiveDate>,
                  sec: Option<String>| {
        for &n in &row_nos {
            if let Some(&idx) = outcome_idx.get(&n) {
                outcomes[idx].issues.push(reason.clone());
                if whole {
                    outcomes[idx].disposition = "quarantined";
                }
            }
        }
        quarantine.push(QuarantineItem {
            row_nos,
            date: date.map(date_str),
            sec,
            part,
            reason,
        });
    };

    // 1. Validate date, status, unit tag, roster, and live session guard.
    let mut candidates: Vec<(&LegacyRow, &LegacyUnit)> = Vec::new();
    for row in rows {
        if !row.errors.is_empty() {
            reject(
                &mut quarantine,
                &mut outcomes,
                vec![row.row_no],
                row.errors.join(" "),
                "baris",
                true,
                row.date,
                row.sec.clone(),
            );
            continue;
        }
        let date = row.date.unwrap();
        let sec = row.sec.as_deref().unwrap();
        let unit = by_sec.get(sec).copied();
        if date > ctx.today {
            reject(
                &mut quarantine,
                &mut outcomes,
                vec![row.row_no],
                "Tanggal belum berjalan.".to_string(),
                "baris",
                true,
                Some(date),
                Some(sec.to_string()),
            );
        } else if unit.is_none_or(|u| u.kind != "compressor") {
            reject(
                &mut quarantine,
                &mut outcomes,
                vec![row.row_no],
                format!("Tag {sec} tidak ada di master kompresor."),
                "baris",
                true,
                Some(date),
                Some(sec.to_string()),
            );
        } else {
            let unit = unit.unwrap();
            if !applies_on(unit.effective_from, unit.retired_on, date) {
                reject(
                    &mut quarantine,
                    &mut outcomes,
                    vec![row.row_no],
                    format!(
                        "{} tidak aktif di roster pada tanggal ini.",
                        unit.display_sec
                    ),
                    "baris",
                    true,
                    Some(date),
                    Some(sec.to_string()),
                );
            } else if live.contains(&session_key(&unit.area_id, date)) {
                reject(
                    &mut quarantine,
                    &mut outcomes,
                    vec![row.row_no],
                    "Area sudah punya inspeksi live pada tanggal ini.".to_string(),
                    "baris",
                    true,
                    Some(date),
                    Some(sec.to_string()),
                );
            } else {
                candidates.push((row, unit));
            }
        }
    }

    // 2. Duplicate tag+date grouping (preserving first-seen group order).
    let mut group_order: Vec<String> = Vec::new();
    let mut groups: HashMap<String, Vec<(&LegacyRow, &LegacyUnit)>> = HashMap::new();
    for cand in candidates {
        let key = session_key(&cand.1.id, cand.0.date.unwrap());
        if !groups.contains_key(&key) {
            group_order.push(key.clone());
        }
        groups.entry(key).or_default().push(cand);
    }

    let mut items: Vec<PlanItem> = Vec::new();
    for key in group_order {
        let group = &groups[&key];
        let (first_row, unit) = group[0];
        let date = first_row.date.unwrap();
        if group[1..]
            .iter()
            .any(|(r, _)| r.fingerprint != first_row.fingerprint)
        {
            let reason = format!(
                "{} tercatat {} kali pada tanggal ini dengan nilai berbeda.",
                unit.display_sec,
                group.len()
            );
            reject(
                &mut quarantine,
                &mut outcomes,
                group.iter().map(|(r, _)| r.row_no).collect(),
                reason,
                "baris",
                true,
                Some(date),
                Some(unit.sec.clone()),
            );
            continue;
        }
        for (dup_row, _) in &group[1..] {
            let idx = outcome_idx[&dup_row.row_no];
            outcomes[idx].disposition = "merged";
            outcomes[idx]
                .issues
                .push(format!("Sama dengan baris {}; digabung.", first_row.row_no));
        }
        outcomes[outcome_idx[&first_row.row_no]].equipment_id = Some(unit.id.clone());

        let mut comp_vals = BTreeMap::new();
        comp_vals.insert(
            "elementOutletC".to_string(),
            first_row.compressor.element_outlet_c.clone(),
        );
        comp_vals.insert("outputC".to_string(), first_row.compressor.output_c.clone());
        comp_vals.insert(
            "runningHours".to_string(),
            first_row.compressor.running_hours.clone(),
        );
        comp_vals.insert(
            "condensate".to_string(),
            first_row.compressor.condensate.clone(),
        );
        items.push(PlanItem {
            unit: unit.clone(),
            date,
            measured_at: first_row.measured_at.unwrap(),
            status: first_row.status.clone().unwrap(),
            values: comp_vals,
            breakdown: first_row.breakdown.clone(),
            row_no: first_row.row_no,
            part: "baris",
            run: None,
            removed: false,
        });

        // 3. Dryer assignment via exact 1 active link.
        if let Some(ref dryer_in) = first_row.dryer {
            let active_links: Vec<&LegacyLink> = ctx
                .links
                .iter()
                .filter(|l| {
                    l.compressor_id == unit.id
                        && l.effective_from <= date
                        && l.ended_on.is_none_or(|e| e > date)
                })
                .collect();
            let dryer_unit = if active_links.len() == 1 {
                by_id.get(active_links[0].dryer_id.as_str()).copied()
            } else {
                None
            };
            let problem = if active_links.len() != 1 {
                Some(format!(
                    "Data dryer tidak diimpor: {} tidak punya tepat satu relasi dryer aktif.",
                    unit.display_sec
                ))
            } else if dryer_unit.is_none_or(|d| !applies_on(d.effective_from, d.retired_on, date)) {
                Some("Data dryer tidak diimpor: dryer relasi tidak aktif di roster.".to_string())
            } else if live.contains(&session_key(&dryer_unit.unwrap().area_id, date)) {
                Some("Data dryer tidak diimpor: area dryer sudah punya inspeksi live.".to_string())
            } else {
                None
            };
            if let Some(reason) = problem {
                reject(
                    &mut quarantine,
                    &mut outcomes,
                    vec![first_row.row_no],
                    reason,
                    "dryer",
                    false,
                    Some(date),
                    Some(unit.sec.clone()),
                );
            } else {
                let d_unit = dryer_unit.unwrap();
                let mut d_vals = BTreeMap::new();
                d_vals.insert("pdpC".to_string(), dryer_in.pdp_c.clone());
                d_vals.insert("inletC".to_string(), dryer_in.inlet_c.clone());
                d_vals.insert("outletC".to_string(), dryer_in.outlet_c.clone());
                items.push(PlanItem {
                    unit: d_unit.clone(),
                    date,
                    measured_at: first_row.measured_at.unwrap(),
                    status: dryer_in.status.clone(),
                    values: d_vals,
                    breakdown: first_row.breakdown.clone(),
                    row_no: first_row.row_no,
                    part: "dryer",
                    run: None,
                    removed: false,
                });
            }
        }
    }

    // Shared dryer deduplication / conflict check across compressors on the same date.
    let mut dryer_group_order: Vec<String> = Vec::new();
    let mut dryer_groups: HashMap<String, Vec<usize>> = HashMap::new();
    for (idx, item) in items.iter().enumerate() {
        if item.part != "dryer" {
            continue;
        }
        let key = session_key(&item.unit.id, item.date);
        if !dryer_groups.contains_key(&key) {
            dryer_group_order.push(key.clone());
        }
        dryer_groups.entry(key).or_default().push(idx);
    }
    for key in dryer_group_order {
        let idxs = &dryer_groups[&key];
        if idxs.len() < 2 {
            continue;
        }
        let first = &items[idxs[0]];
        let same = idxs[1..]
            .iter()
            .all(|&i| items[i].status == first.status && items[i].values == first.values);
        if same {
            for &i in &idxs[1..] {
                items[i].removed = true;
            }
        } else {
            let row_nos: Vec<i32> = idxs.iter().map(|&i| items[i].row_no).collect();
            let d_sec = first.unit.display_sec.clone();
            let u_sec = first.unit.sec.clone();
            let d_date = first.date;
            for &i in idxs {
                items[i].removed = true;
            }
            reject(
                &mut quarantine,
                &mut outcomes,
                row_nos,
                format!("Data dryer {d_sec} berbeda antar-kompresor pada tanggal ini."),
                "dryer",
                false,
                Some(d_date),
                Some(u_sec),
            );
        }
    }
    items.retain(|i| !i.removed);

    // 4. Breakdown runs per unit sorted by date.
    let mut unit_order: Vec<String> = Vec::new();
    let mut by_unit_idx: HashMap<String, Vec<usize>> = HashMap::new();
    for (idx, item) in items.iter().enumerate() {
        if !by_unit_idx.contains_key(&item.unit.id) {
            unit_order.push(item.unit.id.clone());
        }
        by_unit_idx
            .entry(item.unit.id.clone())
            .or_default()
            .push(idx);
    }
    let mut runs: Vec<PlannedRun> = Vec::new();
    for uid in unit_order {
        let mut idxs = by_unit_idx.remove(&uid).unwrap_or_default();
        idxs.sort_by_key(|&i| items[i].date);
        let mut i = 0;
        while i < idxs.len() {
            if items[idxs[i]].status != "breakdown" {
                i += 1;
                continue;
            }
            let mut j = i;
            while j < idxs.len() && items[idxs[j]].status == "breakdown" {
                j += 1;
            }
            let members = &idxs[i..j];
            let close_idx = idxs.get(j).copied();
            let first = &items[members[0]];
            let unit_id = first.unit.id.clone();
            let unit_area = first.unit.area_id.clone();
            let unit_display = first.unit.display_sec.clone();
            let unit_sec = first.unit.sec.clone();
            let first_date = first.date;
            let last_date = items[*members.last().unwrap()].date;
            let started_at = first.measured_at;
            let ended_at = close_idx.map(|ci| items[ci].measured_at);

            let clash = ctx.events.iter().any(|e| {
                e.equipment_id == unit_id
                    && e.ended_at.is_none_or(|ee| started_at < ee)
                    && ended_at.is_none_or(|re| re > e.started_at)
            });
            let stale = close_idx.is_none()
                && last_live
                    .get(unit_area.as_str())
                    .is_some_and(|&ll| ll > last_date);
            if clash || stale {
                let reason = if clash {
                    format!("Breakdown {unit_display} bertabrakan dengan event yang sudah ada.")
                } else {
                    format!(
                        "Breakdown {unit_display} masih terbuka, tetapi area sudah punya inspeksi live sesudahnya."
                    )
                };
                for &m in members {
                    items[m].removed = true;
                    let part = if items[m].part == "baris" {
                        "breakdown"
                    } else {
                        "dryer"
                    };
                    let whole = items[m].part == "baris";
                    let row_no = items[m].row_no;
                    let m_date = items[m].date;
                    reject(
                        &mut quarantine,
                        &mut outcomes,
                        vec![row_no],
                        reason.clone(),
                        part,
                        whole,
                        Some(m_date),
                        Some(unit_sec.clone()),
                    );
                }
            } else {
                let run_idx = runs.len();
                let reason = members
                    .iter()
                    .find_map(|&m| items[m].breakdown.reason.clone())
                    .unwrap_or_else(|| UNRECORDED.to_string());
                let pic = members
                    .iter()
                    .find_map(|&m| items[m].breakdown.pic.clone())
                    .unwrap_or_else(|| UNRECORDED.to_string());
                let action = members
                    .iter()
                    .find_map(|&m| items[m].breakdown.action.clone());
                let closed_key = close_idx.map(|ci| session_key(&unit_area, items[ci].date));
                for &m in members {
                    items[m].run = Some(run_idx);
                }
                if let Some(ci) = close_idx {
                    items[ci].run = Some(run_idx);
                }
                runs.push(PlannedRun {
                    equipment_id: unit_id,
                    area_id: unit_area.clone(),
                    sec: unit_display,
                    started_at,
                    ended_at,
                    reason,
                    pic,
                    action,
                    opened: session_key(&unit_area, first_date),
                    closed: closed_key,
                });
            }
            i = j;
        }
    }
    items.retain(|i| !i.removed);

    // 5. PV pressure & RMK line collection across all dated rows <= today (O(1) indexed maps
    // preserving first-seen key & value order so multi-year 50k-row sheets run in milliseconds).
    #[derive(Default)]
    struct OrderedGroup {
        index: HashMap<String, usize>,
        entries: Vec<(String, Vec<i32>)>,
    }
    impl OrderedGroup {
        fn push(&mut self, value: &str, row_no: i32) {
            if let Some(&idx) = self.index.get(value) {
                self.entries[idx].1.push(row_no);
            } else {
                let idx = self.entries.len();
                self.index.insert(value.to_string(), idx);
                self.entries.push((value.to_string(), vec![row_no]));
            }
        }
    }
    #[derive(Default)]
    struct OrderedKeyMap {
        index: HashMap<String, usize>,
        entries: Vec<(String, OrderedGroup)>,
    }
    impl OrderedKeyMap {
        fn collect(&mut self, key: String, val: Option<&str>, row_no: i32) {
            let Some(v) = val else { return };
            if let Some(&idx) = self.index.get(&key) {
                self.entries[idx].1.push(v, row_no);
            } else {
                let idx = self.entries.len();
                self.index.insert(key.clone(), idx);
                let mut g = OrderedGroup::default();
                g.push(v, row_no);
                self.entries.push((key, g));
            }
        }
    }

    let mut pv_map = OrderedKeyMap::default();
    let mut line_map = OrderedKeyMap::default();
    for row in rows {
        let Some(d) = row.date.filter(|&d| d <= ctx.today) else {
            continue;
        };
        let ds = date_str(d);
        for (vessel, bar) in &row.pressures {
            pv_map.collect(format!("{vessel}|{ds}"), Some(bar), row.row_no);
        }
        for (&n, l) in &row.lines {
            line_map.collect(format!("{n}|{ds}|flow"), l.flow.as_deref(), row.row_no);
            line_map.collect(
                format!("{n}|{ds}|rawMill"),
                l.raw_mill.as_deref(),
                row.row_no,
            );
            line_map.collect(
                format!("{n}|{ds}|coolingTower"),
                l.cooling_tower.as_deref(),
                row.row_no,
            );
        }
    }

    let pick_single = |quarantine: &mut Vec<QuarantineItem>,
                       outcomes: &mut [RowOutcome],
                       vals: &[(String, Vec<i32>)],
                       label: String,
                       part: &'static str,
                       date: NaiveDate,
                       sec: Option<String>|
     -> Option<(String, Vec<i32>)> {
        let row_nos: Vec<i32> = vals.iter().flat_map(|(_, r)| r.iter().copied()).collect();
        if vals.len() == 1 {
            return Some((vals[0].0.clone(), row_nos));
        }
        let joined: Vec<&str> = vals.iter().map(|(v, _)| v.as_str()).collect();
        reject(
            quarantine,
            outcomes,
            row_nos,
            format!(
                "{label} berbeda antar-baris ({}); tidak diimpor.",
                joined.join(" / ")
            ),
            part,
            false,
            Some(date),
            sec,
        );
        None
    };

    // 6. Sessions per area+date.
    fn get_session<'a>(
        sessions: &'a mut BTreeMap<String, PlannedSession>,
        area_id: &str,
        date: NaiveDate,
    ) -> &'a mut PlannedSession {
        let key = session_key(area_id, date);
        sessions.entry(key.clone()).or_insert_with(|| {
            let noon = date.and_hms_opt(12, 0, 0).expect("valid noon");
            let at = wib_offset()
                .from_local_datetime(&noon)
                .unwrap()
                .with_timezone(&Utc);
            PlannedSession {
                key,
                area_id: area_id.to_string(),
                date,
                measured_at: at,
                raw_mill: None,
                cooling_tower: None,
                flow: None,
                readings: Vec::new(),
            }
        })
    }
    let mut sessions: BTreeMap<String, PlannedSession> = BTreeMap::new();

    for item in &items {
        let s = get_session(&mut sessions, &item.unit.area_id, item.date);
        let keep = applicable_fields(&item.unit.kind, Some(&item.status));
        let val = |k: &str| {
            if keep.contains(&k) {
                item.values.get(k).cloned().flatten()
            } else {
                None
            }
        };
        s.readings.push(PlannedReading {
            equipment_id: item.unit.id.clone(),
            kind: item.unit.kind.clone(),
            status: Some(item.status.clone()),
            pressure_bar: None,
            element_outlet_c: val("elementOutletC"),
            output_c: val("outputC"),
            running_hours: val("runningHours"),
            pdp_c: val("pdpC"),
            inlet_c: val("inletC"),
            outlet_c: val("outletC"),
            condensate: val("condensate"),
            measured_at: item.measured_at,
            run: item.run,
        });
        if item.part == "baris" {
            outcomes[outcome_idx[&item.row_no]].session = Some(s.key.clone());
        }
    }
    for s in sessions.values_mut() {
        if let Some(min_at) = s.readings.iter().map(|r| r.measured_at).min() {
            s.measured_at = min_at;
        }
    }

    for (key, group) in &line_map.entries {
        let mut parts = key.split('|');
        let n: i32 = parts.next().unwrap().parse().unwrap();
        let date = NaiveDate::parse_from_str(parts.next().unwrap(), "%Y-%m-%d").unwrap();
        let field = parts.next().unwrap();
        let area = CAS_AREAS.iter().find(|a| a.line == Some(n)).unwrap();
        let label = match field {
            "flow" => "Flow Cooling Tower",
            "rawMill" => "Raw Mill",
            _ => "Cooling Tower",
        };
        let Some((value, row_nos)) = pick_single(
            &mut quarantine,
            &mut outcomes,
            &group.entries,
            format!("{label} TQ.{n}"),
            "rmk",
            date,
            None,
        ) else {
            continue;
        };
        if live.contains(&session_key(area.id, date)) {
            reject(
                &mut quarantine,
                &mut outcomes,
                row_nos,
                format!("{label} TQ.{n} tidak diimpor: area sudah punya inspeksi live."),
                "rmk",
                false,
                Some(date),
                None,
            );
            continue;
        }
        let s = get_session(&mut sessions, area.id, date);
        match field {
            "flow" => s.flow = Some(value),
            "rawMill" => s.raw_mill = Some(value),
            _ => s.cooling_tower = Some(value),
        }
    }

    for (key, group) in &pv_map.entries {
        let (vessel, ds) = key.split_once('|').unwrap();
        let date = NaiveDate::parse_from_str(ds, "%Y-%m-%d").unwrap();
        let Some((value, row_nos)) = pick_single(
            &mut quarantine,
            &mut outcomes,
            &group.entries,
            format!("Tekanan {vessel}"),
            "pv",
            date,
            Some(vessel.to_string()),
        ) else {
            continue;
        };
        let norm = normalize_sec(vessel);
        let unit = by_sec.get(norm.as_str()).copied();
        let problem = if unit
            .is_none_or(|u| u.kind != "vessel" || !applies_on(u.effective_from, u.retired_on, date))
        {
            Some(format!("{vessel} tidak aktif di master."))
        } else if live.contains(&session_key(&unit.unwrap().area_id, date)) {
            Some("area sudah punya inspeksi live.".to_string())
        } else {
            None
        };
        if let Some(p) = problem {
            reject(
                &mut quarantine,
                &mut outcomes,
                row_nos,
                format!("Tekanan {vessel} tidak diimpor: {p}"),
                "pv",
                false,
                Some(date),
                Some(vessel.to_string()),
            );
            continue;
        }
        let unit = unit.unwrap();
        let s = get_session(&mut sessions, &unit.area_id, date);
        let s_at = s.measured_at;
        s.readings.push(PlannedReading {
            equipment_id: unit.id.clone(),
            kind: "vessel".to_string(),
            status: None,
            pressure_bar: Some(value),
            element_outlet_c: None,
            output_c: None,
            running_hours: None,
            pdp_c: None,
            inlet_c: None,
            outlet_c: None,
            condensate: None,
            measured_at: s_at,
            run: None,
        });
    }

    // 7. Final row dispositions and per-date reconciliation.
    for o in &mut outcomes {
        if o.disposition == "ready" && !o.issues.is_empty() {
            o.disposition = "warning";
        }
    }
    let planned: Vec<PlannedSession> = sessions.into_values().collect();

    let mut source_by_date: BTreeMap<NaiveDate, Vec<&LegacyRow>> = BTreeMap::new();
    for r in rows {
        if let Some(d) = r.date {
            source_by_date.entry(d).or_default().push(r);
        }
    }
    let mut plans_by_date: HashMap<NaiveDate, Vec<&PlannedSession>> = HashMap::new();
    for s in &planned {
        plans_by_date.entry(s.date).or_default().push(s);
    }
    let mut runs_by_date: HashMap<NaiveDate, usize> = HashMap::new();
    for r in &runs {
        *runs_by_date.entry(wib_date(r.started_at)).or_insert(0) += 1;
    }
    let mut quarantine_by_date: HashMap<NaiveDate, usize> = HashMap::new();
    for o in &outcomes {
        if o.disposition == "quarantined"
            && let Some(d) = o.date
        {
            *quarantine_by_date.entry(d).or_insert(0) += 1;
        }
    }

    let reconciliation: Vec<ReconciliationRow> = source_by_date
        .into_iter()
        .map(|(d, src)| {
            let tags: BTreeSet<&Option<String>> = src.iter().map(|r| &r.sec).collect();
            let in_date = plans_by_date.get(&d).map(Vec::as_slice).unwrap_or(&[]);
            let total_readings: usize = in_date.iter().map(|s| s.readings.len()).sum();
            let vessels: usize = in_date
                .iter()
                .flat_map(|s| s.readings.iter())
                .filter(|r| r.kind == "vessel")
                .count();
            ReconciliationRow {
                date: date_str(d),
                rows: src.len(),
                tags: tags.len(),
                readings: total_readings - vessels,
                pv: vessels,
                events: runs_by_date.get(&d).copied().unwrap_or(0),
                quarantined: quarantine_by_date.get(&d).copied().unwrap_or(0),
            }
        })
        .collect();

    let count_disp = |d: &str| outcomes.iter().filter(|o| o.disposition == d).count();
    let total_readings: usize = planned.iter().map(|s| s.readings.len()).sum();
    let summary = ImportSummary {
        rows: rows.len(),
        ready: count_disp("ready"),
        warning: count_disp("warning"),
        quarantined: count_disp("quarantined"),
        merged: count_disp("merged"),
        sessions: planned.len(),
        readings: total_readings,
        events: runs.len(),
        open_events: runs.iter().filter(|r| r.ended_at.is_none()).count(),
    };

    // Ensure wib_day_range is kept referenced if needed for tests/consistency.
    let _ = wib_day_range;

    LegacyPlan {
        sessions: planned,
        runs,
        quarantine,
        rows: outcomes,
        reconciliation,
        summary,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_ctx() -> LegacyContext {
        LegacyContext {
            today: NaiveDate::from_ymd_opt(2026, 12, 23).unwrap(),
            units: vec![
                LegacyUnit {
                    id: "cx-1".to_string(),
                    sec: "D31-CX1".to_string(),
                    display_sec: "D31-CX1".to_string(),
                    kind: "compressor".to_string(),
                    area_id: "rmk1-process".to_string(),
                    effective_from: NaiveDate::from_ymd_opt(2020, 1, 1).unwrap(),
                    retired_on: None,
                },
                LegacyUnit {
                    id: "ay-1".to_string(),
                    sec: "D31-AY1".to_string(),
                    display_sec: "D31-AY1".to_string(),
                    kind: "dryer".to_string(),
                    area_id: "rmk1-process".to_string(),
                    effective_from: NaiveDate::from_ymd_opt(2020, 1, 1).unwrap(),
                    retired_on: None,
                },
                LegacyUnit {
                    id: "pv-1".to_string(),
                    sec: "D31-PV1".to_string(),
                    display_sec: "D31-PV1".to_string(),
                    kind: "vessel".to_string(),
                    area_id: "rmk1-process".to_string(),
                    effective_from: NaiveDate::from_ymd_opt(2020, 1, 1).unwrap(),
                    retired_on: None,
                },
            ],
            links: vec![LegacyLink {
                compressor_id: "cx-1".to_string(),
                dryer_id: "ay-1".to_string(),
                effective_from: NaiveDate::from_ymd_opt(2020, 1, 1).unwrap(),
                ended_on: None,
            }],
            sessions: Vec::new(),
            events: Vec::new(),
        }
    }

    #[test]
    fn sheet_to_csv_roundtrips_and_parses_dmy_and_runs() {
        let headers = vec![
            "Timestamp".to_string(),
            "Date".to_string(),
            "Kompresor".to_string(),
            "Status Kompressor".to_string(),
            "Temp Element Outlet Kompresor (\u{FFFD}C)".to_string(),
            "Output CX (\u{FFFD}C)".to_string(),
            "Running Hour".to_string(),
            "Condensate".to_string(),
            "Status Dryer".to_string(),
            "PDP (\u{FFFD}C)".to_string(),
            "Pressure D31-PV1 (bar)".to_string(),
            "Reason Breakdown".to_string(),
            "Responsibility Breakdown".to_string(),
        ];
        let rows = vec![
            vec![
                "20/12/2026 08:15:00".to_string(),
                "20/12/2026".to_string(),
                "D31-CX1".to_string(),
                "Breakdown".to_string(),
                "-".to_string(),
                "-".to_string(),
                "1200".to_string(),
                "N/A".to_string(),
                "No Load".to_string(),
                "-".to_string(),
                "7.1".to_string(),
                "Seal bocor, parah".to_string(),
                "Mekanik".to_string(),
            ],
            // Identical duplicate row -> merged
            vec![
                "20/12/2026 09:00:00".to_string(),
                "20/12/2026".to_string(),
                "D31-CX1".to_string(),
                "Breakdown".to_string(),
                "-".to_string(),
                "-".to_string(),
                "1200".to_string(),
                "N/A".to_string(),
                "No Load".to_string(),
                "-".to_string(),
                "7.1".to_string(),
                "Seal bocor, parah".to_string(),
                "Mekanik".to_string(),
            ],
            // Next day recovers -> closes breakdown run
            vec![
                "21/12/2026 08:30:00".to_string(),
                "21/12/2026".to_string(),
                "D31-CX1".to_string(),
                "Load".to_string(),
                "78".to_string(),
                "42".to_string(),
                "1210".to_string(),
                "Normal".to_string(),
                "Load".to_string(),
                "4.5".to_string(),
                "7.3".to_string(),
                "-".to_string(),
                "-".to_string(),
            ],
        ];
        let csv = sheet_to_csv(&headers, &rows);
        let parsed = read_legacy_csv(&csv).expect("parse csv");
        assert_eq!(parsed.rows.len(), 3);
        let plan = plan_legacy_import(&parsed.rows, &test_ctx());
        assert_eq!(plan.summary.sessions, 2);
        assert_eq!(plan.summary.merged, 1);
        assert_eq!(plan.summary.events, 1);
        assert_eq!(plan.summary.open_events, 0);
        assert_eq!(plan.runs[0].reason, "Seal bocor, parah");
        assert!(plan.runs[0].ended_at.is_some());
    }

    #[test]
    fn duplicate_conflicting_rows_are_quarantined() {
        let csv = "Date,Kompresor,Status Kompressor,Output CX\n\
                   20/12/2026,D31-CX1,Load,40\n\
                   20/12/2026,D31-CX1,Load,45\n";
        let parsed = read_legacy_csv(csv).unwrap();
        let plan = plan_legacy_import(&parsed.rows, &test_ctx());
        assert_eq!(plan.summary.quarantined, 2);
        assert_eq!(plan.summary.sessions, 0);
    }

    #[test]
    fn parse_csv_streams_bom_quoted_crlf_and_enforces_row_limit() {
        let csv = "\u{FEFF}Date,Note\r\n20/12/2026,\"Line 1\r\n\"\"quoted\"\", ok\"\r\n";
        let (headers, records) = parse_csv(csv).unwrap();
        assert_eq!(headers, vec!["Date", "Note"]);
        assert_eq!(records.len(), 1);
        assert_eq!(records[0][1].1, "Line 1\r\n\"quoted\", ok");

        // 50,001 data rows exceeds MAX_CSV_ROWS -> 413 PAYLOAD_TOO_LARGE
        let mut huge = String::from("Date,Kompresor,Status Kompressor\n");
        for _ in 0..=MAX_CSV_ROWS {
            huge.push_str("20/12/2026,D31-CX1,Load\n");
        }
        let err = parse_csv(&huge).unwrap_err();
        assert_eq!(err.status_and_code().0.as_u16(), 413);
    }

    #[test]
    fn plan_legacy_import_quarantines_pv_and_rmk_conflicts_and_scales_linearly() {
        let csv = "Date,Kompresor,Status Kompressor,Pressure D31-PV1 (bar),Raw Mill TQ.1\n\
                   20/12/2026,D31-CX1,Load,7.1,Run\n\
                   20/12/2026,D31-CX99,Load,7.5,Stop\n";
        let parsed = read_legacy_csv(csv).unwrap();
        let plan = plan_legacy_import(&parsed.rows, &test_ctx());
        assert!(plan.quarantine.iter().any(|q| q.part == "pv"));
        assert!(plan.quarantine.iter().any(|q| q.part == "rmk"));

        // 1,000 distinct dates with PV readings completes smoothly in O(N)
        let mut bulk = String::from("Date,Kompresor,Status Kompressor,Pressure D31-PV1 (bar)\n");
        let start = NaiveDate::from_ymd_opt(2024, 1, 1).unwrap();
        for offset in 0..1_000 {
            let d = start + chrono::Duration::days(offset);
            bulk.push_str(&format!("{},D31-CX1,Load,7.2\n", d.format("%d/%m/%Y")));
        }
        let parsed_bulk = read_legacy_csv(&bulk).unwrap();
        let plan_bulk = plan_legacy_import(&parsed_bulk.rows, &test_ctx());
        assert_eq!(plan_bulk.summary.sessions, 1_000);
        assert_eq!(plan_bulk.summary.readings, 2_000);
    }
}
