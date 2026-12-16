// Compressed Air Supply time-series analytics & Direct DB-to-XLSX builders.
// Parity target: packages/contracts/src/compressed-air-analytics.ts and
// packages/compressed-air-core/src/{trends,history}.ts using Decimal arithmetic and fixed UTC+7 WIB.
use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Duration, FixedOffset, NaiveDate, SecondsFormat, TimeZone, Utc};
use plant_common::errors::AppError;
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use sqlx::PgPool;

use crate::db::compressed_air::{
    BreakdownExportRow, EquipmentRow, MeterEventRow, PriorRunningHoursRow, ThresholdRow,
    TrendPointRow, VerifiedExportQuery, VerifiedReadingRow, WatchlistExportRow,
    fetch_breakdowns_for_export, fetch_equipment_by_id, fetch_meter_events,
    fetch_prior_running_hours, fetch_thresholds, fetch_units_during,
    fetch_verified_readings_for_export, fetch_verified_trend_points, fetch_watchlist_for_export,
};
use crate::models::compressed_air::{
    CasMeanDto, CoveragePoint, DirectExportRequest, FlaggedIntervalDto, PressureMarginRowDto,
    PressureMarginsDto, PressureMarginsRequest, ReferenceLineDto, TrendResultDto, TrendSeriesDto,
    TrendsRequest, UnitRefDto,
};
use crate::models::excel::{ExportCell, ExportSheet, ExportWorkbookRequest};

const WIB_SECS: i32 = 7 * 3_600;
const CAS_MAX_RANGE_DAYS: i64 = 366;
const LOOKBACK_DAYS: i64 = 31;

pub struct MetricDef {
    pub id: &'static str,
    pub label: &'static str,
    pub unit: &'static str,
    pub kind: &'static str,
    pub column: &'static str,
    pub threshold_param: Option<&'static str>,
    pub threshold_label: Option<&'static str>,
}

pub fn metric_def(metric: &str) -> Option<MetricDef> {
    match metric {
        "running_hours" => Some(MetricDef {
            id: "running_hours",
            label: "Running hours",
            unit: "j/hari",
            kind: "compressor",
            column: "running_hours",
            threshold_param: None,
            threshold_label: None,
        }),
        "output_c" => Some(MetricDef {
            id: "output_c",
            label: "Suhu Output CX",
            unit: "°C",
            kind: "compressor",
            column: "output_c",
            threshold_param: Some("output_c_max"),
            threshold_label: Some("Maksimum Output CX"),
        }),
        "outlet_c" => Some(MetricDef {
            id: "outlet_c",
            label: "Suhu outlet air dryer",
            unit: "°C",
            kind: "dryer",
            column: "outlet_c",
            threshold_param: Some("outlet_c_max"),
            threshold_label: Some("Maksimum outlet air dryer"),
        }),
        "pdp_c" => Some(MetricDef {
            id: "pdp_c",
            label: "PDP",
            unit: "°C",
            kind: "dryer",
            column: "pdp_c",
            threshold_param: Some("pdp_c_max"),
            threshold_label: Some("Maksimum PDP"),
        }),
        "pressure" => Some(MetricDef {
            id: "pressure",
            label: "Tekanan PV",
            unit: "bar",
            kind: "vessel",
            column: "pressure_bar",
            threshold_param: Some("pv_min_bar"),
            threshold_label: Some("Minimum PV"),
        }),
        _ => None,
    }
}

pub fn area_label(id: &str) -> &str {
    match id {
        "rmk1-process" => "RMK1 Process",
        "rmk1-non-process" => "RMK1 Non-Process (KILN1)",
        "rmk2-process" => "RMK2 Process",
        "rmk2-non-process" => "RMK2 Non-Process (KILN2)",
        "fmd1-process" => "FMD1 Process (FM1)",
        "fmd2-process" => "FMD2 Process (FM2)",
        "rmp-process" => "RMP Process (Crusher)",
        "jetty-process" => "Jetty Proses",
        "raw-silo-talavera" => "Raw Silo Talavera",
        "cement-silo-talavera" => "Cement Silo Talavera",
        _ => id,
    }
}

pub fn kind_label(kind: &str) -> &str {
    match kind {
        "compressor" => "Kompresor",
        "dryer" => "Air dryer",
        "vessel" => "Pressure vessel",
        _ => kind,
    }
}

pub fn status_label(status: &str) -> &str {
    match status {
        "load" => "Load",
        "unload" => "Unload",
        "standby" => "Standby",
        "no-load" => "No Load",
        "breakdown" => "Breakdown",
        _ => status,
    }
}

pub fn condensate_label(value: &str) -> &str {
    match value {
        "normal" => "Normal",
        "abnormal" => "Abnormal",
        "na" => "N/A",
        _ => value,
    }
}

pub fn watch_parameter_label(param: &str) -> &str {
    match param {
        "pressure" => "Tekanan PV",
        "output_c" => "Output CX",
        "element_outlet_c" => "Element Outlet",
        "running_hours" => "Running hours",
        "outlet_c" => "Outlet air dryer",
        "pdp_c" => "PDP",
        "condensate" => "Condensate",
        "other" => "Lainnya",
        _ => param,
    }
}

fn wib_offset() -> FixedOffset {
    FixedOffset::east_opt(WIB_SECS).expect("valid UTC+7 offset")
}

pub fn parse_date(raw: &str, label: &str) -> Result<NaiveDate, AppError> {
    NaiveDate::parse_from_str(raw.trim(), "%Y-%m-%d")
        .map_err(|_| AppError::bad_request(format!("{label} harus berformat YYYY-MM-DD.")))
}

pub fn wib_day_range(date: NaiveDate) -> (DateTime<Utc>, DateTime<Utc>) {
    let start_local = date.and_hms_opt(0, 0, 0).expect("valid midnight");
    let start = wib_offset()
        .from_local_datetime(&start_local)
        .unwrap()
        .with_timezone(&Utc);
    let end = start + Duration::days(1);
    (start, end)
}

pub fn wib_date_of(dt: DateTime<Utc>) -> NaiveDate {
    dt.with_timezone(&wib_offset()).date_naive()
}

pub fn wib_day_num(ts_ms: i64) -> i64 {
    (ts_ms + i64::from(WIB_SECS) * 1_000).div_euclid(86_400_000)
}

pub fn cas_date_range(from: NaiveDate, to: NaiveDate) -> Vec<NaiveDate> {
    let mut out = Vec::new();
    let mut cur = from;
    while cur <= to {
        out.push(cur);
        cur += Duration::days(1);
    }
    out
}

pub fn as_of_date(date: NaiveDate, now: DateTime<Utc>) -> DateTime<Utc> {
    let (_, end) = wib_day_range(date);
    if end > now {
        now
    } else {
        end - Duration::milliseconds(1)
    }
}

pub fn validate_date_range(
    from_str: &str,
    to_str: &str,
    now: DateTime<Utc>,
) -> Result<(NaiveDate, NaiveDate), AppError> {
    let today = wib_date_of(now);
    let to = parse_date(to_str, "Tanggal akhir")?;
    let from = parse_date(from_str, "Tanggal awal")?;
    if to > today {
        return Err(AppError::bad_request("Tanggal akhir belum berjalan."));
    }
    if from > to {
        return Err(AppError::bad_request(
            "Tanggal awal harus sebelum tanggal akhir.",
        ));
    }
    let days = (to - from).num_days() + 1;
    if days > CAS_MAX_RANGE_DAYS {
        return Err(AppError::payload_too_large(
            "Rentang maksimal melebihi batas. Persempit filter tanggal.",
        ));
    }
    Ok((from, to))
}

fn decimal_to_f64(d: Decimal) -> Option<f64> {
    d.to_f64()
}

pub fn mean_with_coverage_decimal(values: &[Option<Decimal>]) -> (Option<Decimal>, CasMeanDto) {
    let mut sum = Decimal::ZERO;
    let mut valid = 0usize;
    for v in values.iter().flatten() {
        sum += *v;
        valid += 1;
    }
    let mean = if valid > 0 {
        Some(sum / Decimal::from(valid as u64))
    } else {
        None
    };
    let dto = CasMeanDto {
        value: mean.and_then(decimal_to_f64),
        valid,
        applicable: values.len(),
    };
    (mean, dto)
}

#[derive(Clone, Debug, PartialEq)]
pub struct MeterPoint {
    pub at: DateTime<Utc>,
    pub value: Decimal,
}

#[derive(Clone, Debug, PartialEq)]
pub struct MeterEventInput {
    pub at: DateTime<Utc>,
    pub before: Option<Decimal>,
    pub after: Decimal,
}

#[derive(Clone, Debug, PartialEq)]
pub struct MeterSegment {
    pub from: DateTime<Utc>,
    pub to: DateTime<Utc>,
    pub increment: Decimal,
    pub hours: Decimal,
    pub estimated: bool,
    pub flagged: bool,
}

#[derive(Clone, Debug)]
struct CombinedPoint {
    at_ms: i64,
    at: DateTime<Utc>,
    before: Option<Decimal>,
    after: Decimal,
}

pub fn meter_segments(readings: &[MeterPoint], events: &[MeterEventInput]) -> Vec<MeterSegment> {
    // Match TS order: events mapped first, then readings, sorted ascending by timestamp.
    let mut points: Vec<CombinedPoint> = Vec::with_capacity(events.len() + readings.len());
    for ev in events {
        points.push(CombinedPoint {
            at_ms: ev.at.timestamp_millis(),
            at: ev.at,
            before: ev.before,
            after: ev.after,
        });
    }
    for r in readings {
        points.push(CombinedPoint {
            at_ms: r.at.timestamp_millis(),
            at: r.at,
            before: Some(r.value),
            after: r.value,
        });
    }
    points.sort_by_key(|p| p.at_ms);

    let ms_per_hour = Decimal::from(3_600_000_i64);
    let mut out = Vec::new();
    for pair in points.windows(2) {
        let prev = &pair[0];
        let curr = &pair[1];
        let Some(curr_before) = curr.before else {
            continue;
        };
        let elapsed_ms = curr.at_ms - prev.at_ms;
        if elapsed_ms <= 0 {
            continue;
        }
        let hours = Decimal::from(elapsed_ms) / ms_per_hour;
        let increment = curr_before - prev.after;
        let flagged = increment < Decimal::ZERO;
        let estimated = wib_day_num(curr.at_ms) - wib_day_num(prev.at_ms) > 1;
        out.push(MeterSegment {
            from: prev.at,
            to: curr.at,
            increment,
            hours,
            estimated,
            flagged,
        });
    }
    out
}

pub fn weighted_utilization(segments: &[MeterSegment]) -> Option<f64> {
    let mut total_inc = Decimal::ZERO;
    let mut total_hours = Decimal::ZERO;
    for seg in segments {
        if !seg.flagged {
            total_inc += seg.increment;
            total_hours += seg.hours;
        }
    }
    if total_hours > Decimal::ZERO {
        ((total_inc / total_hours) * Decimal::from(100)).to_f64()
    } else {
        None
    }
}

pub fn applies_on(unit: &EquipmentRow, date: NaiveDate) -> bool {
    unit.effective_from <= date && unit.retired_on.is_none_or(|ret| ret > date)
}

#[derive(Clone, Debug, Default)]
pub struct UnitDaily {
    pub values: Vec<Option<Decimal>>,
    pub estimated: Vec<bool>,
    pub intervals: Vec<MeterSegment>,
}

pub fn compute_daily_values(
    metric: &str,
    units: &[EquipmentRow],
    dates: &[NaiveDate],
    points: &[TrendPointRow],
    prior_map: &HashMap<String, Vec<PriorRunningHoursRow>>,
    events: &[MeterEventRow],
) -> HashMap<String, UnitDaily> {
    let index: HashMap<NaiveDate, usize> = dates.iter().enumerate().map(|(i, d)| (*d, i)).collect();
    let mut result: HashMap<String, UnitDaily> = units
        .iter()
        .map(|u| {
            (
                u.id.clone(),
                UnitDaily {
                    values: vec![None; dates.len()],
                    estimated: vec![false; dates.len()],
                    intervals: Vec::new(),
                },
            )
        })
        .collect();

    let mut by_unit: HashMap<&str, Vec<&TrendPointRow>> = HashMap::new();
    for p in points {
        by_unit.entry(p.equipment_id.as_str()).or_default().push(p);
    }

    if metric != "running_hours" {
        for (unit_id, rows) in by_unit {
            if let Some(entry) = result.get_mut(unit_id) {
                for r in rows {
                    if let Some(&idx) = index.get(&r.business_date) {
                        entry.values[idx] = Some(r.value);
                    }
                }
            }
        }
        return result;
    }

    let twenty_four = Decimal::from(24_i64);
    for u in units {
        let mut combined_readings = Vec::new();
        if let Some(prior_rows) = prior_map.get(&u.id) {
            for p in prior_rows {
                combined_readings.push(MeterPoint {
                    at: p.measured_at,
                    value: p.running_hours,
                });
            }
        }
        if let Some(cur_rows) = by_unit.get(u.id.as_str()) {
            for p in cur_rows {
                combined_readings.push(MeterPoint {
                    at: p.measured_at,
                    value: p.value,
                });
            }
        }
        let unit_events: Vec<MeterEventInput> = events
            .iter()
            .filter(|e| e.equipment_id == u.id)
            .map(|e| MeterEventInput {
                at: e.occurred_at,
                before: e.meter_before,
                after: e.meter_after,
            })
            .collect();

        let segments = meter_segments(&combined_readings, &unit_events);
        let mut increments = vec![Decimal::ZERO; dates.len()];
        let mut hours = vec![Decimal::ZERO; dates.len()];
        let entry = result.get_mut(&u.id).expect("unit pre-inserted");
        for seg in segments {
            let end_date = wib_date_of(seg.to);
            let Some(&idx) = index.get(&end_date) else {
                continue;
            };
            if !seg.flagged {
                increments[idx] += seg.increment;
                hours[idx] += seg.hours;
                if seg.estimated {
                    entry.estimated[idx] = true;
                }
            }
            entry.intervals.push(seg);
        }
        for i in 0..dates.len() {
            if hours[i] > Decimal::ZERO {
                let days = hours[i] / twenty_four;
                entry.values[i] = Some(increments[i] / days);
            }
        }
    }

    result
}

pub fn compute_threshold_lines(
    units: &[EquipmentRow],
    dates: &[NaiveDate],
    rows: &[ThresholdRow],
    now: DateTime<Utc>,
) -> HashMap<String, Vec<Option<Decimal>>> {
    let ats: Vec<DateTime<Utc>> = dates.iter().map(|d| as_of_date(*d, now)).collect();
    let mut out = HashMap::with_capacity(units.len());
    for u in units {
        let vals = ats
            .iter()
            .map(|&at| {
                let eq_match = rows.iter().find(|r| {
                    r.scope_type == "equipment" && r.scope_id == u.id && r.effective_from <= at
                });
                let area_match = rows.iter().find(|r| {
                    r.scope_type == "area" && r.scope_id == u.area_id && r.effective_from <= at
                });
                eq_match.or(area_match).map(|r| r.value)
            })
            .collect();
        out.insert(u.id.clone(), vals);
    }
    out
}

pub fn compute_reference_line(
    label: &str,
    units: &[&EquipmentRow],
    dates: &[NaiveDate],
    threshold_rows: &[ThresholdRow],
    now: DateTime<Utc>,
) -> Option<ReferenceLineDto> {
    if units.is_empty() {
        return None;
    }
    let owned_units: Vec<EquipmentRow> = units.iter().map(|u| (*u).clone()).collect();
    let map = compute_threshold_lines(&owned_units, dates, threshold_rows, now);
    let first = map.get(&units[0].id)?;
    if !first.iter().any(Option::is_some) {
        return None;
    }
    let normalized_first: Vec<Option<Decimal>> =
        first.iter().map(|v| v.map(|d| d.normalize())).collect();
    let all_equal = units.iter().all(|u| {
        map.get(&u.id).is_some_and(|line| {
            line.len() == normalized_first.len()
                && line
                    .iter()
                    .zip(&normalized_first)
                    .all(|(a, b)| a.map(|d| d.normalize()) == *b)
        })
    });
    if !all_equal {
        return None;
    }
    Some(ReferenceLineDto {
        label: label.to_string(),
        values: first.iter().map(|v| v.and_then(decimal_to_f64)).collect(),
    })
}

pub struct TrendsComputationInput<'a> {
    pub def: &'a MetricDef,
    pub scope: &'a str,
    pub from: NaiveDate,
    pub to: NaiveDate,
    pub dates: &'a [NaiveDate],
    pub area_id: Option<&'a str>,
    pub focus: Option<&'a EquipmentRow>,
    pub units: &'a [EquipmentRow],
    pub daily: &'a HashMap<String, UnitDaily>,
    pub thresholds: &'a [ThresholdRow],
    pub now: DateTime<Utc>,
}

pub fn compute_trends_from_data(input: TrendsComputationInput<'_>) -> TrendResultDto {
    let date_strings: Vec<String> = input
        .dates
        .iter()
        .map(|d| d.format("%Y-%m-%d").to_string())
        .collect();
    let members: Vec<&EquipmentRow> = if let Some(aid) = input.area_id {
        input.units.iter().filter(|u| u.area_id == aid).collect()
    } else {
        input.units.iter().collect()
    };

    if members.is_empty() {
        return TrendResultDto {
            metric: input.def.id.to_string(),
            label: input.def.label.to_string(),
            unit: input.def.unit.to_string(),
            scope: input.scope.to_string(),
            from: input.from.format("%Y-%m-%d").to_string(),
            to: input.to.format("%Y-%m-%d").to_string(),
            dates: date_strings,
            area_id: input.area_id.map(ToString::to_string),
            equipment_id: input.focus.map(|u| u.id.clone()),
            not_applicable: true,
            series: Vec::new(),
            reference: None,
            flagged: Vec::new(),
            units: Vec::new(),
        };
    }

    let build_unit_series = |u: &EquipmentRow| -> TrendSeriesDto {
        let d = input.daily.get(&u.id).expect("unit daily exists");
        let applicable_vals: Vec<Option<Decimal>> = d
            .values
            .iter()
            .enumerate()
            .filter(|(i, _)| applies_on(u, input.dates[*i]))
            .map(|(_, v)| *v)
            .collect();
        let (_, period) = mean_with_coverage_decimal(&applicable_vals);
        TrendSeriesDto {
            id: u.id.clone(),
            label: u.display_sec.clone(),
            role: "unit".into(),
            values: d
                .values
                .iter()
                .map(|v| v.and_then(decimal_to_f64))
                .collect(),
            estimated: d.estimated.clone(),
            coverage: None,
            period,
            utilization: weighted_utilization(&d.intervals),
        }
    };

    let build_mean_series =
        |id: String, label: String, role: &str, group: &[&EquipmentRow]| -> TrendSeriesDto {
            let mut daily_means: Vec<Option<Decimal>> = Vec::with_capacity(input.dates.len());
            let mut coverage = Vec::with_capacity(input.dates.len());
            let mut estimated = Vec::with_capacity(input.dates.len());
            for (i, date) in input.dates.iter().enumerate() {
                let vals: Vec<Option<Decimal>> = group
                    .iter()
                    .filter(|u| applies_on(u, *date))
                    .map(|u| input.daily.get(&u.id).expect("daily").values[i])
                    .collect();
                let (mean_dec, cov) = mean_with_coverage_decimal(&vals);
                daily_means.push(mean_dec);
                coverage.push(CoveragePoint {
                    valid: cov.valid,
                    applicable: cov.applicable,
                });
                estimated.push(
                    group
                        .iter()
                        .any(|u| input.daily.get(&u.id).expect("daily").estimated[i]),
                );
            }
            let applicable_daily: Vec<Option<Decimal>> = daily_means
                .iter()
                .zip(&coverage)
                .filter(|(_, c)| c.applicable > 0)
                .map(|(v, _)| *v)
                .collect();
            let (_, period) = mean_with_coverage_decimal(&applicable_daily);
            let utilization = if input.def.id == "running_hours" {
                let all_ivs: Vec<MeterSegment> = group
                    .iter()
                    .flat_map(|u| {
                        input
                            .daily
                            .get(&u.id)
                            .expect("daily")
                            .intervals
                            .iter()
                            .cloned()
                    })
                    .collect();
                weighted_utilization(&all_ivs)
            } else {
                None
            };
            TrendSeriesDto {
                id,
                label,
                role: role.into(),
                values: daily_means
                    .into_iter()
                    .map(|v| v.and_then(decimal_to_f64))
                    .collect(),
                estimated,
                coverage: Some(coverage),
                period,
                utilization,
            }
        };

    let all_units_refs: Vec<&EquipmentRow> = input.units.iter().collect();
    let pressure = input.def.id == "pressure";
    let series: Vec<TrendSeriesDto> = if pressure {
        let targets: Vec<&EquipmentRow> = if let Some(f) = input.focus {
            vec![f]
        } else {
            members.clone()
        };
        targets.into_iter().map(build_unit_series).collect()
    } else {
        match input.scope {
            "plant" => vec![build_mean_series(
                "plant".into(),
                "Rata-rata plant".into(),
                "plant",
                &all_units_refs,
            )],
            "area" => {
                let aid = input.area_id.expect("area_id required");
                vec![
                    build_mean_series(
                        format!("area:{aid}"),
                        format!("Rata-rata {}", area_label(aid)),
                        "area",
                        &members,
                    ),
                    build_mean_series(
                        "plant".into(),
                        "Rata-rata plant".into(),
                        "plant",
                        &all_units_refs,
                    ),
                ]
            }
            "unit" => {
                let f = input.focus.expect("focus required");
                let aid = input.area_id.expect("area_id required");
                vec![
                    build_unit_series(f),
                    build_mean_series(
                        format!("area:{aid}"),
                        format!("Rata-rata {}", area_label(aid)),
                        "area",
                        &members,
                    ),
                    build_mean_series(
                        "plant".into(),
                        "Rata-rata plant".into(),
                        "plant",
                        &all_units_refs,
                    ),
                ]
            }
            _ => {
                let aid = input.area_id.expect("area_id required");
                let mut out: Vec<TrendSeriesDto> =
                    members.iter().map(|u| build_unit_series(u)).collect();
                out.push(build_mean_series(
                    format!("area:{aid}"),
                    format!("Rata-rata {}", area_label(aid)),
                    "area",
                    &members,
                ));
                out
            }
        }
    };

    let shown: Vec<&EquipmentRow> = if let Some(f) = input.focus {
        vec![f]
    } else {
        members.clone()
    };
    let lined: Vec<&EquipmentRow> = if pressure {
        vec![input.focus.unwrap_or(members[0])]
    } else if input.scope == "plant" {
        Vec::new()
    } else {
        shown.clone()
    };
    let reference = input.def.threshold_label.and_then(|label| {
        compute_reference_line(label, &lined, input.dates, input.thresholds, input.now)
    });

    let mut flagged = Vec::new();
    for u in shown {
        let d = input.daily.get(&u.id).expect("unit daily exists");
        for iv in &d.intervals {
            if iv.flagged {
                flagged.push(FlaggedIntervalDto {
                    equipment_id: u.id.clone(),
                    sec: u.display_sec.clone(),
                    from: iv.from.to_rfc3339_opts(SecondsFormat::Millis, true),
                    to: iv.to.to_rfc3339_opts(SecondsFormat::Millis, true),
                    increment: iv.increment.to_f64().unwrap_or(0.0),
                });
            }
        }
    }

    TrendResultDto {
        metric: input.def.id.to_string(),
        label: input.def.label.to_string(),
        unit: input.def.unit.to_string(),
        scope: input.scope.to_string(),
        from: input.from.format("%Y-%m-%d").to_string(),
        to: input.to.format("%Y-%m-%d").to_string(),
        dates: date_strings,
        area_id: input.area_id.map(ToString::to_string),
        equipment_id: input.focus.map(|u| u.id.clone()),
        not_applicable: false,
        series,
        reference,
        flagged,
        units: members
            .into_iter()
            .map(|u| UnitRefDto {
                id: u.id.clone(),
                sec: u.display_sec.clone(),
            })
            .collect(),
    }
}

pub fn compute_pressure_margins_from_data(
    from: NaiveDate,
    to: NaiveDate,
    dates: &[NaiveDate],
    vessels: &[EquipmentRow],
    daily: &HashMap<String, UnitDaily>,
    thresholds: &[ThresholdRow],
    now: DateTime<Utc>,
) -> PressureMarginsDto {
    let minimum = compute_threshold_lines(vessels, dates, thresholds, now);
    let date_strings: Vec<String> = dates
        .iter()
        .map(|d| d.format("%Y-%m-%d").to_string())
        .collect();
    let rows = vessels
        .iter()
        .map(|u| PressureMarginRowDto {
            area_id: u.area_id.clone(),
            label: area_label(&u.area_id).to_string(),
            equipment_id: u.id.clone(),
            sec: u.display_sec.clone(),
            values: daily
                .get(&u.id)
                .map(|d| {
                    d.values
                        .iter()
                        .map(|v| v.and_then(decimal_to_f64))
                        .collect()
                })
                .unwrap_or_else(|| vec![None; dates.len()]),
            minimum: minimum
                .get(&u.id)
                .map(|m| m.iter().map(|v| v.and_then(decimal_to_f64)).collect())
                .unwrap_or_else(|| vec![None; dates.len()]),
        })
        .collect();
    PressureMarginsDto {
        from: from.format("%Y-%m-%d").to_string(),
        to: to.format("%Y-%m-%d").to_string(),
        dates: date_strings,
        rows,
    }
}

async fn resolve_trend_inputs(
    pool: &PgPool,
    req: &TrendsRequest,
    from: NaiveDate,
    to: NaiveDate,
) -> Result<
    (
        MetricDef,
        Option<String>,
        Option<EquipmentRow>,
        Vec<EquipmentRow>,
    ),
    AppError,
> {
    let def = metric_def(&req.metric)
        .ok_or_else(|| AppError::bad_request("Metric trend tidak dikenal."))?;
    let scope = req.scope.as_str();
    if !matches!(scope, "plant" | "area" | "unit" | "units") {
        return Err(AppError::bad_request("Scope trend tidak dikenal."));
    }
    let pressure = def.id == "pressure";
    if pressure && scope == "plant" {
        return Err(AppError::bad_request(
            "Tekanan PV tidak dirata-rata lintas area; pilih area atau unit.",
        ));
    }

    let mut resolved_area: Option<String> = None;
    let mut focus: Option<EquipmentRow> = None;
    if scope == "unit" {
        let eq_id = req.equipment_id.as_deref().unwrap_or("").trim();
        let unit = fetch_equipment_by_id(pool, eq_id)
            .await
            .map_err(|_| AppError::internal("Gagal membaca aset."))?
            .ok_or_else(|| AppError::not_found("Aset tidak ditemukan."))?;
        if !req.allowed_areas.iter().any(|a| a == &unit.area_id) {
            return Err(AppError::not_found("Aset tidak ditemukan."));
        }
        if unit.kind != def.kind {
            return Err(AppError::bad_request(format!(
                "{} tidak berlaku untuk aset ini.",
                def.label
            )));
        }
        resolved_area = Some(unit.area_id.clone());
        focus = Some(unit);
    } else if scope != "plant" {
        let aid = req.area_id.as_deref().unwrap_or("").trim();
        if aid.is_empty() || !req.allowed_areas.iter().any(|a| a == aid) {
            return Err(AppError::not_found("Area tidak ditemukan."));
        }
        resolved_area = Some(aid.to_string());
    }

    let area_list: Vec<String> = if !pressure && scope != "units" {
        req.allowed_areas.clone()
    } else {
        vec![resolved_area.clone().unwrap_or_default()]
    };
    let loaded = fetch_units_during(pool, &area_list, from, to)
        .await
        .map_err(|_| AppError::internal("Gagal membaca daftar aset."))?;
    let mut units: Vec<EquipmentRow> = loaded.into_iter().filter(|u| u.kind == def.kind).collect();
    if let Some(ref f) = focus
        && !units.iter().any(|u| u.id == f.id)
    {
        units.push(f.clone());
    }

    Ok((def, resolved_area, focus, units))
}

async fn load_daily_and_thresholds(
    pool: &PgPool,
    def: &MetricDef,
    units: &[EquipmentRow],
    from: NaiveDate,
    to: NaiveDate,
    dates: &[NaiveDate],
) -> Result<(HashMap<String, UnitDaily>, Vec<ThresholdRow>), AppError> {
    let unit_ids: Vec<String> = units.iter().map(|u| u.id.clone()).collect();
    let area_ids: Vec<String> = units
        .iter()
        .map(|u| u.area_id.clone())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();

    let (from_start, _) = wib_day_range(from);
    let (_, to_end) = wib_day_range(to);
    let after_ts = from_start - Duration::days(1);
    let until_ts = to_end + Duration::days(1);

    let points =
        fetch_verified_trend_points(pool, def.column, &unit_ids, from, to, after_ts, until_ts)
            .await
            .map_err(|_| AppError::internal("Gagal membaca data trend."))?;

    let (prior_map, events) = if def.id == "running_hours" && !unit_ids.is_empty() {
        let lookback_start = after_ts - Duration::days(LOOKBACK_DAYS);
        let prior = fetch_prior_running_hours(pool, &unit_ids, from, lookback_start, from_start)
            .await
            .map_err(|_| AppError::internal("Gagal membaca bacaan hour-meter sebelumnya."))?;
        let evs = fetch_meter_events(pool, &unit_ids, to_end)
            .await
            .map_err(|_| AppError::internal("Gagal membaca meter event."))?;
        (prior, evs)
    } else {
        (HashMap::new(), Vec::new())
    };

    let thresholds = if let Some(param) = def.threshold_param {
        fetch_thresholds(pool, param, &area_ids, &unit_ids)
            .await
            .map_err(|_| AppError::internal("Gagal membaca threshold."))?
    } else {
        Vec::new()
    };

    let daily = compute_daily_values(def.id, units, dates, &points, &prior_map, &events);
    Ok((daily, thresholds))
}

pub async fn query_trends(
    pool: &PgPool,
    req: &TrendsRequest,
    now: DateTime<Utc>,
) -> Result<TrendResultDto, AppError> {
    let (from, to) = validate_date_range(&req.from, &req.to, now)?;
    let dates = cas_date_range(from, to);
    let (def, area_id, focus, units) = resolve_trend_inputs(pool, req, from, to).await?;

    let (daily, thresholds) =
        load_daily_and_thresholds(pool, &def, &units, from, to, &dates).await?;
    Ok(compute_trends_from_data(TrendsComputationInput {
        def: &def,
        scope: &req.scope,
        from,
        to,
        dates: &dates,
        area_id: area_id.as_deref(),
        focus: focus.as_ref(),
        units: &units,
        daily: &daily,
        thresholds: &thresholds,
        now,
    }))
}

pub async fn query_pressure_margins(
    pool: &PgPool,
    req: &PressureMarginsRequest,
    now: DateTime<Utc>,
) -> Result<PressureMarginsDto, AppError> {
    let (from, to) = validate_date_range(&req.from, &req.to, now)?;
    let dates = cas_date_range(from, to);
    let loaded = fetch_units_during(pool, &req.allowed_areas, from, to)
        .await
        .map_err(|_| AppError::internal("Gagal membaca daftar pressure vessel."))?;
    let area_order: HashMap<&str, usize> = req
        .allowed_areas
        .iter()
        .enumerate()
        .map(|(i, a)| (a.as_str(), i))
        .collect();
    let mut vessels: Vec<EquipmentRow> =
        loaded.into_iter().filter(|u| u.kind == "vessel").collect();
    vessels.sort_by_key(|u| {
        area_order
            .get(u.area_id.as_str())
            .copied()
            .unwrap_or(usize::MAX)
    });

    let def = metric_def("pressure").expect("pressure metric exists");
    let (daily, thresholds) =
        load_daily_and_thresholds(pool, &def, &vessels, from, to, &dates).await?;
    Ok(compute_pressure_margins_from_data(
        from,
        to,
        &dates,
        &vessels,
        &daily,
        &thresholds,
        now,
    ))
}

fn opt_text(v: Option<&str>) -> ExportCell {
    match v {
        Some(s) if !s.is_empty() => ExportCell::String(s.to_string()),
        _ => ExportCell::Empty,
    }
}

fn opt_decimal(v: Option<Decimal>) -> ExportCell {
    match v.and_then(decimal_to_f64) {
        Some(n) => ExportCell::Number(n),
        None => ExportCell::Empty,
    }
}

fn opt_time(v: Option<DateTime<Utc>>) -> ExportCell {
    match v {
        Some(dt) => ExportCell::DateTimeWib(dt.to_rfc3339_opts(SecondsFormat::Millis, true)),
        None => ExportCell::Empty,
    }
}

fn kind_title(kind: &str) -> &str {
    match kind {
        "inspections" => "Bacaan inspeksi",
        "breakdowns" => "Breakdown",
        "trend" => "Trend",
        "watchlist" => "Watchlist",
        _ => kind,
    }
}

fn build_workbook_request(
    req: &DirectExportRequest,
    from: NaiveDate,
    to: NaiveDate,
    data_sheet: ExportSheet,
    notes: Vec<(String, String)>,
    now: DateTime<Utc>,
) -> ExportWorkbookRequest {
    let row_count = data_sheet.rows.len();
    let mut info_rows = vec![
        vec![
            ExportCell::BoldString("Jenis export".into()),
            ExportCell::String(kind_title(&req.kind).into()),
        ],
        vec![
            ExportCell::BoldString("Rentang tanggal".into()),
            ExportCell::String(format!(
                "{} s.d. {}",
                from.format("%Y-%m-%d"),
                to.format("%Y-%m-%d")
            )),
        ],
        vec![
            ExportCell::BoldString("Filter".into()),
            ExportCell::String(if req.filter_summary.trim().is_empty() {
                "Semua area dalam akses Anda".into()
            } else {
                req.filter_summary.clone()
            }),
        ],
        vec![
            ExportCell::BoldString("Jumlah baris".into()),
            ExportCell::Number(row_count as f64),
        ],
        vec![
            ExportCell::BoldString("Dibuat".into()),
            ExportCell::DateTimeWib(now.to_rfc3339_opts(SecondsFormat::Millis, true)),
        ],
        vec![
            ExportCell::BoldString("Dibuat oleh".into()),
            ExportCell::String(req.actor_name.clone()),
        ],
        vec![
            ExportCell::BoldString("Zona waktu".into()),
            ExportCell::String("Semua kolom waktu dalam UTC+7.".into()),
        ],
        vec![
            ExportCell::BoldString("Sumber".into()),
            ExportCell::String(
                "TQ-CMMS Compressed Air Supply. Bacaan = revisi terkini dari inspeksi yang sudah dikirim; draft tidak ikut."
                    .into(),
            ),
        ],
    ];
    for (k, v) in notes {
        info_rows.push(vec![ExportCell::BoldString(k), opt_text(Some(&v))]);
    }
    ExportWorkbookRequest {
        sheets: vec![
            data_sheet,
            ExportSheet {
                name: "Info".into(),
                headers: Vec::new(),
                widths: vec![18.0, 100.0],
                sticky_rows: 0,
                rows: info_rows,
            },
        ],
    }
}

pub fn inspections_sheet(
    rows: &[VerifiedReadingRow],
    units: &HashMap<&str, &EquipmentRow>,
) -> ExportSheet {
    let data_rows = rows
        .iter()
        .map(|r| {
            let sec = units
                .get(r.equipment_id.as_str())
                .map(|u| u.display_sec.as_str());
            let status_txt = r.status.as_deref().map(status_label);
            let cond_txt = r.condensate.as_deref().map(condensate_label);
            vec![
                ExportCell::Date(r.business_date.format("%Y-%m-%d").to_string()),
                ExportCell::DateTimeWib(r.measured_at.to_rfc3339_opts(SecondsFormat::Millis, true)),
                opt_text(Some(area_label(&r.area_id))),
                opt_text(sec),
                opt_text(Some(kind_label(&r.kind))),
                opt_text(status_txt),
                opt_decimal(r.pressure_bar),
                opt_decimal(r.element_outlet_c),
                opt_decimal(r.output_c),
                opt_decimal(r.running_hours),
                opt_decimal(r.pdp_c),
                opt_decimal(r.inlet_c),
                opt_decimal(r.outlet_c),
                opt_text(cond_txt),
                opt_text(r.remarks.as_deref()),
                opt_text(r.raw_mill.as_deref()),
                opt_text(r.cooling_tower.as_deref()),
                opt_decimal(r.flow),
                opt_text(Some(&r.session_id)),
                ExportCell::Number(f64::from(r.revision)),
                opt_text(Some(&r.submitted_by_name)),
            ]
        })
        .collect();

    ExportSheet {
        name: "Data".into(),
        headers: vec![
            "Tanggal",
            "Waktu ukur",
            "Area",
            "Aset",
            "Jenis",
            "Status",
            "PV (bar)",
            "Element Outlet (°C)",
            "Output CX (°C)",
            "Running hours (jam)",
            "PDP (°C)",
            "Inlet AY (°C)",
            "Outlet AY (°C)",
            "Condensate",
            "Catatan",
            "Raw Mill",
            "Cooling Tower",
            "Flow",
            "ID sesi",
            "Revisi",
            "Dikirim oleh",
        ]
        .into_iter()
        .map(String::from)
        .collect(),
        widths: vec![
            11.0, 16.0, 22.0, 12.0, 14.0, 11.0, 9.0, 11.0, 11.0, 12.0, 9.0, 9.0, 9.0, 11.0, 30.0,
            9.0, 11.0, 8.0, 38.0, 7.0, 20.0,
        ],
        sticky_rows: 1,
        rows: data_rows,
    }
}

pub fn breakdowns_sheet(rows: &[BreakdownExportRow]) -> ExportSheet {
    let data_rows = rows
        .iter()
        .map(|e| {
            let duration = e.ended_at.map(|ended| {
                let diff_ms = ended.timestamp_millis() - e.started_at.timestamp_millis();
                ((diff_ms as f64) / 36_000.0).round() / 100.0
            });
            vec![
                opt_text(Some(area_label(&e.area_id))),
                opt_text(Some(&e.sec)),
                opt_text(Some(kind_label(&e.kind))),
                ExportCell::DateTimeWib(e.started_at.to_rfc3339_opts(SecondsFormat::Millis, true)),
                opt_time(e.ended_at),
                match duration {
                    Some(d) => ExportCell::Number(d),
                    None => ExportCell::Empty,
                },
                ExportCell::String(if e.ended_at.is_some() {
                    "Solved".into()
                } else {
                    "Aktif".into()
                }),
                opt_text(Some(&e.reason)),
                opt_text(Some(&e.pic)),
                opt_text(e.action.as_deref()),
                opt_text(e.remarks.as_deref()),
                opt_text(e.resolution_action.as_deref()),
                opt_text(e.resolved_by.as_deref()),
                opt_text(Some(&e.opened_by_name)),
                opt_text(e.closed_by_name.as_deref()),
            ]
        })
        .collect();

    ExportSheet {
        name: "Data".into(),
        headers: vec![
            "Area",
            "Aset",
            "Jenis",
            "Mulai",
            "Selesai",
            "Durasi (jam)",
            "Status",
            "Alasan",
            "PIC",
            "Tindakan",
            "Catatan",
            "Tindakan penyelesaian",
            "Diselesaikan oleh",
            "Dibuka oleh",
            "Ditutup oleh",
        ]
        .into_iter()
        .map(String::from)
        .collect(),
        widths: vec![
            22.0, 12.0, 14.0, 16.0, 16.0, 11.0, 9.0, 30.0, 18.0, 30.0, 30.0, 30.0, 18.0, 18.0, 18.0,
        ],
        sticky_rows: 1,
        rows: data_rows,
    }
}

pub fn watchlist_sheet(rows: &[WatchlistExportRow]) -> ExportSheet {
    let data_rows = rows
        .iter()
        .map(|w| {
            vec![
                opt_text(Some(area_label(&w.area_id))),
                opt_text(Some(&w.sec)),
                opt_text(Some(watch_parameter_label(&w.parameter))),
                opt_text(Some(&w.finding)),
                ExportCell::DateTimeWib(w.started_at.to_rfc3339_opts(SecondsFormat::Millis, true)),
                opt_text(Some(&w.pic)),
                opt_text(w.recommended_action.as_deref()),
                opt_text(w.condition.as_deref()),
                ExportCell::String(if w.status == "open" {
                    "Terbuka".into()
                } else {
                    "Ditutup".into()
                }),
                opt_time(w.closed_at),
                opt_text(w.close_reason.as_deref()),
                opt_text(w.closed_by_name.as_deref()),
                opt_text(Some(&w.created_by_name)),
            ]
        })
        .collect();

    ExportSheet {
        name: "Data".into(),
        headers: vec![
            "Area",
            "Aset",
            "Parameter",
            "Temuan",
            "Mulai",
            "PIC",
            "Rekomendasi",
            "Kondisi terkini",
            "Status",
            "Ditutup",
            "Alasan tutup",
            "Ditutup oleh",
            "Dicatat oleh",
        ]
        .into_iter()
        .map(String::from)
        .collect(),
        widths: vec![
            22.0, 12.0, 16.0, 36.0, 16.0, 18.0, 30.0, 30.0, 9.0, 16.0, 30.0, 18.0, 18.0,
        ],
        sticky_rows: 1,
        rows: data_rows,
    }
}

pub fn trend_sheet_and_notes(trend: &TrendResultDto) -> (ExportSheet, Vec<(String, String)>) {
    let means: Vec<&TrendSeriesDto> = trend
        .series
        .iter()
        .filter(|s| s.coverage.is_some())
        .collect();
    let mut headers = vec!["Tanggal".to_string()];
    for s in &trend.series {
        headers.push(format!("{} ({})", s.label, trend.unit));
    }
    for s in &means {
        headers.push(format!("{}: unit valid", s.label));
    }
    if let Some(ref tr) = trend.reference {
        headers.push(format!("{} (bar)", tr.label));
    }
    if trend.metric == "running_hours" {
        headers.push("Estimasi rata-rata".to_string());
    }

    let mut widths = vec![11.0];
    widths.extend(trend.series.iter().map(|_| 16.0));
    widths.extend(means.iter().map(|_| 14.0));
    widths.push(14.0);
    widths.push(12.0);

    let rows = trend
        .dates
        .iter()
        .enumerate()
        .map(|(i, date)| {
            let mut row = vec![ExportCell::Date(date.clone())];
            for s in &trend.series {
                row.push(match s.values.get(i).copied().flatten() {
                    Some(v) => ExportCell::Number((v * 1000.0).round() / 1000.0),
                    None => ExportCell::Empty,
                });
            }
            for s in &means {
                let cov = &s.coverage.as_ref().expect("coverage filtered")[i];
                row.push(ExportCell::String(format!(
                    "{}/{}",
                    cov.valid, cov.applicable
                )));
            }
            if let Some(ref tr) = trend.reference {
                row.push(match tr.values.get(i).copied().flatten() {
                    Some(v) => ExportCell::Number(v),
                    None => ExportCell::Empty,
                });
            }
            if trend.metric == "running_hours" {
                let any_est = trend
                    .series
                    .iter()
                    .any(|s| s.estimated.get(i).copied().unwrap_or(false));
                row.push(if any_est {
                    ExportCell::String("Ya".into())
                } else {
                    ExportCell::Empty
                });
            }
            row
        })
        .collect();

    let mut notes = vec![
        ("Metric".to_string(), format!("{} ({})", trend.label, trend.unit)),
        (
            "Metode".to_string(),
            "Rata-rata area dan plant berbobot per equipment (bukan rata-rata dari rata-rata area). Hari tanpa bacaan valid dibiarkan kosong, tidak dianggap 0.".to_string(),
        ),
    ];
    if trend.metric == "running_hours" {
        notes.push((
            "Running hours".to_string(),
            "Laju per hari dari interval hour meter yang berakhir pada tanggal itu. Interval lebih dari satu hari adalah estimasi rata-rata. Interval negatif tanpa meter event ditandai dan tidak dihitung.".to_string(),
        ));
    }
    if trend.not_applicable {
        notes.push((
            "Catatan".to_string(),
            "Metric tidak berlaku untuk scope ini.".to_string(),
        ));
    }

    (
        ExportSheet {
            name: "Data".into(),
            headers,
            widths,
            sticky_rows: 1,
            rows,
        },
        notes,
    )
}

pub async fn select_export_units(
    pool: &PgPool,
    req: &DirectExportRequest,
    from: NaiveDate,
    to: NaiveDate,
) -> Result<Vec<EquipmentRow>, AppError> {
    let areas = if let Some(ref area) = req.area_id {
        if !req.allowed_areas.contains(area) {
            return Err(AppError::not_found("Area tidak ditemukan."));
        }
        std::slice::from_ref(area)
    } else {
        &req.allowed_areas
    };
    let mut units = fetch_units_during(pool, areas, from, to)
        .await
        .map_err(|_| AppError::internal("Gagal membaca daftar aset export."))?;
    units.retain(|u| {
        req.equipment_kind.as_deref().is_none_or(|k| u.kind == k)
            && req.equipment_id.as_deref().is_none_or(|id| u.id == id)
    });
    if req.equipment_id.is_some() && units.is_empty() {
        return Err(AppError::not_found("Aset tidak ditemukan."));
    }
    Ok(units)
}

pub async fn query_direct_export_workbook(
    pool: &PgPool,
    req: &DirectExportRequest,
    max_rows: usize,
    now: DateTime<Utc>,
    selected_units: Option<Vec<EquipmentRow>>,
) -> Result<(ExportWorkbookRequest, usize), AppError> {
    if !matches!(
        req.kind.as_str(),
        "inspections" | "breakdowns" | "trend" | "watchlist"
    ) {
        return Err(AppError::not_found("Jenis export tidak dikenal."));
    }
    let (from, to) = validate_date_range(&req.from, &req.to, now)?;
    let (from_start, _) = wib_day_range(from);
    let (_, to_end) = wib_day_range(to);
    let limit_plus_one = i64::try_from(max_rows.saturating_add(1)).unwrap_or(i64::MAX);

    let (data_sheet, notes) = if req.kind == "trend" {
        let trend_req = TrendsRequest {
            metric: req.metric.clone().unwrap_or_default(),
            scope: req.scope.clone().unwrap_or_else(|| "plant".to_string()),
            from: req.from.clone(),
            to: req.to.clone(),
            allowed_areas: req.allowed_areas.clone(),
            area_id: req.area_id.clone(),
            equipment_id: req.equipment_id.clone(),
        };
        let trend = query_trends(pool, &trend_req, now).await?;
        trend_sheet_and_notes(&trend)
    } else {
        let units = match selected_units {
            Some(units) => units,
            None => select_export_units(pool, req, from, to).await?,
        };
        let unit_ids: Vec<String> = units.iter().map(|u| u.id.clone()).collect();
        let unit_map: HashMap<&str, &EquipmentRow> =
            units.iter().map(|u| (u.id.as_str(), u)).collect();

        match req.kind.as_str() {
            "inspections" => {
                let rows = fetch_verified_readings_for_export(
                    pool,
                    VerifiedExportQuery {
                        unit_ids: &unit_ids,
                        from,
                        to,
                        after_ts: from_start - Duration::days(1),
                        until_ts: to_end + Duration::days(1),
                        status_filter: req.status.as_deref(),
                        limit_plus_one,
                    },
                )
                .await
                .map_err(|_| AppError::internal("Gagal membaca data inspeksi export."))?;
                if rows.len() > max_rows {
                    return Err(AppError::payload_too_large(
                        "Jumlah baris export melebihi batas maksimum.",
                    ));
                }
                (inspections_sheet(&rows, &unit_map), Vec::new())
            }
            "breakdowns" => {
                let rows = fetch_breakdowns_for_export(
                    pool,
                    &unit_ids,
                    from_start,
                    to_end,
                    limit_plus_one,
                )
                .await
                .map_err(|_| AppError::internal("Gagal membaca data breakdown export."))?;
                if rows.len() > max_rows {
                    return Err(AppError::payload_too_large(
                        "Jumlah baris export melebihi batas maksimum.",
                    ));
                }
                (breakdowns_sheet(&rows), Vec::new())
            }
            _ => {
                let rows =
                    fetch_watchlist_for_export(pool, &unit_ids, from_start, to_end, limit_plus_one)
                        .await
                        .map_err(|_| AppError::internal("Gagal membaca data watchlist export."))?;
                if rows.len() > max_rows {
                    return Err(AppError::payload_too_large(
                        "Jumlah baris export melebihi batas maksimum.",
                    ));
                }
                (watchlist_sheet(&rows), Vec::new())
            }
        }
    };

    let row_count = data_sheet.rows.len();
    if row_count > max_rows {
        return Err(AppError::payload_too_large(
            "Jumlah baris export melebihi batas maksimum.",
        ));
    }
    let workbook = build_workbook_request(req, from, to, data_sheet, notes, now);
    Ok((workbook, row_count))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    use calamine::{Data, Reader, Xlsx};

    use crate::services::excel_export::build_workbook;

    #[tokio::test]
    async fn export_reuses_an_empty_asset_selection() {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .connect_lazy("postgres://test:test@127.0.0.1/plant_compressed_air")
            .unwrap();
        pool.close().await;
        let req = DirectExportRequest {
            kind: "inspections".into(),
            from: "2026-12-01".into(),
            to: "2026-12-02".into(),
            allowed_areas: vec!["rmk1-process".into()],
            area_id: Some("rmk1-process".into()),
            equipment_kind: Some("compressor".into()),
            equipment_id: None,
            status: None,
            metric: None,
            scope: None,
            actor_name: "Budi".into(),
            filter_summary: "Area RMK 1 Process, Kompresor".into(),
        };
        let now = "2026-12-16T00:30:00Z".parse().unwrap();

        // A region can legitimately have no matching assets. Re-querying the closed pool would fail.
        let (workbook, rows) =
            query_direct_export_workbook(&pool, &req, 100, now, Some(Vec::new()))
                .await
                .unwrap();
        assert_eq!(rows, 0);
        assert!(workbook.sheets[0].rows.is_empty());
    }

    fn d(s: &str) -> Decimal {
        s.parse().expect("valid decimal literal")
    }

    fn close(actual: Option<f64>, expected: f64, digits: i32) {
        let val = actual.expect("expected finite value");
        let factor = 10_f64.powi(digits);
        assert_eq!((val * factor).round() / factor, expected);
    }

    #[test]
    fn golden_mean_and_wib_date_boundaries_match_contracts() {
        let (_, c1) = mean_with_coverage_decimal(&[Some(d("80")), Some(d("90")), None]);
        assert_eq!(c1.value, Some(85.0));
        assert_eq!((c1.valid, c1.applicable), (2, 3));

        let (_, c2) = mean_with_coverage_decimal(&[Some(d("-10")), Some(d("4"))]);
        assert_eq!(c2.value, Some(-3.0));

        let (_, c3) = mean_with_coverage_decimal(&[Some(d("0")), None]);
        assert_eq!(c3.value, Some(0.0));
        assert_eq!((c3.valid, c3.applicable), (1, 2));

        let (_, c4) = mean_with_coverage_decimal(&[None, None]);
        assert_eq!(c4.value, None);
        assert_eq!((c4.valid, c4.applicable), (0, 2));

        // 2026-12-31T17:00:00Z is 2027-01-01 00:00:00 WIB (year boundary).
        let boundary = Utc.with_ymd_and_hms(2026, 12, 31, 17, 0, 0).unwrap();
        assert_eq!(
            wib_date_of(boundary),
            NaiveDate::from_ymd_opt(2027, 1, 1).unwrap()
        );
        let range = cas_date_range(
            NaiveDate::from_ymd_opt(2026, 12, 30).unwrap(),
            NaiveDate::from_ymd_opt(2027, 1, 2).unwrap(),
        );
        assert_eq!(range.len(), 4);
    }

    #[test]
    fn golden_meter_segments_and_utilization_match_uat22_and_uat35() {
        // UAT-35: 120 h over 144 h = 83.33% and 20 h/day, estimated = true.
        let r1 = Utc.with_ymd_and_hms(2026, 12, 1, 1, 0, 0).unwrap();
        let r2 = Utc.with_ymd_and_hms(2026, 12, 7, 1, 0, 0).unwrap();
        let ivs = meter_segments(
            &[
                MeterPoint {
                    at: r1,
                    value: d("1000"),
                },
                MeterPoint {
                    at: r2,
                    value: d("1120"),
                },
            ],
            &[],
        );
        assert_eq!(ivs.len(), 1);
        assert_eq!(ivs[0].increment, d("120"));
        assert_eq!(ivs[0].hours, d("144"));
        assert!(ivs[0].estimated);
        assert!(!ivs[0].flagged);
        close(weighted_utilization(&ivs), 83.33, 2);

        // UAT-22: negative delta without meter event is flagged and excluded.
        let t1 = Utc.with_ymd_and_hms(2026, 12, 1, 1, 0, 0).unwrap();
        let t2 = Utc.with_ymd_and_hms(2026, 12, 2, 1, 0, 0).unwrap();
        let bad = meter_segments(
            &[
                MeterPoint {
                    at: t1,
                    value: d("1000"),
                },
                MeterPoint {
                    at: t2,
                    value: d("20"),
                },
            ],
            &[],
        );
        assert!(bad[0].flagged);
        assert_eq!(bad[0].increment, d("-980"));
        assert_eq!(weighted_utilization(&bad), None);

        // Meter reset event unflags and yields 12h + 20h over 24h = 133.33%.
        let ev_at = Utc.with_ymd_and_hms(2026, 12, 1, 13, 0, 0).unwrap();
        let fixed = meter_segments(
            &[
                MeterPoint {
                    at: t1,
                    value: d("1000"),
                },
                MeterPoint {
                    at: t2,
                    value: d("20"),
                },
            ],
            &[MeterEventInput {
                at: ev_at,
                before: Some(d("1012")),
                after: Decimal::ZERO,
            }],
        );
        assert_eq!(fixed.len(), 2);
        assert!(!fixed[0].flagged && !fixed[1].flagged);
        assert_eq!(fixed[0].increment, d("12"));
        assert_eq!(fixed[1].increment, d("20"));
        close(weighted_utilization(&fixed), 133.33, 2);

        // Multiple meter events + missing before preserves remaining intervals.
        let d1 = Utc.with_ymd_and_hms(2026, 12, 1, 0, 0, 0).unwrap();
        let d2 = Utc.with_ymd_and_hms(2026, 12, 2, 0, 0, 0).unwrap();
        let d3 = Utc.with_ymd_and_hms(2026, 12, 3, 0, 0, 0).unwrap();
        let d4 = Utc.with_ymd_and_hms(2026, 12, 4, 0, 0, 0).unwrap();
        let multi = meter_segments(
            &[
                MeterPoint {
                    at: d1,
                    value: d("100"),
                },
                MeterPoint {
                    at: d4,
                    value: d("15"),
                },
            ],
            &[
                MeterEventInput {
                    at: d2,
                    before: Some(d("120")),
                    after: Decimal::ZERO,
                },
                MeterEventInput {
                    at: d3,
                    before: Some(d("20")),
                    after: Decimal::ZERO,
                },
            ],
        );
        assert_eq!(
            multi.iter().map(|m| m.increment).collect::<Vec<_>>(),
            vec![d("20"), d("20"), d("15")]
        );
        close(weighted_utilization(&multi), 76.39, 2);
    }

    #[test]
    fn golden_trends_pressure_margins_and_direct_xlsx_roundtrip() {
        let d1 = NaiveDate::from_ymd_opt(2026, 12, 1).unwrap();
        let d2 = NaiveDate::from_ymd_opt(2026, 12, 2).unwrap();
        let dates = vec![d1, d2];
        let now = Utc.with_ymd_and_hms(2026, 12, 3, 0, 0, 0).unwrap();

        let cx1 = EquipmentRow {
            id: "u1".into(),
            area_id: "rmk1-process".into(),
            display_sec: "D31-CX1".into(),
            kind: "compressor".into(),
            effective_from: d1,
            retired_on: None,
        };
        let cx2 = EquipmentRow {
            id: "u2".into(),
            area_id: "rmk1-process".into(),
            display_sec: "D31-CX2".into(),
            kind: "compressor".into(),
            effective_from: d1,
            retired_on: None,
        };
        let cx3 = EquipmentRow {
            id: "u3".into(),
            area_id: "rmk2-process".into(),
            display_sec: "D35-CX1".into(),
            kind: "compressor".into(),
            effective_from: d2, // starts on day 2 only!
            retired_on: None,
        };

        let units = vec![cx1.clone(), cx2.clone(), cx3.clone()];
        let points = vec![
            TrendPointRow {
                equipment_id: "u1".into(),
                business_date: d1,
                measured_at: Utc.with_ymd_and_hms(2026, 12, 1, 1, 0, 0).unwrap(),
                value: d("80.25"),
            },
            TrendPointRow {
                equipment_id: "u1".into(),
                business_date: d2,
                measured_at: Utc.with_ymd_and_hms(2026, 12, 2, 1, 0, 0).unwrap(),
                value: d("84.25"),
            },
            TrendPointRow {
                equipment_id: "u2".into(),
                business_date: d1,
                measured_at: Utc.with_ymd_and_hms(2026, 12, 1, 1, 0, 0).unwrap(),
                value: d("90.25"),
            },
            TrendPointRow {
                equipment_id: "u3".into(),
                business_date: d2,
                measured_at: Utc.with_ymd_and_hms(2026, 12, 2, 1, 0, 0).unwrap(),
                value: d("100.25"),
            },
        ];
        let thresholds = vec![ThresholdRow {
            scope_type: "area".into(),
            scope_id: "rmk1-process".into(),
            value: d("110"),
            effective_from: Utc.with_ymd_and_hms(2026, 11, 1, 0, 0, 0).unwrap(),
        }];

        let daily = compute_daily_values("output_c", &units, &dates, &points, &HashMap::new(), &[]);
        let def = metric_def("output_c").unwrap();
        let trend = compute_trends_from_data(TrendsComputationInput {
            def: &def,
            scope: "area",
            from: d1,
            to: d2,
            dates: &dates,
            area_id: Some("rmk1-process"),
            focus: None,
            units: &units,
            daily: &daily,
            thresholds: &thresholds,
            now,
        });

        assert!(!trend.not_applicable);
        assert_eq!(trend.series.len(), 2); // area + plant
        assert_eq!(trend.series[0].id, "area:rmk1-process");
        // Day 1 RMK1: avg(80.25, 90.25) = 85.25; Day 2 RMK1: u2 null -> 84.25 (1/2)
        assert_eq!(trend.series[0].values, vec![Some(85.25), Some(84.25)]);
        assert_eq!(
            trend.series[0].coverage.as_ref().unwrap(),
            &vec![
                CoveragePoint {
                    valid: 2,
                    applicable: 2
                },
                CoveragePoint {
                    valid: 1,
                    applicable: 2
                }
            ]
        );
        // Day 2 plant weighted by equipment: avg(u1=84.25, u3=100.25) = 92.25 (2/3)
        assert_eq!(trend.series[1].values, vec![Some(85.25), Some(92.25)]);
        assert_eq!(
            trend.reference.as_ref().unwrap().values,
            vec![Some(110.0), Some(110.0)]
        );

        // Empty area returns not_applicable=true.
        let empty_trend = compute_trends_from_data(TrendsComputationInput {
            def: &def,
            scope: "area",
            from: d1,
            to: d2,
            dates: &dates,
            area_id: Some("jetty-process"),
            focus: None,
            units: &units,
            daily: &daily,
            thresholds: &thresholds,
            now,
        });
        assert!(empty_trend.not_applicable);
        assert!(empty_trend.series.is_empty());

        // Pressure margins step threshold check.
        let pv = EquipmentRow {
            id: "pv1".into(),
            area_id: "rmk1-non-process".into(),
            display_sec: "D32-PV1".into(),
            kind: "vessel".into(),
            effective_from: d1,
            retired_on: None,
        };
        let pv_pts = vec![TrendPointRow {
            equipment_id: "pv1".into(),
            business_date: d1,
            measured_at: Utc.with_ymd_and_hms(2026, 12, 1, 1, 0, 0).unwrap(),
            value: d("8.3"),
        }];
        let pv_thresh = vec![
            ThresholdRow {
                scope_type: "equipment".into(),
                scope_id: "pv1".into(),
                value: d("8.6"),
                effective_from: Utc.with_ymd_and_hms(2026, 12, 2, 0, 0, 0).unwrap(),
            },
            ThresholdRow {
                scope_type: "area".into(),
                scope_id: "rmk1-non-process".into(),
                value: d("8.5"),
                effective_from: Utc.with_ymd_and_hms(2026, 11, 1, 0, 0, 0).unwrap(),
            },
        ];
        let pv_daily = compute_daily_values(
            "pressure",
            std::slice::from_ref(&pv),
            &dates,
            &pv_pts,
            &HashMap::new(),
            &[],
        );
        let margins = compute_pressure_margins_from_data(
            d1,
            d2,
            &dates,
            std::slice::from_ref(&pv),
            &pv_daily,
            &pv_thresh,
            now,
        );
        assert_eq!(margins.rows.len(), 1);
        assert_eq!(margins.rows[0].values, vec![Some(8.3), None]);
        assert_eq!(margins.rows[0].minimum, vec![Some(8.5), Some(8.6)]);

        // Direct XLSX inspections + trend round-trip via rust_xlsxwriter + calamine (UAT-44 safe).
        let reading = VerifiedReadingRow {
            business_date: d1,
            measured_at: Utc.with_ymd_and_hms(2026, 12, 1, 1, 30, 0).unwrap(),
            area_id: "rmk1-process".into(),
            equipment_id: "u1".into(),
            kind: "compressor".into(),
            status: Some("load".into()),
            pressure_bar: None,
            element_outlet_c: Some(d("82.125")),
            output_c: Some(d("80.25")),
            running_hours: Some(d("1234.5")),
            pdp_c: None,
            inlet_c: None,
            outlet_c: None,
            condensate: Some("normal".into()),
            remarks: Some("=CMD('calc')".into()),
            raw_mill: Some("run".into()),
            cooling_tower: Some("stop".into()),
            flow: Some(d("100.5")),
            session_id: "sess-1".into(),
            revision: 1,
            submitted_by_name: "Budi".into(),
        };
        let mut umap = HashMap::new();
        umap.insert(cx1.id.as_str(), &cx1);
        let sheet = inspections_sheet(&[reading], &umap);
        let dir_req = DirectExportRequest {
            kind: "inspections".into(),
            from: "2026-12-01".into(),
            to: "2026-12-02".into(),
            allowed_areas: vec!["rmk1-process".into()],
            area_id: None,
            equipment_kind: None,
            equipment_id: None,
            status: None,
            metric: None,
            scope: None,
            actor_name: "Budi".into(),
            filter_summary: "".into(),
        };
        let wb_req = build_workbook_request(&dir_req, d1, d2, sheet, Vec::new(), now);
        let xlsx = build_workbook(&wb_req, 50_000).unwrap();
        let mut reader = Xlsx::new(Cursor::new(xlsx)).unwrap();
        let data_ws = reader.worksheet_range("Data").unwrap();
        assert_eq!(data_ws.height(), 2);
        assert_eq!(
            data_ws.get((1, 14)),
            Some(&Data::String("=CMD('calc')".into()))
        );
        assert_eq!(data_ws.get((1, 7)), Some(&Data::Float(82.125)));
        let info_ws = reader.worksheet_range("Info").unwrap();
        assert_eq!(
            info_ws.get((0, 1)),
            Some(&Data::String("Bacaan inspeksi".into()))
        );

        let (trend_sheet, trend_notes) = trend_sheet_and_notes(&trend);
        assert_eq!(trend_sheet.rows.len(), 2);
        assert_eq!(trend_notes.len(), 2);
        let bd = BreakdownExportRow {
            area_id: "rmk1-process".into(),
            sec: "D31-CX1".into(),
            kind: "compressor".into(),
            started_at: Utc.with_ymd_and_hms(2026, 12, 1, 1, 0, 0).unwrap(),
            ended_at: Some(Utc.with_ymd_and_hms(2026, 12, 1, 3, 30, 0).unwrap()),
            reason: "@SUM(A1)".into(),
            pic: "Andi".into(),
            action: None,
            remarks: None,
            resolution_action: None,
            resolved_by: None,
            opened_by_name: "Budi".into(),
            closed_by_name: Some("Budi".into()),
        };
        let bd_sheet = breakdowns_sheet(&[bd]);
        assert_eq!(bd_sheet.rows.len(), 1);
    }
}
