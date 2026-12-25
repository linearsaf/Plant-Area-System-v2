// Bag Filter age snapshot, dashboard insights, and portal summary calculations.
// Parity target: packages/contracts/src/index.ts and packages/bag-core/src/{index,insights}.ts.
use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::{DateTime, Datelike, Duration, FixedOffset, NaiveDate, SecondsFormat, TimeZone, Utc};
use plant_common::errors::AppError;
use sqlx::PgPool;

use crate::db::bag_filter::{
    CurrentInstallRow, QuarterlyHistoryRow, RecentBatchRow, WoComplianceRow,
    fetch_current_installations_for_codes, fetch_equipment_last_updated, fetch_equipment_positions,
    fetch_quarterly_history, fetch_recent_batches, fetch_weekly_batch_times, fetch_wo_compliance,
    fetch_yearly_replacement_counts,
};
use crate::models::bag_filter::{
    BagActivityItemDto, BagDashboardDto, BagDashboardRequest, BagEquipmentConfigDto,
    BagEquipmentSideDto, BagPortalSummaryDto, BagPortalSummaryRequest, BagPriorityDto,
    BagSnapshotDto, BagSnapshotRequest, DashboardCompartmentLoadDto, DashboardPerEquipmentDto,
    PortalAttentionGroupDto, PortalAttentionItemDto, PortalSummaryActionDto,
    PortalSummaryActivityDto, PortalSummaryActivityWeekDto, PortalSummaryHeadlineDto,
    PortalSummaryMetricDto, PortalSummaryRecentDto, QuarterlySeriesDto, SnapshotPositionDto,
    WoComplianceDto, YearlyReplacementsDto,
};

const WIB_SECS: i32 = 7 * 3_600;
const WIB_OFFSET_MS: i64 = 7 * 3_600_000;
pub const BAG_AGE_INTERVAL_DAYS: i64 = 210;
pub const BAG_AGE_SCALE_DAYS: i64 = 6 * BAG_AGE_INTERVAL_DAYS;
pub const BAG_WARNING_DAYS: i64 = BAG_AGE_SCALE_DAYS - BAG_AGE_INTERVAL_DAYS;
const EQUIPMENT_CODES: [&str; 6] = [
    "561-BF1", "562-BF1", "421-BF1", "422-BF1", "L61-BF1", "L62-BF1",
];

fn wib_offset() -> FixedOffset {
    FixedOffset::east_opt(WIB_SECS).expect("valid UTC+7 offset")
}

fn wib_midnight_utc(year: i32) -> Result<DateTime<Utc>, AppError> {
    let naive = NaiveDate::from_ymd_opt(year, 1, 1)
        .and_then(|d| d.and_hms_opt(0, 0, 0))
        .ok_or_else(|| AppError::bad_request("Tahun tidak valid."))?;
    let local = wib_offset()
        .from_local_datetime(&naive)
        .single()
        .ok_or_else(|| AppError::bad_request("Tahun tidak valid."))?;
    Ok(local.with_timezone(&Utc))
}

pub fn wib_year(now_ms: i64) -> i32 {
    let dt =
        DateTime::<Utc>::from_timestamp_millis(now_ms + WIB_OFFSET_MS).unwrap_or_else(Utc::now);
    dt.year()
}

pub fn iso_millis(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn iso_millis_from_ms(ms: i64) -> String {
    DateTime::<Utc>::from_timestamp_millis(ms)
        .map(iso_millis)
        .unwrap_or_else(|| iso_millis(Utc::now()))
}

pub fn build_equipment_config(code: &str) -> Option<BagEquipmentConfigDto> {
    if !EQUIPMENT_CODES.contains(&code) {
        return None;
    }
    let is_56 = matches!(code, "561-BF1" | "562-BF1");
    let is_l6 = matches!(code, "L61-BF1" | "L62-BF1");
    let per_side: u32 = if is_56 {
        12
    } else if is_l6 {
        8
    } else {
        15
    };
    let rows: u32 = if is_l6 { 16 } else { 17 };
    let side_a_name = if is_56 {
        "Utara"
    } else if is_l6 {
        "Timur"
    } else {
        "A"
    };
    let side_b_name = if is_56 {
        "Selatan"
    } else if is_l6 {
        "Barat"
    } else {
        "B"
    };
    let labels_a = (1..=per_side)
        .map(|n| {
            if is_56 || is_l6 {
                n.to_string()
            } else {
                format!("{n}A")
            }
        })
        .collect();
    let labels_b = (1..=per_side)
        .map(|n| {
            if is_56 || is_l6 {
                (per_side * 2 + 1 - n).to_string()
            } else {
                format!("{n}B")
            }
        })
        .collect();

    Some(BagEquipmentConfigDto {
        code: code.to_string(),
        per_side,
        compartments: per_side * 2,
        rows,
        columns: if is_56 { "HGFEDCBA" } else { "ABCDEFGH" }.to_string(),
        bags_per_compartment: rows * 8,
        color_scale_days: BAG_AGE_SCALE_DAYS as u32,
        row_divider_after: Some(if is_l6 { 8 } else { 9 }),
        centered_labels: true,
        sides: vec![
            BagEquipmentSideDto {
                name: side_a_name.to_string(),
                labels: labels_a,
                descending_rows: true,
            },
            BagEquipmentSideDto {
                name: side_b_name.to_string(),
                labels: labels_b,
                descending_rows: false,
            },
        ],
    })
}

fn allowed_catalog(codes: &[String]) -> Vec<BagEquipmentConfigDto> {
    let wanted: HashSet<&str> = codes.iter().map(String::as_str).collect();
    EQUIPMENT_CODES
        .iter()
        .filter(|code| wanted.contains(**code))
        .filter_map(|code| build_equipment_config(code))
        .collect()
}

pub fn age_hours(installed_at_ms: i64, now_ms: i64) -> i64 {
    if now_ms <= installed_at_ms {
        0
    } else {
        (now_ms - installed_at_ms) / 3_600_000
    }
}

pub fn age_bucket(hours: i64) -> usize {
    let h = hours.max(0);
    ((h / (BAG_AGE_INTERVAL_DAYS * 24)) as usize).min(6)
}

#[derive(Clone, Debug)]
pub struct BagAgeLoad {
    pub code: String,
    pub installed: i64,
    pub older1260: i64,
    pub warning: i64,
}

fn load_share(count: i64, installed: i64) -> f64 {
    if installed > 0 {
        count as f64 / installed as f64
    } else {
        0.0
    }
}

pub fn pick_priority(units: &[BagAgeLoad]) -> BagPriorityDto {
    let mut ranked = units.to_vec();
    ranked.sort_by(|a, b| {
        load_share(b.older1260, b.installed)
            .total_cmp(&load_share(a.older1260, a.installed))
            .then_with(|| b.older1260.cmp(&a.older1260))
            .then_with(|| {
                load_share(b.warning, b.installed).total_cmp(&load_share(a.warning, a.installed))
            })
            .then_with(|| b.warning.cmp(&a.warning))
    });
    if let Some(first) = ranked.first() {
        if first.older1260 > 0 {
            return BagPriorityDto {
                level: "critical",
                code: Some(first.code.clone()),
                count: first.older1260,
                installed: first.installed,
            };
        }
        if first.warning > 0 {
            return BagPriorityDto {
                level: "warning",
                code: Some(first.code.clone()),
                count: first.warning,
                installed: first.installed,
            };
        }
    }
    BagPriorityDto {
        level: "healthy",
        code: None,
        count: 0,
        installed: 0,
    }
}

fn display_compartment(eq: &BagEquipmentConfigDto, side: &str, compartment: i32) -> String {
    if compartment < 1 {
        return String::new();
    }
    let idx = (compartment - 1) as usize;
    eq.sides
        .iter()
        .find(|s| s.name == side)
        .and_then(|s| s.labels.get(idx))
        .cloned()
        .unwrap_or_default()
}

pub fn format_percent_id(value: f64) -> String {
    let safe = if value.is_finite() { value } else { 0.0 };
    let rounded = (safe * 10.0).round() / 10.0;
    let normalized = if rounded == 0.0 { 0.0 } else { rounded };
    let formatted = format!("{normalized:.1}").replace('.', ",");
    format!("{formatted}%")
}

fn encode_uri_component(input: &str) -> String {
    const UNRESERVED: &[u8] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()";
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        if UNRESERVED.contains(&byte) {
            out.push(byte as char);
        } else {
            use std::fmt::Write;
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WibWeekWindow {
    pub start: String,
    pub start_ms: i64,
    pub end_ms: i64,
}

pub fn wib_week_starts(now_ms: i64, count: usize) -> Vec<WibWeekWindow> {
    let wib_dt =
        DateTime::<Utc>::from_timestamp_millis(now_ms + WIB_OFFSET_MS).unwrap_or_else(Utc::now);
    let days_from_monday = i64::from(wib_dt.weekday().num_days_from_monday());
    let current_monday = wib_dt.date_naive() - Duration::days(days_from_monday);

    let mut weeks = Vec::with_capacity(count);
    for i in 0..count {
        let weeks_ago = (count - 1 - i) as i64;
        let monday = current_monday - Duration::weeks(weeks_ago);
        let monday_midnight_wib = monday.and_hms_opt(0, 0, 0).expect("valid midnight");
        let start_ms = monday_midnight_wib.and_utc().timestamp_millis() - WIB_OFFSET_MS;
        let end_ms = start_ms + 7 * 86_400_000;
        weeks.push(WibWeekWindow {
            start: monday.format("%Y-%m-%d").to_string(),
            start_ms,
            end_ms,
        });
    }
    weeks
}

pub struct DashboardComputationInput<'a> {
    pub catalog: &'a [BagEquipmentConfigDto],
    pub year: i32,
    pub current_year: i32,
    pub now_ms: i64,
    pub current_installs: &'a [CurrentInstallRow],
    pub history: &'a [QuarterlyHistoryRow],
    pub wo_rows: &'a [WoComplianceRow],
    pub recent: &'a [RecentBatchRow],
}

pub fn compute_dashboard_from_data(input: DashboardComputationInput<'_>) -> BagDashboardDto {
    let mut distribution = [0_i64; 7];
    let mut per_equipment: Vec<DashboardPerEquipmentDto> = input
        .catalog
        .iter()
        .map(|e| DashboardPerEquipmentDto {
            code: e.code.clone(),
            total: i64::from(e.compartments * e.bags_per_compartment),
            installed: 0,
            older900: 0,
            older1260: 0,
            distribution: [0; 7],
        })
        .collect();

    let catalog_idx: HashMap<&str, usize> = input
        .catalog
        .iter()
        .enumerate()
        .map(|(i, e)| (e.code.as_str(), i))
        .collect();

    #[derive(Clone)]
    struct LoadAcc {
        equipment_code: String,
        side: String,
        compartment: i32,
        installed: i64,
        older1260: i64,
        warning: i64,
        oldest_installed_at: String,
    }
    let mut compartment_loads: HashMap<(String, String, i32), LoadAcc> = HashMap::new();

    for p in input.current_installs {
        let Some(&eq_i) = catalog_idx.get(p.equipment_code.as_str()) else {
            continue;
        };
        let installed_str = iso_millis(p.installed_at);
        let hours = age_hours(p.installed_at.timestamp_millis(), input.now_ms);
        let bucket = age_bucket(hours);
        distribution[bucket] += 1;

        let target = &mut per_equipment[eq_i];
        target.installed += 1;
        target.distribution[bucket] += 1;
        if hours >= 900 * 24 {
            target.older900 += 1;
        }
        if hours >= BAG_AGE_SCALE_DAYS * 24 {
            target.older1260 += 1;
        }

        let key = (p.equipment_code.clone(), p.side.clone(), p.compartment);
        let load = compartment_loads.entry(key).or_insert_with(|| LoadAcc {
            equipment_code: p.equipment_code.clone(),
            side: p.side.clone(),
            compartment: p.compartment,
            installed: 0,
            older1260: 0,
            warning: 0,
            oldest_installed_at: installed_str.clone(),
        });
        if installed_str < load.oldest_installed_at {
            load.oldest_installed_at = installed_str;
        }
        load.installed += 1;
        if hours >= BAG_AGE_SCALE_DAYS * 24 {
            load.older1260 += 1;
        } else if hours >= BAG_WARNING_DAYS * 24 {
            load.warning += 1;
        }
    }

    let mut series: Vec<QuarterlySeriesDto> = (1..=4_u8)
        .map(|q| QuarterlySeriesDto {
            quarter: q,
            label: format!("Q{q}"),
            total: 0,
            brands: BTreeMap::new(),
        })
        .collect();
    let mut previous_total = 0_i64;
    for h in input.history {
        if h.year == input.year {
            if let Some(q_idx) = usize::try_from(h.quarter - 1).ok().filter(|idx| *idx < 4) {
                let q = &mut series[q_idx];
                q.total += h.total;
                let brand_key = h
                    .brand
                    .as_deref()
                    .filter(|b| !b.is_empty())
                    .unwrap_or("Belum tercatat")
                    .to_string();
                *q.brands.entry(brand_key).or_insert(0) += h.total;
            }
        } else {
            previous_total += h.total;
        }
    }

    let mut wo_compliance = WoComplianceDto {
        bags: 0,
        bags_with_wo: 0,
        batches: 0,
        batches_without_wo: 0,
    };
    for row in input.wo_rows {
        wo_compliance.bags += row.bags;
        wo_compliance.batches += row.batches;
        if row.has_wo {
            wo_compliance.bags_with_wo += row.bags;
        } else {
            wo_compliance.batches_without_wo += row.batches;
        }
    }

    let total: i64 = per_equipment.iter().map(|e| e.total).sum();
    let installed: i64 = per_equipment.iter().map(|e| e.installed).sum();
    let older900: i64 = per_equipment.iter().map(|e| e.older900).sum();
    let older1260: i64 = per_equipment.iter().map(|e| e.older1260).sum();

    let side_order = |code: &str, side: &str| -> usize {
        catalog_idx
            .get(code)
            .and_then(|&i| input.catalog[i].sides.iter().position(|s| s.name == side))
            .unwrap_or(usize::MAX)
    };
    let mut active_compartments: Vec<LoadAcc> = compartment_loads
        .into_values()
        .filter(|c| c.older1260 > 0 || c.warning > 0)
        .collect();
    active_compartments.sort_by(|a, b| {
        b.older1260
            .cmp(&a.older1260)
            .then_with(|| b.warning.cmp(&a.warning))
            .then_with(|| {
                catalog_idx
                    .get(a.equipment_code.as_str())
                    .cmp(&catalog_idx.get(b.equipment_code.as_str()))
            })
            .then_with(|| {
                side_order(&a.equipment_code, &a.side).cmp(&side_order(&b.equipment_code, &b.side))
            })
            .then_with(|| a.compartment.cmp(&b.compartment))
    });
    active_compartments.truncate(3);

    let compartments = active_compartments
        .into_iter()
        .map(|c| {
            let eq = &input.catalog[catalog_idx[c.equipment_code.as_str()]];
            let label = display_compartment(eq, &c.side, c.compartment);
            DashboardCompartmentLoadDto {
                equipment_code: c.equipment_code,
                side: c.side,
                compartment: c.compartment,
                installed: c.installed,
                older1260: c.older1260,
                warning: c.warning,
                oldest_installed_at: c.oldest_installed_at,
                label,
            }
        })
        .collect();

    let priority_inputs: Vec<BagAgeLoad> = per_equipment
        .iter()
        .map(|e| BagAgeLoad {
            code: e.code.clone(),
            installed: e.installed,
            older1260: e.older1260,
            warning: e.distribution[5],
        })
        .collect();
    let priority = pick_priority(&priority_inputs);
    let period_total: i64 = series.iter().map(|s| s.total).sum();

    let recent = input
        .recent
        .iter()
        .map(|r| BagActivityItemDto {
            id: r.id.clone(),
            equipment_code: r.equipment_code.clone(),
            wo: r.wo.clone(),
            reason: r.reason.clone(),
            brand: r.brand.clone(),
            position_count: r.position_count,
            actor_name: r.actor_name.clone(),
            installed_at: iso_millis(r.installed_at),
            created_at: iso_millis(r.created_at),
        })
        .collect();

    BagDashboardDto {
        server_time: iso_millis_from_ms(input.now_ms),
        year: input.year,
        current_year: input.current_year,
        total,
        installed,
        never_installed: total - installed,
        older900,
        older1260,
        distribution,
        per_equipment,
        compartments,
        wo_compliance,
        priority,
        series,
        period_total,
        previous_total,
        recent,
    }
}

pub struct PortalSummaryComputationInput<'a> {
    pub catalog: &'a [BagEquipmentConfigDto],
    pub read_only: bool,
    pub now_ms: i64,
    pub current_installs: &'a [CurrentInstallRow],
    pub recent: &'a [RecentBatchRow],
    pub weekly_times: &'a [DateTime<Utc>],
}

fn format_int_id(value: i64) -> String {
    let negative = value < 0;
    let digits = value.unsigned_abs().to_string();
    let len = digits.len();
    let mut out = String::with_capacity(len + len / 3 + usize::from(negative));
    if negative {
        out.push('-');
    }
    for (idx, ch) in digits.chars().enumerate() {
        if idx > 0 && (len - idx) % 3 == 0 {
            out.push('.');
        }
        out.push(ch);
    }
    out
}

pub fn compute_portal_summary_from_data(
    input: PortalSummaryComputationInput<'_>,
) -> BagPortalSummaryDto {
    let mut per_equipment: Vec<BagAgeLoad> = input
        .catalog
        .iter()
        .map(|e| BagAgeLoad {
            code: e.code.clone(),
            installed: 0,
            older1260: 0,
            warning: 0,
        })
        .collect();
    let catalog_idx: HashMap<&str, usize> = input
        .catalog
        .iter()
        .enumerate()
        .map(|(i, e)| (e.code.as_str(), i))
        .collect();

    for p in input.current_installs {
        let Some(&eq_i) = catalog_idx.get(p.equipment_code.as_str()) else {
            continue;
        };
        let hours = age_hours(p.installed_at.timestamp_millis(), input.now_ms);
        let target = &mut per_equipment[eq_i];
        target.installed += 1;
        if hours >= BAG_AGE_SCALE_DAYS * 24 {
            target.older1260 += 1;
        } else if hours >= BAG_WARNING_DAYS * 24 {
            target.warning += 1;
        }
    }

    let total: i64 = input
        .catalog
        .iter()
        .map(|e| i64::from(e.compartments * e.bags_per_compartment))
        .sum();
    let installed: i64 = per_equipment.iter().map(|e| e.installed).sum();
    let older1260: i64 = per_equipment.iter().map(|e| e.older1260).sum();
    let priority = pick_priority(&per_equipment);
    let primary_equipment = priority
        .code
        .clone()
        .or_else(|| per_equipment.first().map(|e| e.code.clone()));
    let warning: i64 = per_equipment.iter().map(|e| e.warning).sum();
    let safe = installed - older1260 - warning;

    let weeks = wib_week_starts(input.now_ms, 12);
    let mut counts = vec![0_i64; weeks.len()];
    for ts in input.weekly_times {
        let t = ts.timestamp_millis();
        if let Some(idx) = weeks.iter().position(|w| t >= w.start_ms && t < w.end_ms) {
            counts[idx] += 1;
        }
    }

    let pct = format_percent_id(if total > 0 {
        (installed as f64 / total as f64) * 100.0
    } else {
        0.0
    });
    let updated_at = input
        .recent
        .first()
        .map(|r| iso_millis(r.created_at))
        .unwrap_or_else(|| iso_millis_from_ms(input.now_ms));

    let mut attention = Vec::new();
    if let Some(code) = priority.code.as_ref().filter(|_| older1260 > 0) {
        attention.push(PortalAttentionItemDto {
            key: "bag-age".into(),
            group: PortalAttentionGroupDto {
                key: "bag-age",
                label: "Bag melewati batas umur",
                unit: "bag",
            },
            label: "Bag melewati batas umur".into(),
            value: older1260,
            severity: "danger",
            href: format!(
                "/bag-filter/equipment/{}?age={BAG_AGE_SCALE_DAYS}",
                code.to_lowercase()
            ),
            context: format!("Unit paling kritis {code} · {} bag", priority.count),
            action_label: "Buka peta",
        });
    }
    if warning > 0 {
        attention.push(PortalAttentionItemDto {
            key: "bag-warning".into(),
            group: PortalAttentionGroupDto {
                key: "bag-warning",
                label: "Bag mendekati batas umur",
                unit: "bag",
            },
            label: "Bag mendekati batas umur".into(),
            value: warning,
            severity: "warning",
            href: "/bag-filter".into(),
            context: format!(
                "{} unit terdampak",
                per_equipment.iter().filter(|e| e.warning > 0).count()
            ),
            action_label: "Lihat unit",
        });
    }
    if total > installed {
        attention.push(PortalAttentionItemDto {
            key: "bag-unrecorded".into(),
            group: PortalAttentionGroupDto {
                key: "bag-unrecorded",
                label: "Posisi bag belum tercatat",
                unit: "posisi",
            },
            label: "Posisi bag belum tercatat".into(),
            value: total - installed,
            severity: "warning",
            href: "/bag-filter".into(),
            context: "Umur pemasangan belum diketahui".into(),
            action_label: "Lihat unit",
        });
    }

    let recent = input
        .recent
        .iter()
        .take(5)
        .map(|item| {
            let brand = item
                .brand
                .as_deref()
                .filter(|b| !b.is_empty())
                .unwrap_or("Pabrikan belum diisi");
            let wo_suffix = if item.wo.is_empty() {
                String::new()
            } else {
                format!(" · WO {}", item.wo)
            };
            PortalSummaryRecentDto {
                id: item.id.clone(),
                title: format!("Penggantian {}", item.equipment_code),
                meta: format!("{brand} · {}{wo_suffix}", item.actor_name),
                at: iso_millis(item.created_at),
                href: format!(
                    "/bag-filter/equipment/{}?batch={}",
                    item.equipment_code.to_lowercase(),
                    encode_uri_component(&item.id)
                ),
                value: item.position_count,
                unit: "bag",
                anomaly: (!item.wo.chars().any(char::is_alphanumeric)).then_some("Tanpa WO"),
            }
        })
        .collect();

    let action = if input.read_only {
        None
    } else {
        primary_equipment
            .as_ref()
            .map(|code| PortalSummaryActionDto {
                label: "Catat penggantian",
                href: format!("/bag-filter/equipment/{}", code.to_lowercase()),
                icon: "plus",
            })
    };

    BagPortalSummaryDto {
        app_id: "bag-filter",
        updated_at,
        headline: PortalSummaryHeadlineDto {
            label: "Terpasang",
            value: installed,
            total,
            unit: "posisi",
            caption: if total > 0 {
                format!("{pct} posisi mempunyai catatan pemasangan aktif")
            } else {
                "Belum ada posisi bag tercatat".to_string()
            },
            href: Some("/bag-filter"),
        },
        health: serde_json::json!({
            "label": "Bag di bawah batas umur", "value": installed - older1260, "total": installed, "format": "percent",
            "caption": format!("{} bag tercatat dari {} posisi", format_int_id(installed), format_int_id(total)),
            "warning": (total > installed).then(|| format!("{} posisi belum tercatat", format_int_id(total - installed))),
            "segments": [
                {"label": "Aman", "value": safe, "tone": "accent"},
                {"label": "Mendekati batas", "value": warning, "tone": "warning"},
                {"label": "Kritis", "value": older1260, "tone": "danger"}
            ],
            "metrics": [
                {"label": "Bag ≥ 1.260 hari", "value": older1260, "tone": if older1260 > 0 { "danger" } else { "neutral" }},
                {"label": "Unit prioritas umur", "value": priority.code, "tone": if older1260 > 0 { "danger" } else if warning > 0 { "warning" } else { "neutral" }}
            ]
        }),
        metrics: vec![
            PortalSummaryMetricDto {
                key: "older1260",
                label: "Umur ≥ 1.260 hari",
                value: older1260,
                href: primary_equipment.as_ref().map(|code| {
                    format!(
                        "/bag-filter/equipment/{}?age={BAG_AGE_SCALE_DAYS}",
                        code.to_lowercase()
                    )
                }),
                tone: if older1260 > 0 { "danger" } else { "neutral" },
            },
            PortalSummaryMetricDto {
                key: "neverInstalled",
                label: "Belum tercatat",
                value: total - installed,
                href: Some("/bag-filter".to_string()),
                tone: "neutral",
            },
        ],
        attention,
        activity: PortalSummaryActivityDto {
            unit_singular: "catatan",
            weeks: weeks
                .into_iter()
                .zip(counts)
                .map(|(w, count)| PortalSummaryActivityWeekDto {
                    start: w.start,
                    count,
                })
                .collect(),
        },
        recent,
        action,
    }
}

pub async fn query_snapshot(
    pool: &PgPool,
    req: &BagSnapshotRequest,
    now_default_ms: i64,
) -> Result<BagSnapshotDto, AppError> {
    let config = build_equipment_config(req.code.trim())
        .ok_or_else(|| AppError::not_found("Equipment tidak ditemukan."))?;
    let now_ms = req.now_ms.unwrap_or(now_default_ms);
    let year = wib_year(now_ms);
    let previous_start = wib_midnight_utc(year - 1)?;
    let current_start = wib_midnight_utc(year)?;
    let next_start = wib_midnight_utc(year + 1)?;
    let max_installed =
        DateTime::<Utc>::from_timestamp_millis(now_ms + 60_000).unwrap_or_else(Utc::now);

    let (rows, counts, updated_at) = tokio::try_join!(
        fetch_equipment_positions(pool, &config.code),
        fetch_yearly_replacement_counts(
            pool,
            &config.code,
            previous_start,
            current_start,
            next_start,
            max_installed,
        ),
        fetch_equipment_last_updated(pool, &config.code),
    )
    .map_err(|err| {
        tracing::error!(error = %err, "bag_filter snapshot SQL query failed");
        AppError::internal("Gagal membaca snapshot Bag Filter.")
    })?;

    let positions: Vec<SnapshotPositionDto> = rows
        .into_iter()
        .map(|p| SnapshotPositionDto {
            side: p.side,
            compartment: p.compartment,
            column: p.column,
            row: p.row,
            id: p.id,
            batch_id: p.batch_id,
            installed_at: iso_millis(p.installed_at),
            brand: p.brand,
        })
        .collect();
    let recorded = positions.len();
    let total = config.compartments * config.bags_per_compartment;

    Ok(BagSnapshotDto {
        equipment: config,
        positions,
        recorded,
        total,
        server_time: iso_millis_from_ms(now_ms),
        updated_at: updated_at.map(iso_millis),
        yearly_replacements: YearlyReplacementsDto {
            year,
            total: counts.total,
            previous_year: year - 1,
            previous_total: counts.previous_total,
        },
    })
}

pub async fn query_dashboard(
    pool: &PgPool,
    req: &BagDashboardRequest,
    now_default_ms: i64,
) -> Result<BagDashboardDto, AppError> {
    let now_ms = req.now_ms.unwrap_or(now_default_ms);
    let current_year = wib_year(now_ms);
    if req.year < 2000 || req.year > current_year {
        return Err(AppError::bad_request(format!(
            "Tahun harus antara 2000 dan {current_year}."
        )));
    }
    let catalog = allowed_catalog(&req.codes);
    if catalog.is_empty() {
        return Ok(compute_dashboard_from_data(DashboardComputationInput {
            catalog: &catalog,
            year: req.year,
            current_year,
            now_ms,
            current_installs: &[],
            history: &[],
            wo_rows: &[],
            recent: &[],
        }));
    }

    let codes: Vec<String> = catalog.iter().map(|e| e.code.clone()).collect();
    let start = wib_midnight_utc(req.year - 1)?;
    let year_start = wib_midnight_utc(req.year)?;
    let end = wib_midnight_utc(req.year + 1)?;
    let max_installed =
        DateTime::<Utc>::from_timestamp_millis(now_ms + 60_000).unwrap_or_else(Utc::now);

    let (current_installs, history, wo_rows, recent) = tokio::try_join!(
        fetch_current_installations_for_codes(pool, &codes),
        fetch_quarterly_history(pool, &codes, start, end, max_installed),
        fetch_wo_compliance(pool, &codes, year_start, end, max_installed),
        fetch_recent_batches(pool, &codes, 12),
    )
    .map_err(|err| {
        tracing::error!(error = %err, "bag_filter dashboard SQL query failed");
        AppError::internal("Gagal membaca dashboard Bag Filter.")
    })?;

    Ok(compute_dashboard_from_data(DashboardComputationInput {
        catalog: &catalog,
        year: req.year,
        current_year,
        now_ms,
        current_installs: &current_installs,
        history: &history,
        wo_rows: &wo_rows,
        recent: &recent,
    }))
}

pub async fn query_portal_summary(
    pool: &PgPool,
    req: &BagPortalSummaryRequest,
    now_default_ms: i64,
) -> Result<BagPortalSummaryDto, AppError> {
    let now_ms = req.now_ms.unwrap_or(now_default_ms);
    let catalog = allowed_catalog(&req.codes);
    if catalog.is_empty() {
        let mut summary = compute_portal_summary_from_data(PortalSummaryComputationInput {
            catalog: &catalog,
            read_only: req.read_only,
            now_ms,
            current_installs: &[],
            recent: &[],
            weekly_times: &[],
        });
        if req.briefing {
            summary.activity.weeks.clear();
        }
        return Ok(summary);
    }

    let codes: Vec<String> = catalog.iter().map(|e| e.code.clone()).collect();
    let weeks = wib_week_starts(now_ms, 12);
    let week_start =
        DateTime::<Utc>::from_timestamp_millis(weeks[0].start_ms).unwrap_or_else(Utc::now);
    let week_end =
        DateTime::<Utc>::from_timestamp_millis(weeks[11].end_ms).unwrap_or_else(Utc::now);
    let max_installed =
        DateTime::<Utc>::from_timestamp_millis(now_ms + 60_000).unwrap_or_else(Utc::now);

    let (current_installs, recent, weekly_times) = tokio::try_join!(
        fetch_current_installations_for_codes(pool, &codes),
        fetch_recent_batches(pool, &codes, 5),
        async {
            if req.briefing {
                Ok(Vec::new())
            } else {
                fetch_weekly_batch_times(pool, &codes, week_start, week_end, max_installed).await
            }
        },
    )
    .map_err(|err| {
        tracing::error!(error = %err, "bag_filter portal summary SQL query failed");
        AppError::internal("Gagal membaca ringkasan portal Bag Filter.")
    })?;

    let mut summary = compute_portal_summary_from_data(PortalSummaryComputationInput {
        catalog: &catalog,
        read_only: req.read_only,
        now_ms,
        current_installs: &current_installs,
        recent: &recent,
        weekly_times: &weekly_times,
    });
    if req.briefing {
        summary.activity.weeks.clear();
    }
    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seven_age_buckets_and_hour_floor_match_contracts() {
        let now_ms: i64 = 1_800_000_000_000;
        let hour = 3_600_000;
        let day = 24 * hour;
        assert_eq!(age_hours(now_ms + 30_000, now_ms), 0);
        assert_eq!(age_hours(now_ms - 59 * 60_000, now_ms), 0);
        assert_eq!(age_hours(now_ms - day, now_ms), 24);

        let cases = [
            (0_i64, 0_usize),
            (209, 0),
            (210, 1),
            (419, 1),
            (420, 2),
            (630, 3),
            (840, 4),
            (1049, 4),
            (1050, 5),
            (1259, 5),
            (1260, 6),
            (1678, 6),
        ];
        for (days, expected_bucket) in cases {
            assert_eq!(age_bucket(days * 24), expected_bucket, "days={days}");
        }
    }

    #[test]
    fn pick_priority_matches_bag_dashboard_unit_fixtures() {
        let unit = |code: &str, installed: i64, older1260: i64, warning: i64| BagAgeLoad {
            code: code.to_string(),
            installed,
            older1260,
            warning,
        };

        // Highest critical share wins over largest count.
        let p = pick_priority(&[
            unit("561-BF1", 2600, 300, 50),
            unit("421-BF1", 4080, 1197, 9),
            unit("L62-BF1", 1629, 900, 135),
        ]);
        assert_eq!(p.level, "critical");
        assert_eq!(p.code.as_deref(), Some("L62-BF1"));
        assert_eq!(p.count, 900);

        // Share ties broken by count, then catalog order.
        let tie_count =
            pick_priority(&[unit("561-BF1", 2000, 200, 0), unit("L61-BF1", 1000, 100, 0)]);
        assert_eq!(tie_count.code.as_deref(), Some("561-BF1"));
        let tie_cat =
            pick_priority(&[unit("421-BF1", 1000, 100, 0), unit("422-BF1", 1000, 100, 0)]);
        assert_eq!(tie_cat.code.as_deref(), Some("421-BF1"));

        // Warning fallback & healthy fallback.
        let warn = pick_priority(&[unit("561-BF1", 2600, 0, 10), unit("562-BF1", 3000, 0, 40)]);
        assert_eq!(warn.level, "warning");
        assert_eq!(warn.code.as_deref(), Some("562-BF1"));

        let healthy = pick_priority(&[unit("561-BF1", 2600, 0, 0)]);
        assert_eq!(healthy.level, "healthy");
        assert_eq!(healthy.code, None);
    }

    #[test]
    fn golden_dashboard_and_portal_summary_match_ts_contracts() {
        let now_ms = DateTime::parse_from_rfc3339("2026-11-04T05:00:00.000Z")
            .unwrap()
            .timestamp_millis();
        let day_ms = 86_400_000_i64;
        let ts = |days_ago: i64| {
            DateTime::<Utc>::from_timestamp_millis(now_ms - days_ago * day_ms).unwrap()
        };

        // Pass unsorted codes to prove canonical catalog ordering is preserved.
        let catalog = allowed_catalog(&["L62-BF1".into(), "561-BF1".into()]);
        assert_eq!(catalog[0].code, "561-BF1");
        assert_eq!(catalog[1].code, "L62-BF1");
        assert_eq!(
            catalog[0].compartments * catalog[0].bags_per_compartment,
            3264
        );
        assert_eq!(
            catalog[1].compartments * catalog[1].bags_per_compartment,
            2048
        );

        let installs = vec![
            CurrentInstallRow {
                equipment_code: "561-BF1".into(),
                side: "Utara".into(),
                compartment: 1,
                installed_at: ts(10),
            },
            CurrentInstallRow {
                equipment_code: "561-BF1".into(),
                side: "Selatan".into(),
                compartment: 1,
                installed_at: ts(1050),
            },
            CurrentInstallRow {
                equipment_code: "L62-BF1".into(),
                side: "Timur".into(),
                compartment: 2,
                installed_at: ts(1260),
            },
        ];
        let history = vec![
            QuarterlyHistoryRow {
                year: 2025,
                quarter: 4,
                brand: Some("Filtras".into()),
                total: 120,
            },
            QuarterlyHistoryRow {
                year: 2026,
                quarter: 2,
                brand: None,
                total: 45,
            },
        ];
        let wo_rows = vec![
            WoComplianceRow {
                has_wo: true,
                batches: 2,
                bags: 40,
            },
            WoComplianceRow {
                has_wo: false,
                batches: 1,
                bags: 5,
            },
        ];
        let recent = vec![RecentBatchRow {
            id: "batch-1".into(),
            equipment_code: "L62-BF1".into(),
            wo: "WO-9".into(),
            reason: "Sobek".into(),
            brand: None,
            position_count: 1,
            actor_name: "Andi".into(),
            installed_at: ts(1),
            created_at: ts(1),
        }];

        let dash = compute_dashboard_from_data(DashboardComputationInput {
            catalog: &catalog,
            year: 2026,
            current_year: 2026,
            now_ms,
            current_installs: &installs,
            history: &history,
            wo_rows: &wo_rows,
            recent: &recent,
        });
        assert_eq!(dash.total, 5312);
        assert_eq!(dash.installed, 3);
        assert_eq!(dash.never_installed, 5309);
        assert_eq!(dash.older900, 2);
        assert_eq!(dash.older1260, 1);
        assert_eq!(dash.distribution, [1, 0, 0, 0, 0, 1, 1]);
        assert_eq!(dash.compartments.len(), 2);
        // L62-BF1 compartment 2 has older1260=1 so it sorts before 561-BF1 warning=1.
        assert_eq!(dash.compartments[0].label, "2");
        assert_eq!(dash.compartments[0].older1260, 1);
        // 561-BF1 Selatan comp 1 is label "24" (descending perSide*2+1-n).
        assert_eq!(dash.compartments[1].label, "24");
        assert_eq!(dash.compartments[1].warning, 1);
        assert_eq!(dash.period_total, 45);
        assert_eq!(dash.previous_total, 120);
        assert_eq!(dash.series[1].brands.get("Belum tercatat"), Some(&45));
        assert_eq!(dash.wo_compliance.batches_without_wo, 1);
        assert_eq!(dash.priority.code.as_deref(), Some("L62-BF1"));

        let summary_ro = compute_portal_summary_from_data(PortalSummaryComputationInput {
            catalog: &catalog,
            read_only: true,
            now_ms,
            current_installs: &installs,
            recent: &recent,
            weekly_times: &[ts(1), ts(10)],
        });
        assert_eq!(summary_ro.headline.value, 3);
        assert_eq!(summary_ro.health["value"], 2);
        assert_eq!(summary_ro.health["total"], 3);
        assert_eq!(
            summary_ro.health["caption"],
            "3 bag tercatat dari 5.312 posisi"
        );
        assert_eq!(summary_ro.health["warning"], "5.309 posisi belum tercatat");
        assert_eq!(summary_ro.health["segments"][0]["value"], 1);
        assert_eq!(summary_ro.health["segments"][1]["value"], 1);
        assert_eq!(summary_ro.health["segments"][2]["value"], 1);
        assert_eq!(summary_ro.attention[0].value, 1);
        assert_eq!(summary_ro.attention[0].severity, "danger");
        assert_eq!(
            summary_ro.headline.caption,
            "0,1% posisi mempunyai catatan pemasangan aktif"
        );
        assert_eq!(summary_ro.metrics[0].label, "Umur ≥ 1.260 hari");
        assert_eq!(summary_ro.metrics[0].tone, "danger");
        assert_eq!(
            summary_ro.metrics[0].href.as_deref(),
            Some("/bag-filter/equipment/l62-bf1?age=1260")
        );
        assert_eq!(summary_ro.activity.weeks.len(), 12);
        assert_eq!(
            summary_ro
                .activity
                .weeks
                .iter()
                .map(|w| w.count)
                .sum::<i64>(),
            2
        );
        assert_eq!(
            summary_ro.recent[0].meta,
            "Pabrikan belum diisi · Andi · WO WO-9"
        );
        assert!(summary_ro.action.is_none());

        let summary_rw = compute_portal_summary_from_data(PortalSummaryComputationInput {
            catalog: &catalog,
            read_only: false,
            now_ms,
            current_installs: &installs,
            recent: &recent,
            weekly_times: &[ts(1)],
        });
        assert_eq!(
            summary_rw.action.as_ref().map(|a| a.href.as_str()),
            Some("/bag-filter/equipment/l62-bf1")
        );
    }
}
