use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::{DateTime, Datelike, Duration, FixedOffset, NaiveDate, SecondsFormat, TimeZone, Utc};
use plant_common::errors::AppError;
use rust_decimal::Decimal;

use crate::models::{
    CasAvailabilityDto, CasFindingDto, CasHeadroomDto, CasNavItemDto, MeterIntervalDto,
};

pub const WIB_SECS: i32 = 7 * 3_600;
pub const CAS_MAX_RANGE_DAYS: i64 = 366;

#[derive(Clone, Copy, Debug)]
pub struct CasAreaDef {
    pub id: &'static str,
    pub label: &'static str,
    pub prefix: &'static str,
    pub vessel: &'static str,
    pub line: Option<i32>,
    pub minimum_bar: &'static str,
    pub reference_bar: &'static str,
    pub has_dryers: bool,
}

pub const CAS_AREAS: &[CasAreaDef] = &[
    CasAreaDef {
        id: "rmk1-process",
        label: "RMK1 Process",
        prefix: "D31",
        vessel: "D31-PV1",
        line: Some(1),
        minimum_bar: "6.5",
        reference_bar: "7.0",
        has_dryers: true,
    },
    CasAreaDef {
        id: "rmk1-non-process",
        label: "RMK1 Non-Process (KILN1)",
        prefix: "D32",
        vessel: "D32-PV1",
        line: None,
        minimum_bar: "8.5",
        reference_bar: "8.3",
        has_dryers: false,
    },
    CasAreaDef {
        id: "rmk2-process",
        label: "RMK2 Process",
        prefix: "D35",
        vessel: "D35-PV1",
        line: Some(2),
        minimum_bar: "6.5",
        reference_bar: "7.2",
        has_dryers: true,
    },
    CasAreaDef {
        id: "rmk2-non-process",
        label: "RMK2 Non-Process (KILN2)",
        prefix: "D36",
        vessel: "D36-PV1",
        line: None,
        minimum_bar: "8.5",
        reference_bar: "8.7",
        has_dryers: false,
    },
    CasAreaDef {
        id: "fmd1-process",
        label: "FMD1 Process (FM1)",
        prefix: "D33",
        vessel: "D33-PV1",
        line: None,
        minimum_bar: "6.5",
        reference_bar: "7.2",
        has_dryers: true,
    },
    CasAreaDef {
        id: "fmd2-process",
        label: "FMD2 Process (FM2)",
        prefix: "D37",
        vessel: "D37-PV1",
        line: None,
        minimum_bar: "6.5",
        reference_bar: "7.1",
        has_dryers: true,
    },
    CasAreaDef {
        id: "rmp-process",
        label: "RMP Process (Crusher)",
        prefix: "D34",
        vessel: "D34-PV1",
        line: None,
        minimum_bar: "6.5",
        reference_bar: "7.5",
        has_dryers: true,
    },
    CasAreaDef {
        id: "jetty-process",
        label: "Jetty Proses",
        prefix: "D38",
        vessel: "D38-PV1",
        line: None,
        minimum_bar: "6.5",
        reference_bar: "7.2",
        has_dryers: true,
    },
    CasAreaDef {
        id: "raw-silo-talavera",
        label: "Raw Silo Talavera",
        prefix: "D31",
        vessel: "D31-PV10",
        line: None,
        minimum_bar: "6.5",
        reference_bar: "7.9",
        has_dryers: true,
    },
    CasAreaDef {
        id: "cement-silo-talavera",
        label: "Cement Silo Talavera",
        prefix: "D33",
        vessel: "D33-PV10",
        line: None,
        minimum_bar: "6.5",
        reference_bar: "7.7",
        has_dryers: true,
    },
];

pub fn cas_area(id: &str) -> Option<&'static CasAreaDef> {
    CAS_AREAS.iter().find(|a| a.id == id)
}

pub fn is_cas_area_id(id: &str) -> bool {
    cas_area(id).is_some()
}

pub fn area_label(id: &str) -> &str {
    cas_area(id).map(|a| a.label).unwrap_or(id)
}

pub fn can_cas(role: &str, action: &str) -> bool {
    match action {
        "read" => matches!(role, "viewer" | "inspector" | "admin"),
        "inspect" | "progress" | "watch" => matches!(role, "inspector" | "admin"),
        "correct" | "manage" | "audit" => role == "admin",
        _ => false,
    }
}

pub fn cas_navigation(role: &str) -> Vec<CasNavItemDto> {
    const ITEMS: &[(&str, &str, &str, &str)] = &[
        ("inspection", "Daily Inspection", "/inspection", "read"),
        ("breakdowns", "Breakdown", "/breakdowns", "read"),
        ("watchlist", "Watchlist", "/watchlist", "read"),
        ("history", "Riwayat", "/history", "read"),
        ("master", "Master aset", "/master", "manage"),
        ("imports", "Impor data", "/imports", "manage"),
        ("audit", "Audit", "/audit", "audit"),
    ];
    ITEMS
        .iter()
        .filter(|(_, _, _, action)| can_cas(role, action))
        .map(|(key, label, path, _)| CasNavItemDto {
            key: (*key).to_string(),
            label: (*label).to_string(),
            href: format!("/compressed-air{path}"),
        })
        .collect()
}

pub fn audit_group_prefixes(group: &str) -> Option<&'static [&'static str]> {
    match group {
        "inspection" => Some(&["inspection."]),
        "breakdown" => Some(&["breakdown."]),
        "watch" => Some(&["watch."]),
        "master" => Some(&["equipment.", "relationship.", "meter_event.", "threshold."]),
        "import" => Some(&["import."]),
        "export" => Some(&["export."]),
        "denied" => Some(&["mutation.denied"]),
        _ => None,
    }
}

#[derive(Clone, Copy, Debug)]
pub struct ThresholdParamDef {
    pub id: &'static str,
    pub unit: &'static str,
    pub kind: &'static str,
    pub field: &'static str,
    pub direction_min: bool,
    pub watch: &'static str,
}

pub const CAS_THRESHOLD_PARAMS: &[ThresholdParamDef] = &[
    ThresholdParamDef {
        id: "pv_min_bar",
        unit: "bar",
        kind: "vessel",
        field: "pressureBar",
        direction_min: true,
        watch: "pressure",
    },
    ThresholdParamDef {
        id: "output_c_max",
        unit: "°C",
        kind: "compressor",
        field: "outputC",
        direction_min: false,
        watch: "output_c",
    },
    ThresholdParamDef {
        id: "element_outlet_c_max",
        unit: "°C",
        kind: "compressor",
        field: "elementOutletC",
        direction_min: false,
        watch: "element_outlet_c",
    },
    ThresholdParamDef {
        id: "outlet_c_max",
        unit: "°C",
        kind: "dryer",
        field: "outletC",
        direction_min: false,
        watch: "outlet_c",
    },
    ThresholdParamDef {
        id: "pdp_c_max",
        unit: "°C",
        kind: "dryer",
        field: "pdpC",
        direction_min: false,
        watch: "pdp_c",
    },
];

pub const CAS_THRESHOLD_PARAM_IDS: &[&str] = &[
    "pv_min_bar",
    "output_c_max",
    "element_outlet_c_max",
    "outlet_c_max",
    "pdp_c_max",
];

pub fn threshold_param_def(id: &str) -> Option<&'static ThresholdParamDef> {
    CAS_THRESHOLD_PARAMS.iter().find(|p| p.id == id)
}

pub fn wib_offset() -> FixedOffset {
    FixedOffset::east_opt(WIB_SECS).expect("valid UTC+7 offset")
}

pub fn wib_date(dt: DateTime<Utc>) -> NaiveDate {
    dt.with_timezone(&wib_offset()).date_naive()
}

pub fn wib_date_str(dt: DateTime<Utc>) -> String {
    wib_date(dt).format("%Y-%m-%d").to_string()
}

pub fn wib_day_range(date: NaiveDate) -> (DateTime<Utc>, DateTime<Utc>) {
    let start_local = date.and_hms_opt(0, 0, 0).expect("valid midnight");
    let start = wib_offset()
        .from_local_datetime(&start_local)
        .unwrap()
        .with_timezone(&Utc);
    (start, start + Duration::days(1))
}

pub fn as_of_date(date: NaiveDate, now: DateTime<Utc>) -> DateTime<Utc> {
    let (_, end) = wib_day_range(date);
    if end > now {
        now
    } else {
        end - Duration::milliseconds(1)
    }
}

pub fn parse_date_param(raw: &str, label: &str) -> Result<NaiveDate, AppError> {
    let trimmed = raw.trim();
    if trimmed.len() != 10
        || trimmed.as_bytes()[4] != b'-'
        || trimmed.as_bytes()[7] != b'-'
        || !trimmed
            .bytes()
            .enumerate()
            .all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit())
    {
        return Err(AppError::bad_request(format!("{label} harus YYYY-MM-DD.")));
    }
    NaiveDate::parse_from_str(trimmed, "%Y-%m-%d")
        .map_err(|_| AppError::bad_request(format!("{label} tidak valid.")))
}

pub fn dashboard_date(
    input: Option<&str>,
    now: DateTime<Utc>,
) -> Result<(NaiveDate, NaiveDate, DateTime<Utc>), AppError> {
    let today = wib_date(now);
    let date = match input.filter(|v| !v.is_empty()) {
        Some(v) => parse_date_param(v, "Tanggal")?,
        None => today,
    };
    if date > today {
        return Err(AppError::bad_request("Tanggal belum berjalan."));
    }
    Ok((date, today, as_of_date(date, now)))
}

pub fn date_range_params(
    from: Option<&str>,
    to: Option<&str>,
    now: DateTime<Utc>,
) -> Result<(NaiveDate, NaiveDate), AppError> {
    let today = wib_date(now);
    let to_date = match to.filter(|v| !v.is_empty()) {
        Some(v) => parse_date_param(v, "Tanggal akhir")?,
        None => today,
    };
    let from_date = match from.filter(|v| !v.is_empty()) {
        Some(v) => parse_date_param(v, "Tanggal awal")?,
        None => to_date - Duration::days(29),
    };
    if to_date > today {
        return Err(AppError::bad_request("Tanggal akhir belum berjalan."));
    }
    if from_date > to_date {
        return Err(AppError::bad_request(
            "Tanggal awal harus sebelum tanggal akhir.",
        ));
    }
    if (to_date - from_date).num_days() + 1 > CAS_MAX_RANGE_DAYS {
        return Err(AppError::bad_request(format!(
            "Rentang tanggal maksimal {CAS_MAX_RANGE_DAYS} hari."
        )));
    }
    Ok((from_date, to_date))
}

pub fn days_between(from: NaiveDate, to: NaiveDate) -> i64 {
    (to - from).num_days()
}

pub fn iso(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn iso_opt(dt: Option<DateTime<Utc>>) -> Option<String> {
    dt.map(iso)
}

pub fn is_uuid(value: &str) -> bool {
    value.len() == 36
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f' | b'-'))
}

pub fn like_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

pub fn encode_cursor(at: DateTime<Utc>, id: &str) -> String {
    let payload = format!("{}|{id}", iso(at));
    URL_SAFE_NO_PAD.encode(payload.as_bytes())
}

pub fn decode_cursor(value: Option<&str>) -> Result<Option<(DateTime<Utc>, String)>, AppError> {
    let Some(raw) = value.filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    let bytes = URL_SAFE_NO_PAD
        .decode(raw)
        .map_err(|_| AppError::bad_request("Cursor tidak valid."))?;
    let text =
        String::from_utf8(bytes).map_err(|_| AppError::bad_request("Cursor tidak valid."))?;
    let (at_raw, id) = text
        .split_once('|')
        .ok_or_else(|| AppError::bad_request("Cursor tidak valid."))?;
    if !is_uuid(id) {
        return Err(AppError::bad_request("Cursor tidak valid."));
    }
    let at = DateTime::parse_from_rfc3339(at_raw)
        .map_err(|_| AppError::bad_request("Cursor tidak valid."))?
        .with_timezone(&Utc);
    Ok(Some((at, id.to_string())))
}

/// Canonical decimal string matching JS `String(Number(v))` for `numeric(10,3)` / `numeric(12,3)`.
pub fn decimal_canonical(value: Decimal) -> String {
    let norm = value.normalize();
    if norm.is_zero() {
        return "0".to_string();
    }
    norm.to_string()
}

pub fn decimal_opt(value: Option<Decimal>) -> Option<String> {
    value.map(decimal_canonical)
}

pub fn parse_cas_number(value: &str) -> Option<f64> {
    let text = value.trim().replace(',', ".");
    if text.is_empty() {
        return None;
    }
    let rest = text.strip_prefix('-').unwrap_or(&text);
    let mut parts = rest.split('.');
    let int_part = parts.next()?;
    let frac_part = parts.next();
    if parts.next().is_some() {
        return None;
    }
    if int_part.is_empty() || int_part.len() > 7 || !int_part.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if let Some(frac) = frac_part
        && (frac.is_empty() || frac.len() > 3 || !frac.bytes().all(|b| b.is_ascii_digit()))
    {
        return None;
    }
    text.parse::<f64>().ok().filter(|n| n.is_finite())
}

fn thousandths(n: f64) -> i64 {
    (n * 1000.0).round() as i64
}

pub fn round3(n: f64) -> f64 {
    (n * 1000.0).round() / 1000.0
}

pub fn classify_pressure_is_low(actual: f64, minimum: f64) -> bool {
    thousandths(actual) < thousandths(minimum)
}

pub fn pressure_margin(actual: f64, minimum: f64) -> f64 {
    (thousandths(actual) - thousandths(minimum)) as f64 / 1000.0
}

pub fn cas_unit_state(reading_status: Option<&str>, active_breakdown: bool) -> &'static str {
    if active_breakdown {
        return "breakdown";
    }
    match reading_status {
        Some("load") => "load",
        Some("unload") => "unload",
        Some("standby") => "standby",
        Some("breakdown") => "breakdown",
        _ => "unknown",
    }
}

pub fn dryer_state(reading_status: Option<&str>, active_breakdown: bool) -> &'static str {
    if active_breakdown {
        return "breakdown";
    }
    match reading_status {
        Some("load") => "load",
        Some("no-load") => "no-load",
        Some("breakdown") => "breakdown",
        _ => "unknown",
    }
}

pub fn cas_availability(states: &[&str]) -> CasAvailabilityDto {
    let available = states
        .iter()
        .filter(|s| matches!(**s, "load" | "standby"))
        .count();
    let total = states.len();
    CasAvailabilityDto {
        available,
        total,
        percent: if total > 0 {
            Some((available as f64 / total as f64) * 100.0)
        } else {
            None
        },
    }
}

pub fn cas_plant_availability(areas: &[CasAvailabilityDto]) -> CasAvailabilityDto {
    let available: usize = areas.iter().map(|a| a.available).sum();
    let total: usize = areas.iter().map(|a| a.total).sum();
    CasAvailabilityDto {
        available,
        total,
        percent: if total > 0 {
            Some((available as f64 / total as f64) * 100.0)
        } else {
            None
        },
    }
}

pub fn exceeds_threshold(param: &ThresholdParamDef, value: f64, limit: f64) -> bool {
    if param.direction_min {
        thousandths(value) < thousandths(limit)
    } else {
        thousandths(value) > thousandths(limit)
    }
}

pub struct MeasuredFields<'a> {
    pub id: &'a str,
    pub measured_at: &'a str,
    pub pressure_bar: Option<&'a str>,
    pub output_c: Option<&'a str>,
    pub element_outlet_c: Option<&'a str>,
    pub outlet_c: Option<&'a str>,
    pub pdp_c: Option<&'a str>,
    pub condensate: Option<&'a str>,
}

impl<'a> MeasuredFields<'a> {
    fn field_value(&self, field: &str) -> Option<&'a str> {
        match field {
            "pressureBar" => self.pressure_bar,
            "outputC" => self.output_c,
            "elementOutletC" => self.element_outlet_c,
            "outletC" => self.outlet_c,
            "pdpC" => self.pdp_c,
            _ => None,
        }
    }
}

pub fn cas_findings(
    unit_id: &str,
    sec: &str,
    kind: &str,
    area_id: &str,
    reading: Option<&MeasuredFields<'_>>,
    limits: &std::collections::BTreeMap<String, String>,
) -> Vec<CasFindingDto> {
    let Some(r) = reading else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for p in CAS_THRESHOLD_PARAMS {
        if p.kind != kind {
            continue;
        }
        let Some(limit_str) = limits.get(p.id) else {
            continue;
        };
        let Some(raw) = r.field_value(p.field) else {
            continue;
        };
        let (Some(value), Some(bound)) = (parse_cas_number(raw), parse_cas_number(limit_str))
        else {
            continue;
        };
        if !exceeds_threshold(p, value, bound) {
            continue;
        }
        out.push(CasFindingDto {
            equipment_id: unit_id.to_string(),
            sec: sec.to_string(),
            area_id: area_id.to_string(),
            parameter: p.watch.to_string(),
            source: p.id.to_string(),
            value: js_number_string(value),
            limit: Some(js_number_string(bound)),
            unit: Some(p.unit.to_string()),
            reading_id: r.id.to_string(),
            measured_at: r.measured_at.to_string(),
            registered_id: None,
        });
    }
    if kind != "vessel" && r.condensate == Some("abnormal") {
        out.push(CasFindingDto {
            equipment_id: unit_id.to_string(),
            sec: sec.to_string(),
            area_id: area_id.to_string(),
            parameter: "condensate".to_string(),
            source: "condensate".to_string(),
            value: "abnormal".to_string(),
            limit: None,
            unit: None,
            reading_id: r.id.to_string(),
            measured_at: r.measured_at.to_string(),
            registered_id: None,
        });
    }
    out
}

pub fn cas_headroom(
    unit_id: &str,
    sec: &str,
    kind: &str,
    area_id: &str,
    reading: Option<&MeasuredFields<'_>>,
    limits: &std::collections::BTreeMap<String, String>,
) -> Vec<CasHeadroomDto> {
    let Some(r) = reading else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for p in CAS_THRESHOLD_PARAMS {
        if p.kind != kind {
            continue;
        }
        let Some(limit_str) = limits.get(p.id) else {
            continue;
        };
        let Some(raw) = r.field_value(p.field) else {
            continue;
        };
        let (Some(value), Some(limit)) = (parse_cas_number(raw), parse_cas_number(limit_str))
        else {
            continue;
        };
        let (over, under) = if p.direction_min {
            (value, limit)
        } else {
            (limit, value)
        };
        out.push(CasHeadroomDto {
            equipment_id: unit_id.to_string(),
            sec: sec.to_string(),
            area_id: area_id.to_string(),
            parameter: p.id.to_string(),
            value,
            limit,
            unit: p.unit.to_string(),
            margin: (thousandths(over) - thousandths(under)) as f64 / 1000.0,
        });
    }
    out
}

fn js_number_string(v: f64) -> String {
    if v == 0.0 {
        "0".to_string()
    } else {
        v.to_string()
    }
}

pub fn compute_meter_intervals(
    readings: &[(DateTime<Utc>, f64)],
    events: &[(DateTime<Utc>, Option<f64>, f64)],
) -> Vec<MeterIntervalDto> {
    let mut points: Vec<(i64, DateTime<Utc>, Option<f64>, f64)> =
        Vec::with_capacity(events.len() + readings.len());
    for (at, before, after) in events {
        points.push((at.timestamp_millis(), *at, *before, *after));
    }
    for (at, val) in readings {
        points.push((at.timestamp_millis(), *at, Some(*val), *val));
    }
    points.sort_by_key(|p| p.0);

    let mut out = Vec::new();
    for pair in points.windows(2) {
        let prev = &pair[0];
        let curr = &pair[1];
        let Some(curr_before) = curr.2 else {
            continue;
        };
        let elapsed_ms = curr.0 - prev.0;
        if elapsed_ms <= 0 {
            continue;
        }
        let hours = elapsed_ms as f64 / 3_600_000.0;
        let increment = curr_before - prev.3;
        let flagged = increment < 0.0;
        let wib_day = |ms: i64| (ms + i64::from(WIB_SECS) * 1_000).div_euclid(86_400_000);
        let estimated = wib_day(curr.0) - wib_day(prev.0) > 1;
        out.push(MeterIntervalDto {
            from: iso(prev.1),
            to: iso(curr.1),
            increment,
            hours,
            utilization: if flagged {
                None
            } else {
                Some((increment / hours) * 100.0)
            },
            per_day: if flagged {
                None
            } else {
                Some(increment / (hours / 24.0))
            },
            estimated,
            flagged,
        });
    }
    out
}

pub fn format_percent_id(value: f64, digits: usize) -> String {
    let safe = if value.is_finite() { value } else { 0.0 };
    let formatted = format!("{safe:.digits$}").replace('.', ",");
    format!("{formatted}%")
}

pub fn format_person_name(value: &str) -> String {
    let collapsed: Vec<&str> = value.split_whitespace().collect();
    if collapsed.is_empty() {
        return String::new();
    }
    let joined = collapsed.join(" ");
    let mut out = String::with_capacity(joined.len());
    let mut word = String::new();
    let flush = |w: &mut String, dest: &mut String| {
        if w.is_empty() {
            return;
        }
        let lower = w.to_lowercase();
        let upper = w.to_uppercase();
        if *w == lower || *w == upper {
            let mut chars = lower.chars();
            if let Some(first) = chars.next() {
                for uc in first.to_uppercase() {
                    dest.push(uc);
                }
                dest.push_str(chars.as_str());
            }
        } else {
            dest.push_str(w);
        }
        w.clear();
    };
    for ch in joined.chars() {
        if ch.is_alphabetic() {
            word.push(ch);
        } else {
            flush(&mut word, &mut out);
            out.push(ch);
        }
    }
    flush(&mut word, &mut out);
    out
}

pub struct WibWeek {
    pub start: String,
    pub start_at: DateTime<Utc>,
    pub end_at: DateTime<Utc>,
}

pub fn wib_week_starts(now: DateTime<Utc>, count: usize) -> Vec<WibWeek> {
    let local = now.with_timezone(&wib_offset()).date_naive();
    let days_from_monday = local.weekday().num_days_from_monday() as i64;
    let current_monday = local - Duration::days(days_from_monday);
    let mut weeks = Vec::with_capacity(count);
    for i in 0..count {
        let weeks_ago = (count - 1 - i) as i64;
        let monday = current_monday - Duration::days(weeks_ago * 7);
        let (start_at, _) = wib_day_range(monday);
        weeks.push(WibWeek {
            start: monday.format("%Y-%m-%d").to_string(),
            start_at,
            end_at: start_at + Duration::days(7),
        });
    }
    weeks
}

#[cfg(test)]
mod tests {
    use super::*;
    use rust_decimal::Decimal;
    use std::str::FromStr;

    #[test]
    fn decimal_canonical_matches_js_number_string() {
        assert_eq!(
            decimal_canonical(Decimal::from_str("6.500").unwrap()),
            "6.5"
        );
        assert_eq!(decimal_canonical(Decimal::from_str("8.000").unwrap()), "8");
        assert_eq!(decimal_canonical(Decimal::from_str("0.000").unwrap()), "0");
        assert_eq!(decimal_canonical(Decimal::from_str("-0.000").unwrap()), "0");
        assert_eq!(
            decimal_canonical(Decimal::from_str("100.000").unwrap()),
            "100"
        );
        assert_eq!(
            decimal_canonical(Decimal::from_str("123456.789").unwrap()),
            "123456.789"
        );
    }

    #[test]
    fn person_name_and_percent_match_contracts() {
        assert_eq!(format_person_name("BUDI SANTOSO"), "Budi Santoso");
        assert_eq!(format_person_name("  siti   rahma "), "Siti Rahma");
        assert_eq!(format_person_name("McDonald"), "McDonald");
        assert_eq!(format_percent_id(94.0, 2), "94,00%");
        assert_eq!(format_percent_id(87.5, 1), "87,5%");
    }

    #[test]
    fn pressure_and_availability_rules_match_prd() {
        assert!(classify_pressure_is_low(6.499, 6.5));
        assert!(!classify_pressure_is_low(6.5, 6.5));
        assert_eq!(pressure_margin(7.0, 6.5), 0.5);
        assert_eq!(pressure_margin(6.3, 6.5), -0.2);

        let av = cas_availability(&["load", "standby", "unload", "breakdown", "unknown"]);
        assert_eq!(av.available, 2);
        assert_eq!(av.total, 5);
        assert_eq!(av.percent, Some(40.0));
    }

    #[test]
    fn cursor_roundtrip_and_rejects_bad_input() {
        let at = DateTime::parse_from_rfc3339("2026-12-23T01:02:03.456Z")
            .unwrap()
            .with_timezone(&Utc);
        let id = "11111111-1111-1111-1111-111111111111";
        let cur = encode_cursor(at, id);
        let decoded = decode_cursor(Some(&cur)).unwrap().unwrap();
        assert_eq!(decoded.0, at);
        assert_eq!(decoded.1, id);
        assert!(decode_cursor(Some("not-valid")).is_err());
    }
}
