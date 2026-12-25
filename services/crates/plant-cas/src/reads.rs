use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::{DateTime, Duration, NaiveDate, Utc};
use plant_common::errors::AppError;
use rust_decimal::Decimal;
use serde_json::{Value, json};
use sqlx::{PgPool, Postgres, QueryBuilder, Row};

use crate::catalog::{
    CAS_THRESHOLD_PARAM_IDS, MeasuredFields, area_label, as_of_date, audit_group_prefixes, can_cas,
    cas_area, cas_availability, cas_findings, cas_headroom, cas_navigation, cas_plant_availability,
    cas_unit_state, classify_pressure_is_low, compute_meter_intervals, dashboard_date,
    date_range_params, days_between, decimal_canonical, decimal_opt, decode_cursor, dryer_state,
    encode_cursor, format_percent_id, format_person_name, is_cas_area_id, is_uuid, iso, iso_opt,
    like_escape, parse_cas_number, parse_date_param, pressure_margin, round3, threshold_param_def,
    wib_date, wib_date_str, wib_day_range, wib_week_starts,
};
use crate::models::{
    CasActivityItemDto, CasActivityPageDto, CasAreaBreakdownsDto, CasAreaContextPointDto,
    CasAreaCountsDto, CasAreaDetailDto, CasAreaOverviewItemDto, CasAreasOverviewDto,
    CasAuditItemDto, CasAuditPageDto, CasBreakdownDetailDto, CasBreakdownItemDto,
    CasBreakdownListDto, CasBreakdownUpdateDto, CasDashboardAreaDto, CasDashboardCoverageDto,
    CasDashboardTotalsDto, CasDashboardWatchItemDto, CasDashboardWatchTotalsDto, CasDiscoveryDto,
    CasDiscoveryItemDto, CasEquipmentBreakdownDto, CasEquipmentDetailDto, CasEquipmentListDto,
    CasEquipmentMeterSummaryDto, CasEquipmentViewDto, CasEquipmentWatchBriefDto, CasEventBriefDto,
    CasFindingDto, CasHistoryPageDto, CasHistoryReadingDto, CasImportBatchDto, CasImportListDto,
    CasMeDto, CasMeterEventViewDto, CasOverFieldDto, CasOverviewPressureDto, CasOverviewSessionDto,
    CasPlantDashboardDto, CasPortalTrendDto, CasPortalTrendSeriesDto, CasPressurePreviousDto,
    CasPressureReadingDto, CasPressureSummaryDto, CasReadingViewDto, CasRelatedUnitDto,
    CasRelationshipViewDto, CasSessionBriefDto, CasSessionRevisionItemDto, CasSessionRevisionsDto,
    CasThresholdItemDto, CasThresholdListDto, CasUnitSummaryDto, CasWatchBreakdownDto,
    CasWatchDetailDto, CasWatchItemDto, CasWatchUpdateDto, CasWatchlistViewDto,
};

const LOOKBACK_DAYS: i64 = 31;
const PAGE: usize = 50;
const HISTORY_PAGE: usize = 500;
const WATCHLIST_LIMIT: usize = 200;

fn db_err(err: sqlx::Error) -> AppError {
    tracing::error!(error = %err, "cas query failed");
    AppError::internal("Gagal membaca data Compressed Air Supply.")
}

#[derive(Clone, Debug)]
struct UnitRow {
    id: String,
    area_id: String,
    display_sec: String,
    kind: String,
    name: Option<String>,
    manufacturer: Option<String>,
    model: Option<String>,
    serial: Option<String>,
    installed_on: Option<NaiveDate>,
    commissioned_on: Option<NaiveDate>,
    specs: Option<String>,
    host_asset_id: Option<String>,
    effective_from: NaiveDate,
    retired_on: Option<NaiveDate>,
    version: i32,
}

impl UnitRow {
    fn from_row(row: &sqlx::postgres::PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            area_id: row.try_get("area_id")?,
            display_sec: row.try_get("display_sec")?,
            kind: row.try_get("kind")?,
            name: row.try_get("name")?,
            manufacturer: row.try_get("manufacturer")?,
            model: row.try_get("model")?,
            serial: row.try_get("serial")?,
            installed_on: row.try_get("installed_on")?,
            commissioned_on: row.try_get("commissioned_on")?,
            specs: row.try_get("specs")?,
            host_asset_id: row.try_get("host_asset_id")?,
            effective_from: row.try_get("effective_from")?,
            retired_on: row.try_get("retired_on")?,
            version: row.try_get("version")?,
        })
    }

    fn to_view(&self) -> CasEquipmentViewDto {
        CasEquipmentViewDto {
            id: self.id.clone(),
            area_id: self.area_id.clone(),
            area_label: area_label(&self.area_id).to_string(),
            sec: self.display_sec.clone(),
            kind: self.kind.clone(),
            name: self.name.clone(),
            manufacturer: self.manufacturer.clone(),
            model: self.model.clone(),
            serial: self.serial.clone(),
            installed_on: self.installed_on.map(|d| d.format("%Y-%m-%d").to_string()),
            commissioned_on: self
                .commissioned_on
                .map(|d| d.format("%Y-%m-%d").to_string()),
            specs: self.specs.clone(),
            host_asset_id: self.host_asset_id.clone(),
            effective_from: self.effective_from.format("%Y-%m-%d").to_string(),
            retired_on: self.retired_on.map(|d| d.format("%Y-%m-%d").to_string()),
            version: self.version,
        }
    }
}

#[derive(Clone, Debug)]
struct VerifiedReading {
    id: String,
    equipment_id: String,
    kind: String,
    status: Option<String>,
    pressure_bar: Option<String>,
    element_outlet_c: Option<String>,
    output_c: Option<String>,
    running_hours: Option<String>,
    pdp_c: Option<String>,
    inlet_c: Option<String>,
    outlet_c: Option<String>,
    condensate: Option<String>,
    remarks: Option<String>,
    measured_at: DateTime<Utc>,
    session_id: String,
    revision: i32,
    business_date: NaiveDate,
    area_id: String,
    submitted_by_name: String,
}

impl VerifiedReading {
    fn from_row(row: &sqlx::postgres::PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            equipment_id: row.try_get("equipment_id")?,
            kind: row.try_get("kind")?,
            status: row.try_get("status")?,
            pressure_bar: decimal_opt(row.try_get::<Option<Decimal>, _>("pressure_bar")?),
            element_outlet_c: decimal_opt(row.try_get::<Option<Decimal>, _>("element_outlet_c")?),
            output_c: decimal_opt(row.try_get::<Option<Decimal>, _>("output_c")?),
            running_hours: decimal_opt(row.try_get::<Option<Decimal>, _>("running_hours")?),
            pdp_c: decimal_opt(row.try_get::<Option<Decimal>, _>("pdp_c")?),
            inlet_c: decimal_opt(row.try_get::<Option<Decimal>, _>("inlet_c")?),
            outlet_c: decimal_opt(row.try_get::<Option<Decimal>, _>("outlet_c")?),
            condensate: row.try_get("condensate")?,
            remarks: row.try_get("remarks")?,
            measured_at: row.try_get("measured_at")?,
            session_id: row.try_get("session_id")?,
            revision: row.try_get("revision")?,
            business_date: row.try_get("business_date")?,
            area_id: row.try_get("area_id")?,
            submitted_by_name: row.try_get("submitted_by_name")?,
        })
    }

    fn to_view(&self, over: Option<Vec<CasOverFieldDto>>) -> CasReadingViewDto {
        CasReadingViewDto {
            id: self.id.clone(),
            date: self.business_date.format("%Y-%m-%d").to_string(),
            measured_at: iso(self.measured_at),
            session_id: self.session_id.clone(),
            revision: self.revision,
            submitted_by_name: self.submitted_by_name.clone(),
            status: self.status.clone(),
            pressure_bar: self.pressure_bar.clone(),
            element_outlet_c: self.element_outlet_c.clone(),
            output_c: self.output_c.clone(),
            running_hours: self.running_hours.clone(),
            pdp_c: self.pdp_c.clone(),
            inlet_c: self.inlet_c.clone(),
            outlet_c: self.outlet_c.clone(),
            condensate: self.condensate.clone(),
            remarks: self.remarks.clone(),
            over,
        }
    }

    fn measured<'a>(&'a self, iso_at: &'a str) -> MeasuredFields<'a> {
        MeasuredFields {
            id: &self.id,
            measured_at: iso_at,
            pressure_bar: self.pressure_bar.as_deref(),
            output_c: self.output_c.as_deref(),
            element_outlet_c: self.element_outlet_c.as_deref(),
            outlet_c: self.outlet_c.as_deref(),
            pdp_c: self.pdp_c.as_deref(),
            condensate: self.condensate.as_deref(),
        }
    }
}

#[derive(Clone, Debug)]
struct BreakdownRow {
    id: String,
    equipment_id: String,
    area_id: String,
    started_at: DateTime<Utc>,
    ended_at: Option<DateTime<Utc>>,
    reason: String,
    pic: String,
    action: Option<String>,
    remarks: Option<String>,
    resolution_action: Option<String>,
    resolved_by: Option<String>,
    opened_session_id: String,
    opened_by_name: String,
    closed_by_name: Option<String>,
    import_batch_id: Option<String>,
    end_estimated: bool,
    version: i32,
}

impl BreakdownRow {
    fn from_row(row: &sqlx::postgres::PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            equipment_id: row.try_get("equipment_id")?,
            area_id: row.try_get("area_id")?,
            started_at: row.try_get("started_at")?,
            ended_at: row.try_get("ended_at")?,
            reason: row.try_get("reason")?,
            pic: row.try_get("pic")?,
            action: row.try_get("action")?,
            remarks: row.try_get("remarks")?,
            resolution_action: row.try_get("resolution_action")?,
            resolved_by: row.try_get("resolved_by")?,
            opened_session_id: row.try_get("opened_session_id")?,
            opened_by_name: row.try_get("opened_by_name")?,
            closed_by_name: row.try_get("closed_by_name")?,
            import_batch_id: row.try_get("import_batch_id")?,
            end_estimated: row.try_get("end_estimated")?,
            version: row.try_get("version")?,
        })
    }

    fn to_brief(&self) -> CasEventBriefDto {
        CasEventBriefDto {
            id: self.id.clone(),
            started_at: iso(self.started_at),
            ended_at: iso_opt(self.ended_at),
            reason: self.reason.clone(),
            pic: self.pic.clone(),
        }
    }

    fn to_item(
        &self,
        unit: Option<(&str, &str)>,
        latest: Option<CasBreakdownUpdateDto>,
    ) -> CasBreakdownItemDto {
        CasBreakdownItemDto {
            id: self.id.clone(),
            equipment_id: self.equipment_id.clone(),
            sec: unit.map(|u| u.0.to_string()).unwrap_or_default(),
            kind: unit.map(|u| u.1.to_string()).unwrap_or_default(),
            area_id: self.area_id.clone(),
            area_label: area_label(&self.area_id).to_string(),
            status: if self.ended_at.is_some() {
                "solved".to_string()
            } else {
                "active".to_string()
            },
            started_at: iso(self.started_at),
            ended_at: iso_opt(self.ended_at),
            reason: self.reason.clone(),
            pic: self.pic.clone(),
            action: self.action.clone(),
            remarks: self.remarks.clone(),
            resolution_action: self.resolution_action.clone(),
            resolved_by: self.resolved_by.clone(),
            opened_by_name: self.opened_by_name.clone(),
            closed_by_name: self.closed_by_name.clone(),
            imported: self.import_batch_id.is_some(),
            end_estimated: self.end_estimated,
            version: self.version,
            latest_update: latest,
        }
    }
}

#[derive(Clone, Debug)]
struct ThresholdRecord {
    scope_type: String,
    scope_id: String,
    parameter: String,
    value: String,
    effective_from: DateTime<Utc>,
}

struct ThresholdResolver {
    rows: Vec<ThresholdRecord>,
    now: DateTime<Utc>,
}

impl ThresholdResolver {
    fn resolve(&self, unit: &UnitRow, date: NaiveDate) -> BTreeMap<String, String> {
        let at = as_of_date(date, self.now);
        let mut limits = BTreeMap::new();
        for &p_id in CAS_THRESHOLD_PARAM_IDS {
            let Some(def) = threshold_param_def(p_id) else {
                continue;
            };
            if def.kind != unit.kind {
                continue;
            }
            let found = self
                .rows
                .iter()
                .find(|r| {
                    r.parameter == p_id
                        && r.scope_type == "equipment"
                        && r.scope_id == unit.id
                        && r.effective_from <= at
                })
                .or_else(|| {
                    self.rows.iter().find(|r| {
                        r.parameter == p_id
                            && r.scope_type == "area"
                            && r.scope_id == unit.area_id
                            && r.effective_from <= at
                    })
                });
            if let Some(row) = found {
                limits.insert(p_id.to_string(), row.value.clone());
            }
        }
        limits
    }
}

fn require_area_in_scope(scope: &[String], area_id: &str, label: &str) -> Result<(), AppError> {
    if !scope.iter().any(|a| a == area_id) {
        return Err(AppError::not_found(format!("{label} tidak ditemukan.")));
    }
    Ok(())
}

async fn fetch_units_on(
    pool: &PgPool,
    area_ids: &[String],
    date: NaiveDate,
) -> Result<Vec<UnitRow>, AppError> {
    if area_ids.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        r#"
        SELECT id, area_id, display_sec, kind, name, manufacturer, model, serial,
               installed_on, commissioned_on, specs, host_asset_id,
               effective_from, retired_on, version
        FROM cas_equipment
        WHERE area_id = ANY($1)
          AND effective_from <= $2
          AND (retired_on IS NULL OR retired_on > $2)
        ORDER BY area_id ASC, sort_order ASC
        "#,
    )
    .bind(area_ids)
    .bind(date)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;
    rows.iter()
        .map(UnitRow::from_row)
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)
}

async fn fetch_units_during(
    pool: &PgPool,
    area_ids: &[String],
    from: NaiveDate,
    to: NaiveDate,
) -> Result<Vec<UnitRow>, AppError> {
    if area_ids.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        r#"
        SELECT id, area_id, display_sec, kind, name, manufacturer, model, serial,
               installed_on, commissioned_on, specs, host_asset_id,
               effective_from, retired_on, version
        FROM cas_equipment
        WHERE area_id = ANY($1)
          AND effective_from <= $2
          AND (retired_on IS NULL OR retired_on > $3)
        ORDER BY area_id ASC, sort_order ASC
        "#,
    )
    .bind(area_ids)
    .bind(to)
    .bind(from)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;
    rows.iter()
        .map(UnitRow::from_row)
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)
}

async fn fetch_active_events(
    pool: &PgPool,
    unit_ids: &[String],
    at: DateTime<Utc>,
) -> Result<Vec<BreakdownRow>, AppError> {
    if unit_ids.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        r#"
        SELECT id, equipment_id, area_id, started_at, ended_at, reason, pic, action, remarks,
               resolution_action, resolved_by, opened_session_id, opened_by_name,
               closed_by_name, import_batch_id, end_estimated, version
        FROM cas_breakdowns
        WHERE equipment_id = ANY($1)
          AND started_at <= $2
          AND (ended_at IS NULL OR ended_at > $2)
        "#,
    )
    .bind(unit_ids)
    .bind(at)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;
    rows.iter()
        .map(BreakdownRow::from_row)
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)
}

async fn fetch_pv_minimums(
    pool: &PgPool,
    area_ids: &[String],
    at: DateTime<Utc>,
) -> Result<HashMap<String, String>, AppError> {
    let mut result = HashMap::new();
    if area_ids.is_empty() {
        return Ok(result);
    }
    let rows = sqlx::query(
        r#"
        SELECT scope_id, value
        FROM cas_thresholds
        WHERE scope_type = 'area'
          AND scope_id = ANY($1)
          AND parameter = 'pv_min_bar'
          AND effective_from <= $2
        ORDER BY effective_from DESC
        "#,
    )
    .bind(area_ids)
    .bind(at)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;
    for row in rows {
        let scope_id: String = row.try_get("scope_id").map_err(db_err)?;
        let val: Decimal = row.try_get("value").map_err(db_err)?;
        result
            .entry(scope_id)
            .or_insert_with(|| decimal_canonical(val));
    }
    Ok(result)
}

async fn fetch_limits_at(
    pool: &PgPool,
    units: &[UnitRow],
    at: DateTime<Utc>,
) -> Result<HashMap<String, BTreeMap<String, String>>, AppError> {
    let mut result = HashMap::new();
    if units.is_empty() {
        return Ok(result);
    }
    let area_ids: Vec<String> = units
        .iter()
        .map(|u| u.area_id.clone())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let unit_ids: Vec<String> = units.iter().map(|u| u.id.clone()).collect();
    let params: Vec<String> = CAS_THRESHOLD_PARAM_IDS
        .iter()
        .map(|s| (*s).to_string())
        .collect();

    let rows = sqlx::query(
        r#"
        SELECT scope_type, scope_id, parameter, value
        FROM cas_thresholds
        WHERE effective_from <= $1
          AND parameter = ANY($2)
          AND (
            (scope_type = 'area' AND scope_id = ANY($3))
            OR (scope_type = 'equipment' AND scope_id = ANY($4))
          )
        ORDER BY effective_from DESC
        "#,
    )
    .bind(at)
    .bind(&params)
    .bind(&area_ids)
    .bind(&unit_ids)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;

    let mut latest: HashMap<(String, String, String), String> = HashMap::new();
    for row in rows {
        let st: String = row.try_get("scope_type").map_err(db_err)?;
        let sid: String = row.try_get("scope_id").map_err(db_err)?;
        let p: String = row.try_get("parameter").map_err(db_err)?;
        let v: Decimal = row.try_get("value").map_err(db_err)?;
        latest
            .entry((st, sid, p))
            .or_insert_with(|| decimal_canonical(v));
    }
    for u in units {
        let mut limits = BTreeMap::new();
        for &p in CAS_THRESHOLD_PARAM_IDS {
            if let Some(v) = latest
                .get(&("equipment".to_string(), u.id.clone(), p.to_string()))
                .or_else(|| latest.get(&("area".to_string(), u.area_id.clone(), p.to_string())))
            {
                limits.insert(p.to_string(), v.clone());
            }
        }
        result.insert(u.id.clone(), limits);
    }
    Ok(result)
}

async fn fetch_limits_resolver(
    pool: &PgPool,
    units: &[UnitRow],
    now: DateTime<Utc>,
) -> Result<ThresholdResolver, AppError> {
    if units.is_empty() {
        return Ok(ThresholdResolver {
            rows: Vec::new(),
            now,
        });
    }
    let area_ids: Vec<String> = units
        .iter()
        .map(|u| u.area_id.clone())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let unit_ids: Vec<String> = units.iter().map(|u| u.id.clone()).collect();
    let params: Vec<String> = CAS_THRESHOLD_PARAM_IDS
        .iter()
        .map(|s| (*s).to_string())
        .collect();

    let rows = sqlx::query(
        r#"
        SELECT scope_type, scope_id, parameter, value, effective_from
        FROM cas_thresholds
        WHERE parameter = ANY($1)
          AND (
            (scope_type = 'area' AND scope_id = ANY($2))
            OR (scope_type = 'equipment' AND scope_id = ANY($3))
          )
        ORDER BY effective_from DESC
        "#,
    )
    .bind(&params)
    .bind(&area_ids)
    .bind(&unit_ids)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(ThresholdRecord {
            scope_type: row.try_get("scope_type").map_err(db_err)?,
            scope_id: row.try_get("scope_id").map_err(db_err)?,
            parameter: row.try_get("parameter").map_err(db_err)?,
            value: decimal_canonical(row.try_get::<Decimal, _>("value").map_err(db_err)?),
            effective_from: row.try_get("effective_from").map_err(db_err)?,
        });
    }
    Ok(ThresholdResolver { rows: out, now })
}

async fn fetch_latest_readings(
    pool: &PgPool,
    unit_ids: &[String],
    bound_date: NaiveDate,
    strict_before: bool,
    depth: i64,
) -> Result<HashMap<String, Vec<VerifiedReading>>, AppError> {
    let mut result: HashMap<String, Vec<VerifiedReading>> = HashMap::new();
    if unit_ids.is_empty() {
        return Ok(result);
    }
    let last_date = if strict_before {
        bound_date - Duration::days(1)
    } else {
        bound_date
    };
    let (last_start, last_end) = wib_day_range(last_date);
    let recent_after = last_start - Duration::days(LOOKBACK_DAYS + 1);
    let until = last_end + Duration::days(1);

    let run_query = |ids: Vec<String>, min_ts: Option<DateTime<Utc>>| async move {
        let mut qb = QueryBuilder::<Postgres>::new(
            r#"SELECT id, equipment_id, kind, status, pressure_bar, element_outlet_c, output_c,
                      running_hours, pdp_c, inlet_c, outlet_c, condensate, remarks, measured_at,
                      session_id, revision, business_date, area_id, submitted_by_name, rn
               FROM (
                 SELECT r.id, r.equipment_id, r.kind, r.status, r.pressure_bar, r.element_outlet_c,
                        r.output_c, r.running_hours, r.pdp_c, r.inlet_c, r.outlet_c, r.condensate,
                        r.remarks, r.measured_at, s.id AS session_id, r.revision, s.business_date,
                        s.area_id, v.submitted_by_name,
                        ROW_NUMBER() OVER (
                          PARTITION BY r.equipment_id
                          ORDER BY s.business_date DESC, r.measured_at DESC, r.id DESC
                        ) AS rn
                 FROM cas_readings r
                 INNER JOIN cas_sessions s
                   ON s.id = r.session_id AND r.revision = s.current_revision AND s.status = 'submitted'
                 INNER JOIN cas_session_revisions v
                   ON v.session_id = s.id AND v.revision = s.current_revision
                 WHERE r.equipment_id = ANY("#,
        );
        qb.push_bind(ids);
        qb.push(") AND ");
        if strict_before {
            qb.push("s.business_date < ");
            qb.push_bind(bound_date);
        } else {
            qb.push("s.business_date <= ");
            qb.push_bind(bound_date);
        }
        if let Some(after) = min_ts {
            qb.push(" AND r.measured_at >= ");
            qb.push_bind(after);
        }
        qb.push(" AND r.measured_at < ");
        qb.push_bind(until);
        qb.push(") x WHERE x.rn <= ");
        qb.push_bind(depth);
        qb.push(" ORDER BY x.rn ASC");

        let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            let rn: i64 = row.try_get("rn").map_err(db_err)?;
            let reading = VerifiedReading::from_row(&row).map_err(db_err)?;
            out.push((rn, reading));
        }
        Ok::<_, AppError>(out)
    };

    let mut rows = run_query(unit_ids.to_vec(), Some(recent_after)).await?;
    let mut counts: HashMap<String, i64> = HashMap::new();
    for (_, r) in &rows {
        *counts.entry(r.equipment_id.clone()).or_insert(0) += 1;
    }
    let missing: Vec<String> = unit_ids
        .iter()
        .filter(|id| counts.get(*id).copied().unwrap_or(0) < depth)
        .cloned()
        .collect();
    if !missing.is_empty() {
        let missing_set: HashSet<&str> = missing.iter().map(String::as_str).collect();
        rows.retain(|(_, r)| !missing_set.contains(r.equipment_id.as_str()));
        let fallback = run_query(missing, None).await?;
        rows.extend(fallback);
    }
    rows.sort_by_key(|(rn, _)| *rn);
    for (_, r) in rows {
        result.entry(r.equipment_id.clone()).or_default().push(r);
    }
    Ok(result)
}

fn over_of(
    unit: &UnitRow,
    reading: &VerifiedReading,
    limits: &BTreeMap<String, String>,
) -> Vec<CasOverFieldDto> {
    let iso_at = iso(reading.measured_at);
    let measured = reading.measured(&iso_at);
    cas_headroom(
        &unit.id,
        &unit.display_sec,
        &unit.kind,
        &unit.area_id,
        Some(&measured),
        limits,
    )
    .into_iter()
    .filter(|h| h.margin < 0.0)
    .filter_map(|h| {
        threshold_param_def(&h.parameter).map(|def| CasOverFieldDto {
            field: def.field.to_string(),
            limit: h.limit,
        })
    })
    .collect()
}

fn build_unit_summary(
    u: &UnitRow,
    readings: Option<&Vec<VerifiedReading>>,
    event: Option<&BreakdownRow>,
    date: NaiveDate,
    resolver: Option<&ThresholdResolver>,
) -> CasUnitSummaryDto {
    let last = readings.and_then(|v| v.first());
    let current = last.filter(|r| r.business_date == date);
    let state = match u.kind.as_str() {
        "compressor" => Some(
            cas_unit_state(current.and_then(|r| r.status.as_deref()), event.is_some()).to_string(),
        ),
        "dryer" => Some(
            dryer_state(current.and_then(|r| r.status.as_deref()), event.is_some()).to_string(),
        ),
        _ => None,
    };
    let last_view = last.map(|r| {
        let over = resolver.map(|res| over_of(u, r, &res.resolve(u, r.business_date)));
        r.to_view(over)
    });
    CasUnitSummaryDto {
        id: u.id.clone(),
        sec: u.display_sec.clone(),
        kind: u.kind.clone(),
        state,
        current: current.is_some(),
        last: last_view,
        breakdown: event.map(BreakdownRow::to_brief),
    }
}

fn build_pressure_summary(
    area_id: &str,
    vessel: Option<&UnitRow>,
    readings: Option<&Vec<VerifiedReading>>,
    limits: Option<&BTreeMap<String, String>>,
    date: NaiveDate,
) -> Option<CasPressureSummaryDto> {
    let vessel = vessel?;
    let def = cas_area(area_id)?;
    let minimum = limits.and_then(|m| m.get("pv_min_bar").cloned());
    let mut with_p = readings
        .into_iter()
        .flatten()
        .filter(|r| r.pressure_bar.is_some());
    let last = with_p.next();
    let prev = with_p.next();
    let min_num = minimum.as_deref().and_then(parse_cas_number);
    let reading = last.and_then(|l| {
        let val_str = l.pressure_bar.as_ref()?;
        let val = parse_cas_number(val_str)?;
        let previous = prev.and_then(|p| {
            let p_str = p.pressure_bar.as_ref()?;
            let before = parse_cas_number(p_str)?;
            Some(CasPressurePreviousDto {
                value: p_str.clone(),
                date: p.business_date.format("%Y-%m-%d").to_string(),
                delta: round3(val - before),
            })
        });
        Some(CasPressureReadingDto {
            value: val_str.clone(),
            date: l.business_date.format("%Y-%m-%d").to_string(),
            measured_at: iso(l.measured_at),
            current: l.business_date == date,
            margin: min_num.map(|m| pressure_margin(val, m)),
            low: min_num.map(|m| classify_pressure_is_low(val, m)),
            previous,
        })
    });
    Some(CasPressureSummaryDto {
        id: vessel.id.clone(),
        sec: vessel.display_sec.clone(),
        minimum,
        reference: def.reference_bar.to_string(),
        reading,
    })
}

fn current_findings_list(
    units: &[UnitRow],
    latest: &HashMap<String, Vec<VerifiedReading>>,
    limits: &HashMap<String, BTreeMap<String, String>>,
    date: NaiveDate,
    open_watch: Option<&[(String, String, String)]>,
) -> Vec<CasFindingDto> {
    let empty_limits = BTreeMap::new();
    let mut out = Vec::new();
    for u in units {
        let last = latest.get(&u.id).and_then(|v| v.first());
        let current = last.filter(|r| r.business_date == date);
        let iso_at = current.map(|r| iso(r.measured_at));
        let measured = current.zip(iso_at.as_deref()).map(|(r, ts)| r.measured(ts));
        let unit_limits = limits.get(&u.id).unwrap_or(&empty_limits);
        for mut f in cas_findings(
            &u.id,
            &u.display_sec,
            &u.kind,
            &u.area_id,
            measured.as_ref(),
            unit_limits,
        ) {
            if let Some(open) = open_watch {
                let reg = open
                    .iter()
                    .find(|(_, eq_id, param)| *eq_id == f.equipment_id && *param == f.parameter)
                    .map(|(id, _, _)| id.clone());
                f.registered_id = Some(reg);
            }
            out.push(f);
        }
    }
    out
}

pub fn me_payload(actor_id: &str, actor_name: &str, role: &str, areas: Vec<String>) -> CasMeDto {
    CasMeDto {
        id: actor_id.to_string(),
        name: actor_name.to_string(),
        role: role.to_string(),
        areas,
        navigation: cas_navigation(role),
    }
}

pub async fn areas_overview(
    pool: &PgPool,
    scope: &[String],
    date_input: Option<&str>,
    now: DateTime<Utc>,
) -> Result<CasAreasOverviewDto, AppError> {
    let today = wib_date(now);
    let date = match date_input.filter(|v| !v.is_empty()) {
        Some(v) => parse_date_param(v, "Tanggal")?,
        None => today,
    };
    let at = as_of_date(date, now);

    let (session_rows, unit_count_rows, event_count_rows, minimums, pv_rows) = tokio::try_join!(
        async {
            sqlx::query(
                r#"
                SELECT id, area_id, status, owner_name, updated_at, submitted_at
                FROM cas_sessions
                WHERE business_date = $1 AND area_id = ANY($2)
                "#,
            )
            .bind(date)
            .bind(scope)
            .fetch_all(pool)
            .await
            .map_err(db_err)
        },
        async {
            sqlx::query(
                r#"
                SELECT area_id, kind, COUNT(*)::bigint AS n
                FROM cas_equipment
                WHERE area_id = ANY($1)
                  AND effective_from <= $2
                  AND (retired_on IS NULL OR retired_on > $2)
                GROUP BY area_id, kind
                "#,
            )
            .bind(scope)
            .bind(date)
            .fetch_all(pool)
            .await
            .map_err(db_err)
        },
        async {
            sqlx::query(
                r#"
                SELECT area_id, COUNT(*)::bigint AS n
                FROM cas_breakdowns
                WHERE area_id = ANY($1)
                  AND started_at <= $2
                  AND (ended_at IS NULL OR ended_at > $2)
                GROUP BY area_id
                "#,
            )
            .bind(scope)
            .bind(at)
            .fetch_all(pool)
            .await
            .map_err(db_err)
        },
        fetch_pv_minimums(pool, scope, at),
        async {
            sqlx::query(
                r#"
                SELECT s.area_id, r.pressure_bar, r.measured_at
                FROM cas_readings r
                INNER JOIN cas_sessions s
                  ON r.session_id = s.id AND r.revision = s.current_revision
                WHERE s.business_date = $1
                  AND s.status = 'submitted'
                  AND s.area_id = ANY($2)
                  AND r.kind = 'vessel'
                "#,
            )
            .bind(date)
            .bind(scope)
            .fetch_all(pool)
            .await
            .map_err(db_err)
        }
    )?;

    let mut sessions_by_area: HashMap<String, CasOverviewSessionDto> = HashMap::new();
    for row in session_rows {
        let aid: String = row.try_get("area_id").map_err(db_err)?;
        sessions_by_area.insert(
            aid,
            CasOverviewSessionDto {
                id: row.try_get("id").map_err(db_err)?,
                status: row.try_get("status").map_err(db_err)?,
                owner_name: row.try_get("owner_name").map_err(db_err)?,
                updated_at: iso(row
                    .try_get::<DateTime<Utc>, _>("updated_at")
                    .map_err(db_err)?),
                submitted_at: iso_opt(
                    row.try_get::<Option<DateTime<Utc>>, _>("submitted_at")
                        .map_err(db_err)?,
                ),
            },
        );
    }

    let mut unit_counts: HashMap<(String, String), usize> = HashMap::new();
    for row in unit_count_rows {
        let aid: String = row.try_get("area_id").map_err(db_err)?;
        let kind: String = row.try_get("kind").map_err(db_err)?;
        let n: i64 = row.try_get("n").map_err(db_err)?;
        unit_counts.insert((aid, kind), n.max(0) as usize);
    }

    let mut event_counts: HashMap<String, usize> = HashMap::new();
    for row in event_count_rows {
        let aid: String = row.try_get("area_id").map_err(db_err)?;
        let n: i64 = row.try_get("n").map_err(db_err)?;
        event_counts.insert(aid, n.max(0) as usize);
    }

    let mut pv_by_area: HashMap<String, (Option<String>, DateTime<Utc>)> = HashMap::new();
    for row in pv_rows {
        let aid: String = row.try_get("area_id").map_err(db_err)?;
        let val = decimal_opt(
            row.try_get::<Option<Decimal>, _>("pressure_bar")
                .map_err(db_err)?,
        );
        let measured_at: DateTime<Utc> = row.try_get("measured_at").map_err(db_err)?;
        pv_by_area.entry(aid).or_insert((val, measured_at));
    }

    let mut areas = Vec::with_capacity(scope.len());
    for id in scope {
        let Some(def) = cas_area(id) else {
            continue;
        };
        let minimum = minimums.get(id).cloned();
        let pressure = pv_by_area.get(id).and_then(|(val_opt, measured_at)| {
            let val = val_opt.as_ref()?;
            let low = match (
                parse_cas_number(val),
                minimum.as_deref().and_then(parse_cas_number),
            ) {
                (Some(a), Some(m)) => classify_pressure_is_low(a, m),
                _ => false,
            };
            Some(CasOverviewPressureDto {
                value: val.clone(),
                measured_at: iso(*measured_at),
                low,
            })
        });
        areas.push(CasAreaOverviewItemDto {
            id: id.clone(),
            label: def.label.to_string(),
            line: def.line,
            counts: CasAreaCountsDto {
                compressor: unit_counts
                    .get(&(id.clone(), "compressor".to_string()))
                    .copied()
                    .unwrap_or(0),
                dryer: unit_counts
                    .get(&(id.clone(), "dryer".to_string()))
                    .copied()
                    .unwrap_or(0),
                vessel: unit_counts
                    .get(&(id.clone(), "vessel".to_string()))
                    .copied()
                    .unwrap_or(0),
            },
            session: sessions_by_area.remove(id),
            pressure,
            minimum_bar: minimum,
            active_breakdowns: event_counts.get(id).copied().unwrap_or(0),
        });
    }

    Ok(CasAreasOverviewDto {
        date: date.format("%Y-%m-%d").to_string(),
        today: today.format("%Y-%m-%d").to_string(),
        areas,
    })
}

pub async fn inspection_context(
    pool: &PgPool,
    actor_id: &str,
    role: &str,
    scope: &[String],
    area_id: &str,
    date_input: &str,
    now: DateTime<Utc>,
) -> Result<Value, AppError> {
    require_area_in_scope(scope, area_id, "Area")?;
    let def = cas_area(area_id).ok_or_else(|| AppError::not_found("Area tidak ditemukan."))?;
    let date = parse_date_param(date_input, "Tanggal")?;
    let at = as_of_date(date, now);

    let session_row = sqlx::query(
        r#"
        SELECT id, status, owner_id, owner_name, draft, current_revision, version,
               updated_at, submitted_at, import_batch_id
        FROM cas_sessions
        WHERE area_id = $1 AND business_date = $2
        LIMIT 1
        "#,
    )
    .bind(area_id)
    .bind(date)
    .fetch_optional(pool)
    .await
    .map_err(db_err)?;

    let session_status: Option<String> = session_row
        .as_ref()
        .map(|r| r.try_get("status"))
        .transpose()
        .map_err(db_err)?;
    let current_rev: Option<i32> = session_row.as_ref().and_then(|r| {
        r.try_get::<Option<i32>, _>("current_revision")
            .ok()
            .flatten()
    });

    let mut stored_values: Option<Value> = None;
    let mut stored_submitted_by: Option<String> = None;
    let mut stored_reason: Option<String> = None;
    let mut recorded_unit_ids: Option<Vec<String>> = None;

    if session_status.as_deref() == Some("submitted")
        && let (Some(s_row), Some(rev_num)) = (&session_row, current_rev)
    {
        let session_id: String = s_row.try_get("id").map_err(db_err)?;
        let rev_row = sqlx::query(
            r#"
            SELECT measured_at, submitted_by_name, raw_mill, cooling_tower, flow, reason
            FROM cas_session_revisions
            WHERE session_id = $1 AND revision = $2
            LIMIT 1
            "#,
        )
        .bind(&session_id)
        .bind(rev_num)
        .fetch_optional(pool)
        .await
        .map_err(db_err)?;

        let reading_rows = sqlx::query(
            r#"
            SELECT equipment_id, kind, status, pressure_bar, element_outlet_c, output_c,
                   running_hours, pdp_c, inlet_c, outlet_c, condensate, remarks, breakdown_id
            FROM cas_readings
            WHERE session_id = $1 AND revision = $2
            "#,
        )
        .bind(&session_id)
        .bind(rev_num)
        .fetch_all(pool)
        .await
        .map_err(db_err)?;

        let mut bd_ids = Vec::new();
        let mut eq_ids = Vec::new();
        for r in &reading_rows {
            eq_ids.push(r.try_get::<String, _>("equipment_id").map_err(db_err)?);
            if let Some(bid) = r
                .try_get::<Option<String>, _>("breakdown_id")
                .map_err(db_err)?
            {
                bd_ids.push(bid);
            }
        }
        recorded_unit_ids = Some(eq_ids);

        let bd_rows = if bd_ids.is_empty() {
            Vec::new()
        } else {
            sqlx::query(
                r#"
                SELECT id, equipment_id, area_id, started_at, ended_at, reason, pic, action, remarks,
                       resolution_action, resolved_by, opened_session_id, opened_by_name,
                       closed_by_name, import_batch_id, end_estimated, version
                FROM cas_breakdowns
                WHERE id = ANY($1)
                "#,
            )
            .bind(&bd_ids)
            .fetch_all(pool)
            .await
            .map_err(db_err)?
            .iter()
            .map(BreakdownRow::from_row)
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_err)?
        };

        let mut pressure_bar = String::new();
        let mut entries = serde_json::Map::new();
        for r in &reading_rows {
            let kind: String = r.try_get("kind").map_err(db_err)?;
            if kind == "vessel" {
                pressure_bar = decimal_opt(
                    r.try_get::<Option<Decimal>, _>("pressure_bar")
                        .map_err(db_err)?,
                )
                .unwrap_or_default();
                continue;
            }
            let eq_id: String = r.try_get("equipment_id").map_err(db_err)?;
            let status: Option<String> = r.try_get("status").map_err(db_err)?;
            let bd_id: Option<String> = r.try_get("breakdown_id").map_err(db_err)?;
            let ev = bd_id
                .as_deref()
                .and_then(|bid| bd_rows.iter().find(|b| b.id == bid));

            let mut entry = serde_json::Map::new();
            entry.insert("status".into(), json!(status));
            entry.insert(
                "elementOutletC".into(),
                json!(decimal_opt(
                    r.try_get::<Option<Decimal>, _>("element_outlet_c")
                        .map_err(db_err)?
                )),
            );
            entry.insert(
                "outputC".into(),
                json!(decimal_opt(
                    r.try_get::<Option<Decimal>, _>("output_c")
                        .map_err(db_err)?
                )),
            );
            entry.insert(
                "runningHours".into(),
                json!(decimal_opt(
                    r.try_get::<Option<Decimal>, _>("running_hours")
                        .map_err(db_err)?
                )),
            );
            entry.insert(
                "pdpC".into(),
                json!(decimal_opt(
                    r.try_get::<Option<Decimal>, _>("pdp_c").map_err(db_err)?
                )),
            );
            entry.insert(
                "inletC".into(),
                json!(decimal_opt(
                    r.try_get::<Option<Decimal>, _>("inlet_c").map_err(db_err)?
                )),
            );
            entry.insert(
                "outletC".into(),
                json!(decimal_opt(
                    r.try_get::<Option<Decimal>, _>("outlet_c")
                        .map_err(db_err)?
                )),
            );
            entry.insert(
                "condensate".into(),
                json!(
                    r.try_get::<Option<String>, _>("condensate")
                        .map_err(db_err)?
                ),
            );
            entry.insert(
                "remarks".into(),
                json!(r.try_get::<Option<String>, _>("remarks").map_err(db_err)?),
            );

            if let Some(e) = ev {
                if status.as_deref() == Some("breakdown") && e.opened_session_id == session_id {
                    entry.insert(
                        "breakdown".into(),
                        json!({
                            "reason": e.reason,
                            "pic": e.pic,
                            "action": e.action,
                            "startedAt": iso(e.started_at),
                        }),
                    );
                }
                if status.as_deref() != Some("breakdown") {
                    entry.insert(
                        "resolution".into(),
                        json!({
                            "action": e.resolution_action,
                            "resolvedBy": e.resolved_by,
                            "resolvedAt": iso_opt(e.ended_at),
                        }),
                    );
                }
            }
            entries.insert(eq_id, Value::Object(entry));
        }

        let (line_val, measured_at_val) = if let Some(ref rev) = rev_row {
            stored_submitted_by = Some(rev.try_get("submitted_by_name").map_err(db_err)?);
            stored_reason = rev.try_get("reason").map_err(db_err)?;
            let raw_mill: Option<String> = rev.try_get("raw_mill").map_err(db_err)?;
            let cooling_tower: Option<String> = rev.try_get("cooling_tower").map_err(db_err)?;
            let flow = decimal_opt(rev.try_get::<Option<Decimal>, _>("flow").map_err(db_err)?);
            let measured: DateTime<Utc> = rev.try_get("measured_at").map_err(db_err)?;
            let line = if raw_mill.is_some() || cooling_tower.is_some() || flow.is_some() {
                json!({
                    "rawMill": raw_mill,
                    "coolingTower": cooling_tower,
                    "flow": flow,
                })
            } else {
                Value::Null
            };
            (line, json!(iso(measured)))
        } else {
            (Value::Null, Value::Null)
        };

        stored_values = Some(json!({
            "pressureBar": pressure_bar,
            "line": line_val,
            "measuredAt": measured_at_val,
            "entries": entries,
        }));
    }

    let units: Vec<UnitRow> = if let Some(ids) = recorded_unit_ids {
        if ids.is_empty() {
            Vec::new()
        } else {
            sqlx::query(
                r#"
                SELECT id, area_id, display_sec, kind, name, manufacturer, model, serial,
                       installed_on, commissioned_on, specs, host_asset_id,
                       effective_from, retired_on, version
                FROM cas_equipment
                WHERE id = ANY($1)
                ORDER BY sort_order ASC
                "#,
            )
            .bind(&ids)
            .fetch_all(pool)
            .await
            .map_err(db_err)?
            .iter()
            .map(UnitRow::from_row)
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_err)?
        }
    } else {
        let mut list = fetch_units_on(pool, &[area_id.to_string()], date).await?;
        list.retain(|u| u.area_id == area_id);
        list
    };

    let unit_ids: Vec<String> = units.iter().map(|u| u.id.clone()).collect();
    let events = fetch_active_events(pool, &unit_ids, at).await?;
    let event_ids: Vec<String> = events.iter().map(|e| e.id.clone()).collect();

    let updates_rows = if event_ids.is_empty() {
        Vec::new()
    } else {
        sqlx::query(
            r#"
            SELECT breakdown_id, note, pic, created_at
            FROM cas_breakdown_updates
            WHERE breakdown_id = ANY($1)
            ORDER BY created_at DESC
            "#,
        )
        .bind(&event_ids)
        .fetch_all(pool)
        .await
        .map_err(db_err)?
    };
    let mut latest_update_by_bd: HashMap<String, Value> = HashMap::new();
    for row in updates_rows {
        let bid: String = row.try_get("breakdown_id").map_err(db_err)?;
        if latest_update_by_bd.contains_key(&bid) {
            continue;
        }
        latest_update_by_bd.insert(
            bid,
            json!({
                "note": row.try_get::<String, _>("note").map_err(db_err)?,
                "pic": row.try_get::<Option<String>, _>("pic").map_err(db_err)?,
                "createdAt": iso(row.try_get::<DateTime<Utc>, _>("created_at").map_err(db_err)?),
            }),
        );
    }

    let measured_units: Vec<UnitRow> = units
        .iter()
        .filter(|u| u.kind != "vessel")
        .cloned()
        .collect();
    let measured_ids: Vec<String> = measured_units.iter().map(|u| u.id.clone()).collect();
    let vessel_id = units
        .iter()
        .find(|u| u.kind == "vessel")
        .map(|u| u.id.clone());

    let area_slice = [area_id.to_string()];
    let (minimums, prior, resolver, prev_pv) = tokio::try_join!(
        fetch_pv_minimums(pool, &area_slice, at),
        fetch_latest_readings(pool, &measured_ids, date, true, 1),
        fetch_limits_resolver(pool, &measured_units, now),
        async {
            if let Some(ref vid) = vessel_id {
                sqlx::query(
                    r#"
                    SELECT r.pressure_bar, s.business_date, r.measured_at
                    FROM cas_readings r
                    INNER JOIN cas_sessions s
                      ON r.session_id = s.id AND r.revision = s.current_revision
                    WHERE r.equipment_id = $1
                      AND s.status = 'submitted'
                      AND s.business_date < $2
                    ORDER BY s.business_date DESC
                    LIMIT 1
                    "#,
                )
                .bind(vid)
                .bind(date)
                .fetch_optional(pool)
                .await
                .map_err(db_err)
            } else {
                Ok(None)
            }
        }
    )?;

    let minimum = minimums.get(area_id).cloned();
    let previous_pressure = match prev_pv {
        Some(row) => json!({
            "value": decimal_opt(row.try_get::<Option<Decimal>, _>("pressure_bar").map_err(db_err)?),
            "date": row.try_get::<NaiveDate, _>("business_date").map_err(db_err)?.format("%Y-%m-%d").to_string(),
            "measuredAt": iso(row.try_get::<DateTime<Utc>, _>("measured_at").map_err(db_err)?),
        }),
        None => Value::Null,
    };

    let current_today = wib_date(now);
    let date_allowed = date == current_today || (date < current_today && can_cas(role, "correct"));
    let own_draft = match &session_row {
        None => true,
        Some(row) => {
            let status: String = row.try_get("status").map_err(db_err)?;
            let owner_id: String = row.try_get("owner_id").map_err(db_err)?;
            status == "draft" && owner_id == actor_id
        }
    };

    let roster: Vec<Value> = units
        .iter()
        .map(|u| {
            let ev = events.iter().find(|e| e.equipment_id == u.id);
            let last = prior.get(&u.id).and_then(|v| v.first());
            let prev_json = match last {
                Some(l) => json!({
                    "date": l.business_date.format("%Y-%m-%d").to_string(),
                    "measuredAt": iso(l.measured_at),
                    "status": l.status,
                    "elementOutletC": l.element_outlet_c,
                    "outputC": l.output_c,
                    "runningHours": l.running_hours,
                    "pdpC": l.pdp_c,
                    "inletC": l.inlet_c,
                    "outletC": l.outlet_c,
                }),
                None => Value::Null,
            };
            let limits = if u.kind == "vessel" {
                BTreeMap::new()
            } else {
                resolver.resolve(u, date)
            };
            let active_bd = match ev {
                Some(e) => json!({
                    "id": e.id,
                    "startedAt": iso(e.started_at),
                    "reason": e.reason,
                    "pic": e.pic,
                    "action": e.action,
                    "latestUpdate": latest_update_by_bd.get(&e.id).cloned().unwrap_or(Value::Null),
                }),
                None => Value::Null,
            };
            json!({
                "id": u.id,
                "sec": u.display_sec,
                "kind": u.kind,
                "previous": prev_json,
                "limits": limits,
                "activeBreakdown": active_bd,
            })
        })
        .collect();

    let session_json = match &session_row {
        Some(row) => {
            let draft_raw: Option<String> = row.try_get("draft").map_err(db_err)?;
            let values_val = if let Some(sv) = stored_values {
                sv
            } else if let Some(raw) = draft_raw {
                serde_json::from_str(&raw).unwrap_or(Value::Null)
            } else {
                Value::Null
            };
            json!({
                "id": row.try_get::<String, _>("id").map_err(db_err)?,
                "status": row.try_get::<String, _>("status").map_err(db_err)?,
                "version": row.try_get::<i32, _>("version").map_err(db_err)?,
                "ownerId": row.try_get::<String, _>("owner_id").map_err(db_err)?,
                "ownerName": row.try_get::<String, _>("owner_name").map_err(db_err)?,
                "updatedAt": iso(row.try_get::<DateTime<Utc>, _>("updated_at").map_err(db_err)?),
                "submittedAt": iso_opt(row.try_get::<Option<DateTime<Utc>>, _>("submitted_at").map_err(db_err)?),
                "revision": row.try_get::<Option<i32>, _>("current_revision").map_err(db_err)?,
                "imported": row.try_get::<Option<String>, _>("import_batch_id").map_err(db_err)?.is_some(),
                "submittedByName": stored_submitted_by,
                "correctionReason": stored_reason,
                "values": values_val,
            })
        }
        None => Value::Null,
    };

    Ok(json!({
        "area": { "id": def.id, "label": def.label, "line": def.line },
        "date": date.format("%Y-%m-%d").to_string(),
        "today": current_today.format("%Y-%m-%d").to_string(),
        "minimumBar": minimum,
        "reference": {
            "bar": def.reference_bar,
            "label": "Referensi tanpa tanggal (PRD), bukan bacaan inspeksi",
        },
        "previousPressure": previous_pressure,
        "roster": roster,
        "session": session_json,
        "permissions": {
            "edit": can_cas(role, "inspect") && date_allowed && own_draft,
            "correct": can_cas(role, "correct") && session_status.as_deref() == Some("submitted"),
        },
    }))
}

pub async fn session_revisions(
    pool: &PgPool,
    scope: &[String],
    session_id: &str,
) -> Result<CasSessionRevisionsDto, AppError> {
    if !is_uuid(session_id) {
        return Err(AppError::not_found("Sesi tidak ditemukan."));
    }
    let session =
        sqlx::query("SELECT area_id, current_revision FROM cas_sessions WHERE id = $1 LIMIT 1")
            .bind(session_id)
            .fetch_optional(pool)
            .await
            .map_err(db_err)?
            .ok_or_else(|| AppError::not_found("Sesi tidak ditemukan."))?;
    let area_id: String = session.try_get("area_id").map_err(db_err)?;
    require_area_in_scope(scope, &area_id, "Sesi")?;
    let current_rev: Option<i32> = session.try_get("current_revision").map_err(db_err)?;

    let rows = sqlx::query(
        r#"
        SELECT revision, submitted_at, submitted_by_name, measured_at, reason
        FROM cas_session_revisions
        WHERE session_id = $1
        ORDER BY revision ASC
        "#,
    )
    .bind(session_id)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;

    let mut items = Vec::with_capacity(rows.len());
    for row in rows {
        let rev: i32 = row.try_get("revision").map_err(db_err)?;
        items.push(CasSessionRevisionItemDto {
            revision: rev,
            submitted_at: iso(row
                .try_get::<DateTime<Utc>, _>("submitted_at")
                .map_err(db_err)?),
            submitted_by_name: row.try_get("submitted_by_name").map_err(db_err)?,
            measured_at: iso(row
                .try_get::<DateTime<Utc>, _>("measured_at")
                .map_err(db_err)?),
            reason: row.try_get("reason").map_err(db_err)?,
            current: Some(rev) == current_rev,
        });
    }
    Ok(CasSessionRevisionsDto { items })
}

pub struct BreakdownFilter<'a> {
    pub area: Option<&'a str>,
    pub status: Option<&'a str>,
    pub kind: Option<&'a str>,
    pub from: Option<&'a str>,
    pub to: Option<&'a str>,
    pub cursor: Option<&'a str>,
}

pub async fn list_breakdowns(
    pool: &PgPool,
    scope: &[String],
    filter: BreakdownFilter<'_>,
) -> Result<CasBreakdownListDto, AppError> {
    let areas = match filter.area.filter(|v| !v.is_empty()) {
        Some(a) => {
            if !is_cas_area_id(a) || !scope.iter().any(|s| s == a) {
                return Err(AppError::not_found("Area tidak ditemukan."));
            }
            vec![a.to_string()]
        }
        None => scope.to_vec(),
    };
    let status = filter.status.filter(|v| !v.is_empty()).unwrap_or("all");
    if !matches!(status, "all" | "active" | "solved") {
        return Err(AppError::bad_request("Status tidak dikenal."));
    }
    let kind = filter.kind.filter(|v| !v.is_empty());
    if let Some(k) = kind
        && !matches!(k, "compressor" | "dryer")
    {
        return Err(AppError::bad_request("Jenis aset tidak dikenal."));
    }
    let from = match filter.from.filter(|v| !v.is_empty()) {
        Some(f) => Some(wib_day_range(parse_date_param(f, "Tanggal awal")?).0),
        None => None,
    };
    let to = match filter.to.filter(|v| !v.is_empty()) {
        Some(t) => Some(wib_day_range(parse_date_param(t, "Tanggal akhir")?).1),
        None => None,
    };
    let cursor = decode_cursor(filter.cursor)?;

    let kind_ids: Option<Vec<String>> = if let Some(k) = kind {
        let rows =
            sqlx::query("SELECT id FROM cas_equipment WHERE kind = $1 AND area_id = ANY($2)")
                .bind(k)
                .bind(scope)
                .fetch_all(pool)
                .await
                .map_err(db_err)?;
        let ids: Vec<String> = rows
            .into_iter()
            .map(|r| r.try_get("id"))
            .collect::<Result<_, _>>()
            .map_err(db_err)?;
        if ids.is_empty() {
            return Ok(CasBreakdownListDto {
                items: Vec::new(),
                next_cursor: None,
                active_count: 0,
            });
        }
        Some(ids)
    } else {
        None
    };

    let push_filters = |qb: &mut QueryBuilder<'_, Postgres>| {
        qb.push(" WHERE area_id = ANY(");
        qb.push_bind(areas.clone());
        qb.push(")");
        if let Some(ref ids) = kind_ids {
            qb.push(" AND equipment_id = ANY(");
            qb.push_bind(ids.clone());
            qb.push(")");
        }
        if status == "active" {
            qb.push(" AND ended_at IS NULL");
        } else if status == "solved" {
            qb.push(" AND ended_at IS NOT NULL");
        }
        if let Some(t) = to {
            qb.push(" AND started_at < ");
            qb.push_bind(t);
        }
        if let Some(f) = from {
            qb.push(" AND (ended_at IS NULL OR ended_at >= ");
            qb.push_bind(f);
            qb.push(")");
        }
    };

    let mut list_qb = QueryBuilder::<Postgres>::new(
        r#"SELECT id, equipment_id, area_id, started_at, ended_at, reason, pic, action, remarks,
                  resolution_action, resolved_by, opened_session_id, opened_by_name,
                  closed_by_name, import_batch_id, end_estimated, version
           FROM cas_breakdowns"#,
    );
    push_filters(&mut list_qb);
    if let Some((cat, ref cid)) = cursor {
        list_qb.push(" AND (started_at < ");
        list_qb.push_bind(cat);
        list_qb.push(" OR (started_at = ");
        list_qb.push_bind(cat);
        list_qb.push(" AND id < ");
        list_qb.push_bind(cid.clone());
        list_qb.push("))");
    }
    list_qb.push(" ORDER BY started_at DESC, id DESC LIMIT ");
    list_qb.push_bind((PAGE + 1) as i64);

    let mut count_qb =
        QueryBuilder::<Postgres>::new("SELECT COUNT(*)::bigint AS n FROM cas_breakdowns");
    push_filters(&mut count_qb);
    count_qb.push(" AND ended_at IS NULL");

    let (raw_rows, count_row) = tokio::try_join!(
        async { list_qb.build().fetch_all(pool).await.map_err(db_err) },
        async { count_qb.build().fetch_one(pool).await.map_err(db_err) }
    )?;

    let active_count = count_row.try_get::<i64, _>("n").map_err(db_err)?.max(0) as usize;
    let has_more = raw_rows.len() > PAGE;
    let events: Vec<BreakdownRow> = raw_rows
        .iter()
        .take(PAGE)
        .map(BreakdownRow::from_row)
        .collect::<Result<_, _>>()
        .map_err(db_err)?;

    let eq_ids: Vec<String> = events
        .iter()
        .map(|e| e.equipment_id.clone())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let bd_ids: Vec<String> = events.iter().map(|e| e.id.clone()).collect();

    let (unit_rows, update_rows) = tokio::try_join!(
        async {
            if eq_ids.is_empty() {
                Ok(Vec::new())
            } else {
                sqlx::query("SELECT id, display_sec, kind FROM cas_equipment WHERE id = ANY($1)")
                    .bind(&eq_ids)
                    .fetch_all(pool)
                    .await
                    .map_err(db_err)
            }
        },
        async {
            if bd_ids.is_empty() {
                Ok(Vec::new())
            } else {
                sqlx::query(
                    r#"
                    SELECT id, breakdown_id, note, pic, actor_name, created_at
                    FROM cas_breakdown_updates
                    WHERE breakdown_id = ANY($1)
                    ORDER BY created_at DESC
                    "#,
                )
                .bind(&bd_ids)
                .fetch_all(pool)
                .await
                .map_err(db_err)
            }
        }
    )?;

    let mut unit_map: HashMap<String, (String, String)> = HashMap::new();
    for r in unit_rows {
        unit_map.insert(
            r.try_get("id").map_err(db_err)?,
            (
                r.try_get("display_sec").map_err(db_err)?,
                r.try_get("kind").map_err(db_err)?,
            ),
        );
    }
    let mut latest_updates: HashMap<String, CasBreakdownUpdateDto> = HashMap::new();
    for r in update_rows {
        let bid: String = r.try_get("breakdown_id").map_err(db_err)?;
        if latest_updates.contains_key(&bid) {
            continue;
        }
        latest_updates.insert(
            bid,
            CasBreakdownUpdateDto {
                id: r.try_get("id").map_err(db_err)?,
                note: r.try_get("note").map_err(db_err)?,
                pic: r.try_get("pic").map_err(db_err)?,
                actor_name: r.try_get("actor_name").map_err(db_err)?,
                created_at: iso(r
                    .try_get::<DateTime<Utc>, _>("created_at")
                    .map_err(db_err)?),
            },
        );
    }

    let next_cursor = if has_more {
        events.last().map(|e| encode_cursor(e.started_at, &e.id))
    } else {
        None
    };

    let items = events
        .into_iter()
        .map(|e| {
            let unit = unit_map
                .get(&e.equipment_id)
                .map(|(s, k)| (s.as_str(), k.as_str()));
            let latest = latest_updates.remove(&e.id);
            e.to_item(unit, latest)
        })
        .collect();

    Ok(CasBreakdownListDto {
        items,
        next_cursor,
        active_count,
    })
}

pub async fn breakdown_detail(
    pool: &PgPool,
    role: &str,
    scope: &[String],
    id: &str,
) -> Result<CasBreakdownDetailDto, AppError> {
    if !is_uuid(id) {
        return Err(AppError::not_found("Breakdown tidak ditemukan."));
    }
    let row = sqlx::query(
        r#"
        SELECT id, equipment_id, area_id, started_at, ended_at, reason, pic, action, remarks,
               resolution_action, resolved_by, opened_session_id, opened_by_name,
               closed_by_name, import_batch_id, end_estimated, version
        FROM cas_breakdowns
        WHERE id = $1
        LIMIT 1
        "#,
    )
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(db_err)?
    .ok_or_else(|| AppError::not_found("Breakdown tidak ditemukan."))?;
    let event = BreakdownRow::from_row(&row).map_err(db_err)?;
    require_area_in_scope(scope, &event.area_id, "Breakdown")?;

    let (unit_row, update_rows) = tokio::try_join!(
        async {
            sqlx::query("SELECT display_sec, kind FROM cas_equipment WHERE id = $1 LIMIT 1")
                .bind(&event.equipment_id)
                .fetch_optional(pool)
                .await
                .map_err(db_err)
        },
        async {
            sqlx::query(
                r#"
                SELECT id, note, pic, actor_name, created_at
                FROM cas_breakdown_updates
                WHERE breakdown_id = $1
                ORDER BY created_at ASC, id ASC
                "#,
            )
            .bind(&event.id)
            .fetch_all(pool)
            .await
            .map_err(db_err)
        }
    )?;

    let unit_pair = match unit_row {
        Some(r) => Some((
            r.try_get::<String, _>("display_sec").map_err(db_err)?,
            r.try_get::<String, _>("kind").map_err(db_err)?,
        )),
        None => None,
    };
    let updates: Vec<CasBreakdownUpdateDto> = update_rows
        .into_iter()
        .map(|r| {
            Ok(CasBreakdownUpdateDto {
                id: r.try_get("id")?,
                note: r.try_get("note")?,
                pic: r.try_get("pic")?,
                actor_name: r.try_get("actor_name")?,
                created_at: iso(r.try_get::<DateTime<Utc>, _>("created_at")?),
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_err)?;

    let latest = updates.last().cloned();
    let can_update = event.ended_at.is_none() && can_cas(role, "progress");
    let item = event.to_item(
        unit_pair.as_ref().map(|(s, k)| (s.as_str(), k.as_str())),
        latest,
    );
    Ok(CasBreakdownDetailDto {
        item,
        updates,
        can_update,
    })
}

pub async fn list_equipment(
    pool: &PgPool,
    scope: &[String],
    area: Option<&str>,
) -> Result<CasEquipmentListDto, AppError> {
    let areas = match area.filter(|v| !v.is_empty()) {
        Some(a) => {
            if !is_cas_area_id(a) || !scope.iter().any(|s| s == a) {
                return Err(AppError::not_found("Area tidak ditemukan."));
            }
            vec![a.to_string()]
        }
        None => scope.to_vec(),
    };
    let rows = sqlx::query(
        r#"
        SELECT id, area_id, display_sec, kind, name, manufacturer, model, serial,
               installed_on, commissioned_on, specs, host_asset_id,
               effective_from, retired_on, version
        FROM cas_equipment
        WHERE area_id = ANY($1)
        ORDER BY sort_order ASC
        "#,
    )
    .bind(&areas)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;

    let items = rows
        .iter()
        .map(|r| UnitRow::from_row(r).map(|u| u.to_view()))
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    Ok(CasEquipmentListDto { items })
}

pub async fn plant_dashboard(
    pool: &PgPool,
    scope: &[String],
    date_input: Option<&str>,
    now: DateTime<Utc>,
) -> Result<CasPlantDashboardDto, AppError> {
    let (date, today, at) = dashboard_date(date_input, now)?;
    let units = fetch_units_on(pool, scope, date).await?;
    let unit_ids: Vec<String> = units.iter().map(|u| u.id.clone()).collect();

    let (events, latest, limits, day_sessions, open_watch_rows) = tokio::try_join!(
        fetch_active_events(pool, &unit_ids, at),
        fetch_latest_readings(pool, &unit_ids, date, false, 2),
        fetch_limits_at(pool, &units, at),
        async {
            sqlx::query(
                r#"
                SELECT area_id, status, owner_name, submitted_at
                FROM cas_sessions
                WHERE business_date = $1 AND area_id = ANY($2)
                "#,
            )
            .bind(date)
            .bind(scope)
            .fetch_all(pool)
            .await
            .map_err(db_err)
        },
        async {
            sqlx::query(
                r#"
                SELECT w.id, w.equipment_id, e.display_sec, w.area_id, w.parameter,
                       w.finding, w.started_at, w.pic
                FROM cas_watchlist w
                INNER JOIN cas_equipment e ON e.id = w.equipment_id
                WHERE w.area_id = ANY($1)
                  AND w.started_at <= $2
                  AND (w.closed_at IS NULL OR w.closed_at > $2)
                ORDER BY w.started_at ASC
                "#,
            )
            .bind(scope)
            .bind(at)
            .fetch_all(pool)
            .await
            .map_err(db_err)
        }
    )?;

    let mut open_watch_keys: Vec<(String, String, String)> =
        Vec::with_capacity(open_watch_rows.len());
    let mut watch_items: Vec<CasDashboardWatchItemDto> = Vec::with_capacity(open_watch_rows.len());
    for row in open_watch_rows {
        let id: String = row.try_get("id").map_err(db_err)?;
        let eq_id: String = row.try_get("equipment_id").map_err(db_err)?;
        let param: String = row.try_get("parameter").map_err(db_err)?;
        open_watch_keys.push((id.clone(), eq_id.clone(), param.clone()));
        watch_items.push(CasDashboardWatchItemDto {
            id,
            equipment_id: eq_id,
            sec: row.try_get("display_sec").map_err(db_err)?,
            area_id: row.try_get("area_id").map_err(db_err)?,
            parameter: param,
            finding: row.try_get("finding").map_err(db_err)?,
            started_at: iso(row
                .try_get::<DateTime<Utc>, _>("started_at")
                .map_err(db_err)?),
            pic: row.try_get("pic").map_err(db_err)?,
        });
    }

    let findings = current_findings_list(&units, &latest, &limits, date, Some(&open_watch_keys));

    let mut sessions_by_area: HashMap<String, (String, String, Option<DateTime<Utc>>)> =
        HashMap::new();
    let mut submitted_count = 0usize;
    let mut last_submitted: Option<DateTime<Utc>> = None;
    for row in day_sessions {
        let aid: String = row.try_get("area_id").map_err(db_err)?;
        let status: String = row.try_get("status").map_err(db_err)?;
        let owner_name: String = row.try_get("owner_name").map_err(db_err)?;
        let submitted_at: Option<DateTime<Utc>> = row.try_get("submitted_at").map_err(db_err)?;
        if status == "submitted" {
            submitted_count += 1;
            if let Some(st) = submitted_at
                && last_submitted.is_none_or(|cur| st > cur)
            {
                last_submitted = Some(st);
            }
        }
        sessions_by_area.insert(aid, (status, owner_name, submitted_at));
    }

    let mut areas = Vec::with_capacity(scope.len());
    for id in scope {
        let Some(def) = cas_area(id) else {
            continue;
        };
        let area_units: Vec<&UnitRow> = units.iter().filter(|u| u.area_id == *id).collect();
        let compressors: Vec<CasUnitSummaryDto> = area_units
            .iter()
            .filter(|u| u.kind == "compressor")
            .map(|u| {
                build_unit_summary(
                    u,
                    latest.get(&u.id),
                    events.iter().find(|e| e.equipment_id == u.id),
                    date,
                    None,
                )
            })
            .collect();
        let dryers: Vec<CasUnitSummaryDto> = area_units
            .iter()
            .filter(|u| u.kind == "dryer")
            .map(|u| {
                build_unit_summary(
                    u,
                    latest.get(&u.id),
                    events.iter().find(|e| e.equipment_id == u.id),
                    date,
                    None,
                )
            })
            .collect();
        let vessel = area_units.iter().copied().find(|u| u.kind == "vessel");
        let comp_states: Vec<&str> = compressors
            .iter()
            .filter_map(|c| c.state.as_deref())
            .collect();
        let availability = cas_availability(&comp_states);
        let pressure = build_pressure_summary(
            id,
            vessel,
            vessel.and_then(|v| latest.get(&v.id)),
            vessel.and_then(|v| limits.get(&v.id)),
            date,
        );
        let breakdowns = CasAreaBreakdownsDto {
            compressor: compressors.iter().filter(|c| c.breakdown.is_some()).count(),
            dryer: dryers.iter().filter(|d| d.breakdown.is_some()).count(),
        };
        let session = sessions_by_area
            .get(id)
            .map(|(status, owner, sub)| CasSessionBriefDto {
                status: status.clone(),
                owner_name: owner.clone(),
                submitted_at: iso_opt(*sub),
            });
        let area_findings = findings.iter().filter(|f| f.area_id == *id).count();
        areas.push(CasDashboardAreaDto {
            id: id.clone(),
            label: def.label.to_string(),
            line: def.line,
            availability,
            compressors,
            dryers,
            pressure,
            breakdowns,
            session,
            findings: area_findings,
        });
    }

    let empty_limits = BTreeMap::new();
    let mut headroom = Vec::new();
    for u in units.iter().filter(|u| u.kind != "vessel") {
        let current = latest
            .get(&u.id)
            .and_then(|v| v.first())
            .filter(|r| r.business_date == date);
        let iso_at = current.map(|r| iso(r.measured_at));
        let measured = current.zip(iso_at.as_deref()).map(|(r, ts)| r.measured(ts));
        let u_limits = limits.get(&u.id).unwrap_or(&empty_limits);
        headroom.extend(cas_headroom(
            &u.id,
            &u.display_sec,
            &u.kind,
            &u.area_id,
            measured.as_ref(),
            u_limits,
        ));
    }
    headroom.sort_by(|a, b| a.margin.total_cmp(&b.margin));

    let avs: Vec<_> = areas.iter().map(|a| a.availability.clone()).collect();
    let totals = CasDashboardTotalsDto {
        availability: cas_plant_availability(&avs),
        units: CasAreaCountsDto {
            compressor: units.iter().filter(|u| u.kind == "compressor").count(),
            dryer: units.iter().filter(|u| u.kind == "dryer").count(),
            vessel: units.iter().filter(|u| u.kind == "vessel").count(),
        },
        breakdowns: CasAreaBreakdownsDto {
            compressor: areas.iter().map(|a| a.breakdowns.compressor).sum(),
            dryer: areas.iter().map(|a| a.breakdowns.dryer).sum(),
        },
        coverage: CasDashboardCoverageDto {
            submitted: submitted_count,
            total: scope.len(),
        },
        low_pressure: areas
            .iter()
            .filter(|a| {
                a.pressure
                    .as_ref()
                    .and_then(|p| p.reading.as_ref())
                    .is_some_and(|r| r.current && r.low == Some(true))
            })
            .count(),
        watchlist: CasDashboardWatchTotalsDto {
            manual: watch_items.len(),
            findings: findings.len(),
        },
        last_submitted_at: iso_opt(last_submitted),
    };

    Ok(CasPlantDashboardDto {
        date: date.format("%Y-%m-%d").to_string(),
        today: today.format("%Y-%m-%d").to_string(),
        totals,
        areas,
        findings,
        watch_items,
        headroom,
    })
}

pub async fn area_detail(
    pool: &PgPool,
    scope: &[String],
    area_id: &str,
    date_input: Option<&str>,
    now: DateTime<Utc>,
) -> Result<CasAreaDetailDto, AppError> {
    require_area_in_scope(scope, area_id, "Area")?;
    let def = cas_area(area_id).ok_or_else(|| AppError::not_found("Area tidak ditemukan."))?;
    let (date, today, at) = dashboard_date(date_input, now)?;
    let units = fetch_units_on(pool, &[area_id.to_string()], date).await?;
    let unit_ids: Vec<String> = units.iter().map(|u| u.id.clone()).collect();
    let from = date - Duration::days(29);

    let (events, latest, limits, session_row, context_rows, resolver) = tokio::try_join!(
        fetch_active_events(pool, &unit_ids, at),
        fetch_latest_readings(pool, &unit_ids, date, false, 2),
        fetch_limits_at(pool, &units, at),
        async {
            sqlx::query(
                r#"
                SELECT status, owner_name, submitted_at
                FROM cas_sessions
                WHERE area_id = $1 AND business_date = $2
                LIMIT 1
                "#,
            )
            .bind(area_id)
            .bind(date)
            .fetch_optional(pool)
            .await
            .map_err(db_err)
        },
        async {
            if def.line.is_some() {
                sqlx::query(
                    r#"
                    SELECT s.business_date, v.raw_mill, v.cooling_tower, v.flow, v.measured_at
                    FROM cas_sessions s
                    INNER JOIN cas_session_revisions v
                      ON v.session_id = s.id AND v.revision = s.current_revision
                    WHERE s.area_id = $1
                      AND s.status = 'submitted'
                      AND s.business_date BETWEEN $2 AND $3
                    ORDER BY s.business_date DESC
                    "#,
                )
                .bind(area_id)
                .bind(from)
                .bind(date)
                .fetch_all(pool)
                .await
                .map_err(db_err)
            } else {
                Ok(Vec::new())
            }
        },
        fetch_limits_resolver(pool, &units, now)
    )?;

    let compressors: Vec<CasUnitSummaryDto> = units
        .iter()
        .filter(|u| u.kind == "compressor")
        .map(|u| {
            build_unit_summary(
                u,
                latest.get(&u.id),
                events.iter().find(|e| e.equipment_id == u.id),
                date,
                Some(&resolver),
            )
        })
        .collect();
    let dryers: Vec<CasUnitSummaryDto> = units
        .iter()
        .filter(|u| u.kind == "dryer")
        .map(|u| {
            build_unit_summary(
                u,
                latest.get(&u.id),
                events.iter().find(|e| e.equipment_id == u.id),
                date,
                Some(&resolver),
            )
        })
        .collect();
    let vessel = units.iter().find(|u| u.kind == "vessel");
    let comp_states: Vec<&str> = compressors
        .iter()
        .filter_map(|c| c.state.as_deref())
        .collect();
    let availability = cas_availability(&comp_states);
    let pressure = build_pressure_summary(
        area_id,
        vessel,
        vessel.and_then(|v| latest.get(&v.id)),
        vessel.and_then(|v| limits.get(&v.id)),
        date,
    );
    let breakdowns = CasAreaBreakdownsDto {
        compressor: compressors.iter().filter(|c| c.breakdown.is_some()).count(),
        dryer: dryers.iter().filter(|d| d.breakdown.is_some()).count(),
    };
    let session = match session_row {
        Some(r) => Some(CasSessionBriefDto {
            status: r.try_get("status").map_err(db_err)?,
            owner_name: r.try_get("owner_name").map_err(db_err)?,
            submitted_at: iso_opt(
                r.try_get::<Option<DateTime<Utc>>, _>("submitted_at")
                    .map_err(db_err)?,
            ),
        }),
        None => None,
    };
    let context = if def.line.is_some() {
        let mut list = Vec::with_capacity(context_rows.len());
        for r in context_rows {
            list.push(CasAreaContextPointDto {
                date: r
                    .try_get::<NaiveDate, _>("business_date")
                    .map_err(db_err)?
                    .format("%Y-%m-%d")
                    .to_string(),
                raw_mill: r.try_get("raw_mill").map_err(db_err)?,
                cooling_tower: r.try_get("cooling_tower").map_err(db_err)?,
                flow: decimal_opt(r.try_get::<Option<Decimal>, _>("flow").map_err(db_err)?),
                measured_at: iso(r
                    .try_get::<DateTime<Utc>, _>("measured_at")
                    .map_err(db_err)?),
            });
        }
        Some(list)
    } else {
        None
    };

    Ok(CasAreaDetailDto {
        date: date.format("%Y-%m-%d").to_string(),
        today: today.format("%Y-%m-%d").to_string(),
        id: def.id.to_string(),
        label: def.label.to_string(),
        line: def.line,
        availability,
        compressors,
        dryers,
        pressure,
        breakdowns,
        vessel: def.vessel.to_string(),
        session,
        findings: current_findings_list(&units, &latest, &limits, date, None),
        context,
        context_from: from.format("%Y-%m-%d").to_string(),
    })
}

pub async fn equipment_detail(
    pool: &PgPool,
    role: &str,
    scope: &[String],
    id: &str,
    date_input: Option<&str>,
    now: DateTime<Utc>,
) -> Result<CasEquipmentDetailDto, AppError> {
    if !is_uuid(id) {
        return Err(AppError::not_found("Aset tidak ditemukan."));
    }
    let unit_row = sqlx::query(
        r#"
        SELECT id, area_id, display_sec, kind, name, manufacturer, model, serial,
               installed_on, commissioned_on, specs, host_asset_id,
               effective_from, retired_on, version
        FROM cas_equipment
        WHERE id = $1
        LIMIT 1
        "#,
    )
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(db_err)?
    .ok_or_else(|| AppError::not_found("Aset tidak ditemukan."))?;
    let unit = UnitRow::from_row(&unit_row).map_err(db_err)?;
    require_area_in_scope(scope, &unit.area_id, "Aset")?;
    let (date, today, at) = dashboard_date(date_input, now)?;

    let link_rows = if unit.kind == "dryer" {
        sqlx::query(
            r#"
            SELECT id, compressor_id, dryer_id, effective_from, ended_on, created_by_name
            FROM cas_relationships
            WHERE dryer_id = $1
            ORDER BY effective_from DESC
            "#,
        )
        .bind(&unit.id)
        .fetch_all(pool)
        .await
        .map_err(db_err)?
    } else {
        sqlx::query(
            r#"
            SELECT id, compressor_id, dryer_id, effective_from, ended_on, created_by_name
            FROM cas_relationships
            WHERE compressor_id = $1
            ORDER BY effective_from DESC
            "#,
        )
        .bind(&unit.id)
        .fetch_all(pool)
        .await
        .map_err(db_err)?
    };

    struct LinkRec {
        id: String,
        other_id: String,
        effective_from: NaiveDate,
        ended_on: Option<NaiveDate>,
        created_by_name: String,
    }
    let mut links = Vec::with_capacity(link_rows.len());
    for r in link_rows {
        let other_id: String = if unit.kind == "dryer" {
            r.try_get("compressor_id").map_err(db_err)?
        } else {
            r.try_get("dryer_id").map_err(db_err)?
        };
        links.push(LinkRec {
            id: r.try_get("id").map_err(db_err)?,
            other_id,
            effective_from: r.try_get("effective_from").map_err(db_err)?,
            ended_on: r.try_get("ended_on").map_err(db_err)?,
            created_by_name: r.try_get("created_by_name").map_err(db_err)?,
        });
    }
    let active_links: Vec<&LinkRec> = links
        .iter()
        .filter(|l| l.effective_from <= date && l.ended_on.is_none_or(|e| e > date))
        .collect();
    let related_ids: Vec<String> = active_links.iter().map(|l| l.other_id.clone()).collect();
    let all_linked_ids: Vec<String> = links
        .iter()
        .map(|l| l.other_id.clone())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();

    let single_unit = vec![unit.clone()];
    let single_unit_id = [unit.id.clone()];
    let (
        history_map,
        event_rows,
        meter_rows,
        watch_rows,
        linked_unit_rows,
        limits_map,
        resolver,
        related_latest,
        related_events,
    ) = tokio::try_join!(
        fetch_latest_readings(pool, &single_unit_id, date, false, 30),
        async {
            sqlx::query(
                r#"
                SELECT id, equipment_id, area_id, started_at, ended_at, reason, pic, action, remarks,
                       resolution_action, resolved_by, opened_session_id, opened_by_name,
                       closed_by_name, import_batch_id, end_estimated, version
                FROM cas_breakdowns
                WHERE equipment_id = $1
                ORDER BY started_at DESC
                LIMIT 20
                "#,
            )
            .bind(&unit.id)
            .fetch_all(pool)
            .await
            .map_err(db_err)
        },
        async {
            sqlx::query(
                r#"
                SELECT id, type, occurred_at, meter_before, meter_after, notes, created_by_name
                FROM cas_meter_events
                WHERE equipment_id = $1
                ORDER BY occurred_at DESC
                "#,
            )
            .bind(&unit.id)
            .fetch_all(pool)
            .await
            .map_err(db_err)
        },
        async {
            sqlx::query(
                r#"
                SELECT id, parameter, finding, status, started_at, closed_at, pic
                FROM cas_watchlist
                WHERE equipment_id = $1
                ORDER BY started_at DESC
                LIMIT 20
                "#,
            )
            .bind(&unit.id)
            .fetch_all(pool)
            .await
            .map_err(db_err)
        },
        async {
            if all_linked_ids.is_empty() {
                Ok(Vec::new())
            } else {
                sqlx::query(
                    r#"
                    SELECT id, area_id, display_sec, kind, name, manufacturer, model, serial,
                           installed_on, commissioned_on, specs, host_asset_id,
                           effective_from, retired_on, version
                    FROM cas_equipment
                    WHERE id = ANY($1)
                    "#,
                )
                .bind(&all_linked_ids)
                .fetch_all(pool)
                .await
                .map_err(db_err)
            }
        },
        fetch_limits_at(pool, &single_unit, at),
        fetch_limits_resolver(pool, &single_unit, now),
        fetch_latest_readings(pool, &related_ids, date, false, 1),
        fetch_active_events(pool, &related_ids, at)
    )?;

    let readings = history_map.get(&unit.id).cloned().unwrap_or_default();
    let events: Vec<BreakdownRow> = event_rows
        .iter()
        .map(BreakdownRow::from_row)
        .collect::<Result<_, _>>()
        .map_err(db_err)?;
    let active_event = events
        .iter()
        .find(|e| e.started_at <= at && e.ended_at.is_none_or(|end| end > at));

    let linked_units: HashMap<String, UnitRow> = linked_unit_rows
        .iter()
        .map(|r| UnitRow::from_row(r).map(|u| (u.id.clone(), u)))
        .collect::<Result<_, _>>()
        .map_err(db_err)?;

    let mut meter_events_views = Vec::with_capacity(meter_rows.len());
    let mut meter_event_tuples = Vec::with_capacity(meter_rows.len());
    for r in meter_rows {
        let occurred_at: DateTime<Utc> = r.try_get("occurred_at").map_err(db_err)?;
        let before_dec: Option<Decimal> = r.try_get("meter_before").map_err(db_err)?;
        let after_dec: Decimal = r.try_get("meter_after").map_err(db_err)?;
        let before_f = before_dec.and_then(|d| d.to_string().parse::<f64>().ok());
        let after_f = after_dec.to_string().parse::<f64>().unwrap_or(0.0);
        meter_event_tuples.push((occurred_at, before_f, after_f));
        meter_events_views.push(CasMeterEventViewDto {
            id: r.try_get("id").map_err(db_err)?,
            r#type: r.try_get("type").map_err(db_err)?,
            occurred_at: iso(occurred_at),
            meter_before: decimal_opt(before_dec),
            meter_after: decimal_canonical(after_dec),
            notes: r.try_get("notes").map_err(db_err)?,
            created_by_name: r.try_get("created_by_name").map_err(db_err)?,
        });
    }

    let intervals = if unit.kind == "compressor" {
        let reading_tuples: Vec<(DateTime<Utc>, f64)> = readings
            .iter()
            .filter_map(|r| {
                let rh = r.running_hours.as_deref().and_then(parse_cas_number)?;
                Some((r.measured_at, rh))
            })
            .collect();
        compute_meter_intervals(&reading_tuples, &meter_event_tuples)
    } else {
        Vec::new()
    };

    let filtered_limits: BTreeMap<String, String> = limits_map
        .get(&unit.id)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|(p, _)| threshold_param_def(p).is_some_and(|def| def.kind == unit.kind))
        .collect();

    let summary = build_unit_summary(&unit, Some(&readings), active_event, date, Some(&resolver));
    let pressure = if unit.kind == "vessel" {
        build_pressure_summary(
            &unit.area_id,
            Some(&unit),
            Some(&readings),
            limits_map.get(&unit.id),
            date,
        )
    } else {
        None
    };

    let reading_views = readings
        .iter()
        .map(|r| {
            let over = over_of(&unit, r, &resolver.resolve(&unit, r.business_date));
            r.to_view(Some(over))
        })
        .collect();

    let meter = CasEquipmentMeterSummaryDto {
        last: intervals.last().cloned(),
        flagged: intervals.into_iter().filter(|i| i.flagged).collect(),
    };

    let breakdown_views = events
        .iter()
        .map(|e| CasEquipmentBreakdownDto {
            id: e.id.clone(),
            started_at: iso(e.started_at),
            ended_at: iso_opt(e.ended_at),
            reason: e.reason.clone(),
            pic: e.pic.clone(),
            active_on_date: e.started_at <= at && e.ended_at.is_none_or(|end| end > at),
            resolution_action: e.resolution_action.clone(),
            resolved_by: e.resolved_by.clone(),
        })
        .collect();

    let watchlist = watch_rows
        .into_iter()
        .map(|r| {
            Ok(CasEquipmentWatchBriefDto {
                id: r.try_get("id")?,
                parameter: r.try_get("parameter")?,
                finding: r.try_get("finding")?,
                status: r.try_get("status")?,
                started_at: iso(r.try_get::<DateTime<Utc>, _>("started_at")?),
                closed_at: iso_opt(r.try_get::<Option<DateTime<Utc>>, _>("closed_at")?),
                pic: r.try_get("pic")?,
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_err)?;

    let related = active_links
        .iter()
        .filter_map(|l| {
            let other = linked_units.get(&l.other_id)?;
            Some(CasRelatedUnitDto {
                relationship_id: l.id.clone(),
                summary: build_unit_summary(
                    other,
                    related_latest.get(&other.id),
                    related_events.iter().find(|e| e.equipment_id == other.id),
                    date,
                    None,
                ),
            })
        })
        .collect();

    let relationships = links
        .iter()
        .map(|l| CasRelationshipViewDto {
            id: l.id.clone(),
            other_id: l.other_id.clone(),
            other_sec: linked_units.get(&l.other_id).map(|u| u.display_sec.clone()),
            effective_from: l.effective_from.format("%Y-%m-%d").to_string(),
            ended_on: l.ended_on.map(|d| d.format("%Y-%m-%d").to_string()),
            created_by_name: l.created_by_name.clone(),
        })
        .collect();

    Ok(CasEquipmentDetailDto {
        date: date.format("%Y-%m-%d").to_string(),
        today: today.format("%Y-%m-%d").to_string(),
        unit: unit.to_view(),
        summary,
        pressure,
        limits: filtered_limits,
        readings: reading_views,
        meter,
        breakdowns: breakdown_views,
        meter_events: meter_events_views,
        watchlist,
        related,
        relationships,
        can_manage: can_cas(role, "manage"),
        can_watch: can_cas(role, "watch"),
    })
}

fn watch_item_from_row(
    row: &sqlx::postgres::PgRow,
    at: Option<DateTime<Utc>>,
    last_update_at: Option<Option<String>>,
) -> Result<CasWatchItemDto, sqlx::Error> {
    let closed_at: Option<DateTime<Utc>> = row.try_get("closed_at")?;
    let closed = closed_at.is_some_and(|c| at.is_none_or(|a| c <= a));
    Ok(CasWatchItemDto {
        id: row.try_get("id")?,
        equipment_id: row.try_get("equipment_id")?,
        sec: row.try_get("display_sec")?,
        area_id: row.try_get("area_id")?,
        parameter: row.try_get("parameter")?,
        finding: row.try_get("finding")?,
        started_at: iso(row.try_get::<DateTime<Utc>, _>("started_at")?),
        pic: row.try_get("pic")?,
        recommended_action: row.try_get("recommended_action")?,
        condition: row.try_get("current_condition")?,
        status: if closed {
            "closed".to_string()
        } else {
            "open".to_string()
        },
        closed_at: if closed { iso_opt(closed_at) } else { None },
        close_reason: if closed {
            row.try_get("close_reason")?
        } else {
            None
        },
        closed_by_name: if closed {
            row.try_get("closed_by_name")?
        } else {
            None
        },
        source_ref: row.try_get("source_ref")?,
        created_by_name: row.try_get("created_by_name")?,
        version: row.try_get("version")?,
        updated_at: iso(row.try_get::<DateTime<Utc>, _>("updated_at")?),
        last_update_at,
    })
}

pub async fn watchlist_view(
    pool: &PgPool,
    role: &str,
    scope: &[String],
    date_input: Option<&str>,
    area_id: Option<&str>,
    status_input: Option<&str>,
    now: DateTime<Utc>,
) -> Result<CasWatchlistViewDto, AppError> {
    let (date, today, at) = dashboard_date(date_input, now)?;
    let areas = match area_id.filter(|v| !v.is_empty()) {
        Some(a) => {
            require_area_in_scope(scope, a, "Area")?;
            vec![a.to_string()]
        }
        None => scope.to_vec(),
    };
    let status = status_input.filter(|v| !v.is_empty()).unwrap_or("open");
    if !matches!(status, "open" | "closed" | "all") {
        return Err(AppError::bad_request("Status Watchlist tidak dikenal."));
    }

    let units = fetch_units_on(pool, &areas, date).await?;
    let unit_ids: Vec<String> = units.iter().map(|u| u.id.clone()).collect();

    let (bd_rows, latest, limits, open_rows, item_rows) = tokio::try_join!(
        async {
            sqlx::query(
                r#"
                SELECT b.id, b.equipment_id, e.display_sec, e.kind, b.area_id,
                       b.started_at, b.reason, b.pic
                FROM cas_breakdowns b
                INNER JOIN cas_equipment e ON e.id = b.equipment_id
                WHERE b.area_id = ANY($1)
                  AND b.started_at <= $2
                  AND (b.ended_at IS NULL OR b.ended_at > $2)
                ORDER BY b.started_at ASC
                "#,
            )
            .bind(&areas)
            .bind(at)
            .fetch_all(pool)
            .await
            .map_err(db_err)
        },
        fetch_latest_readings(pool, &unit_ids, date, false, 1),
        fetch_limits_at(pool, &units, at),
        async {
            sqlx::query(
                r#"
                SELECT id, equipment_id, parameter
                FROM cas_watchlist
                WHERE area_id = ANY($1)
                  AND started_at <= $2
                  AND (closed_at IS NULL OR closed_at > $2)
                "#,
            )
            .bind(&areas)
            .bind(at)
            .fetch_all(pool)
            .await
            .map_err(db_err)
        },
        async {
            let mut qb = QueryBuilder::<Postgres>::new(
                r#"SELECT w.id, w.equipment_id, e.display_sec, w.area_id, w.parameter,
                          w.finding, w.started_at, w.pic, w.recommended_action,
                          w.current_condition, w.closed_at, w.close_reason, w.closed_by_name,
                          w.source_ref, w.created_by_name, w.version, w.updated_at
                   FROM cas_watchlist w
                   INNER JOIN cas_equipment e ON e.id = w.equipment_id
                   WHERE w.area_id = ANY("#,
            );
            qb.push_bind(areas.clone());
            qb.push(") AND w.started_at <= ");
            qb.push_bind(at);
            if status == "open" {
                qb.push(" AND (w.closed_at IS NULL OR w.closed_at > ");
                qb.push_bind(at);
                qb.push(")");
            } else if status == "closed" {
                qb.push(" AND w.closed_at <= ");
                qb.push_bind(at);
            }
            qb.push(" ORDER BY w.started_at DESC, w.id DESC LIMIT ");
            qb.push_bind((WATCHLIST_LIMIT + 1) as i64);
            qb.build().fetch_all(pool).await.map_err(db_err)
        }
    )?;

    let truncated = item_rows.len() > WATCHLIST_LIMIT;
    let shown = &item_rows[..item_rows.len().min(WATCHLIST_LIMIT)];
    let shown_ids: Vec<String> = shown
        .iter()
        .map(|r| r.try_get("id"))
        .collect::<Result<_, _>>()
        .map_err(db_err)?;

    let mut last_update_map: HashMap<String, String> = HashMap::new();
    if !shown_ids.is_empty() {
        let lu_rows = sqlx::query(
            r#"
            SELECT watchlist_id, MAX(created_at) AS at
            FROM cas_watchlist_updates
            WHERE watchlist_id = ANY($1) AND created_at <= $2
            GROUP BY watchlist_id
            "#,
        )
        .bind(&shown_ids)
        .bind(at)
        .fetch_all(pool)
        .await
        .map_err(db_err)?;
        for r in lu_rows {
            let wid: String = r.try_get("watchlist_id").map_err(db_err)?;
            let max_at: DateTime<Utc> = r.try_get("at").map_err(db_err)?;
            last_update_map.insert(wid, iso(max_at));
        }
    }

    let mut breakdowns: Vec<CasWatchBreakdownDto> = bd_rows
        .into_iter()
        .map(|r| {
            let started_at: DateTime<Utc> = r.try_get("started_at")?;
            Ok(CasWatchBreakdownDto {
                id: r.try_get("id")?,
                equipment_id: r.try_get("equipment_id")?,
                sec: r.try_get("display_sec")?,
                kind: r.try_get("kind")?,
                area_id: r.try_get("area_id")?,
                started_at: iso(started_at),
                reason: r.try_get("reason")?,
                pic: r.try_get("pic")?,
                age_days: days_between(wib_date(started_at), date),
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_err)?;
    breakdowns.sort_by(|a, b| a.started_at.cmp(&b.started_at));

    let open_keys: Vec<(String, String, String)> = open_rows
        .into_iter()
        .map(|r| {
            Ok((
                r.try_get("id")?,
                r.try_get("equipment_id")?,
                r.try_get("parameter")?,
            ))
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_err)?;
    let findings = current_findings_list(&units, &latest, &limits, date, Some(&open_keys));

    let items: Vec<CasWatchItemDto> = shown
        .iter()
        .map(|r| {
            let id: String = r.try_get("id")?;
            let lu = last_update_map.get(&id).cloned();
            watch_item_from_row(r, Some(at), Some(lu))
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_err)?;

    Ok(CasWatchlistViewDto {
        date: date.format("%Y-%m-%d").to_string(),
        today: today.format("%Y-%m-%d").to_string(),
        status: status.to_string(),
        breakdowns,
        findings,
        items,
        truncated,
        can_watch: can_cas(role, "watch"),
    })
}

pub async fn watch_detail(
    pool: &PgPool,
    role: &str,
    scope: &[String],
    id: &str,
) -> Result<CasWatchDetailDto, AppError> {
    if !is_uuid(id) {
        return Err(AppError::not_found("Item Watchlist tidak ditemukan."));
    }
    let row = sqlx::query(
        r#"
        SELECT w.id, w.equipment_id, e.display_sec, w.area_id, w.parameter,
               w.finding, w.started_at, w.pic, w.recommended_action,
               w.current_condition, w.closed_at, w.close_reason, w.closed_by_name,
               w.source_ref, w.created_by_name, w.version, w.updated_at
        FROM cas_watchlist w
        INNER JOIN cas_equipment e ON e.id = w.equipment_id
        WHERE w.id = $1
        LIMIT 1
        "#,
    )
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(db_err)?
    .ok_or_else(|| AppError::not_found("Item Watchlist tidak ditemukan."))?;

    let area_id: String = row.try_get("area_id").map_err(db_err)?;
    require_area_in_scope(scope, &area_id, "Item Watchlist")?;

    let update_rows = sqlx::query(
        r#"
        SELECT id, note, current_condition, actor_name, created_at
        FROM cas_watchlist_updates
        WHERE watchlist_id = $1
        ORDER BY created_at ASC, id ASC
        "#,
    )
    .bind(id)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;

    let updates = update_rows
        .into_iter()
        .map(|r| {
            Ok(CasWatchUpdateDto {
                id: r.try_get("id")?,
                note: r.try_get("note")?,
                condition: r.try_get("current_condition")?,
                actor_name: r.try_get("actor_name")?,
                created_at: iso(r.try_get::<DateTime<Utc>, _>("created_at")?),
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_err)?;

    Ok(CasWatchDetailDto {
        item: watch_item_from_row(&row, None, None).map_err(db_err)?,
        updates,
        can_watch: can_cas(role, "watch"),
    })
}

pub async fn list_thresholds(
    pool: &PgPool,
    scope: &[String],
    area: Option<&str>,
    now: DateTime<Utc>,
) -> Result<CasThresholdListDto, AppError> {
    let areas = match area.filter(|v| !v.is_empty()) {
        Some(a) => {
            require_area_in_scope(scope, a, "Area")?;
            vec![a.to_string()]
        }
        None => scope.to_vec(),
    };
    let unit_rows =
        sqlx::query("SELECT id, area_id, display_sec FROM cas_equipment WHERE area_id = ANY($1)")
            .bind(&areas)
            .fetch_all(pool)
            .await
            .map_err(db_err)?;

    let mut unit_map: HashMap<String, (String, String)> = HashMap::new();
    let mut unit_ids = Vec::with_capacity(unit_rows.len());
    for r in unit_rows {
        let id: String = r.try_get("id").map_err(db_err)?;
        let aid: String = r.try_get("area_id").map_err(db_err)?;
        let sec: String = r.try_get("display_sec").map_err(db_err)?;
        unit_ids.push(id.clone());
        unit_map.insert(id, (sec, aid));
    }

    let rows = sqlx::query(
        r#"
        SELECT id, scope_type, scope_id, parameter, value, unit, effective_from, approved_by
        FROM cas_thresholds
        WHERE (scope_type = 'area' AND scope_id = ANY($1))
           OR (scope_type = 'equipment' AND scope_id = ANY($2))
        ORDER BY scope_type ASC, scope_id ASC, parameter ASC, effective_from DESC
        "#,
    )
    .bind(&areas)
    .bind(&unit_ids)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;

    let mut seen: HashSet<(String, String, String)> = HashSet::new();
    let mut items = Vec::with_capacity(rows.len());
    for r in rows {
        let st: String = r.try_get("scope_type").map_err(db_err)?;
        let sid: String = r.try_get("scope_id").map_err(db_err)?;
        let param: String = r.try_get("parameter").map_err(db_err)?;
        let eff: DateTime<Utc> = r.try_get("effective_from").map_err(db_err)?;
        let key = (st.clone(), sid.clone(), param.clone());
        let current = eff <= now && !seen.contains(&key);
        if eff <= now {
            seen.insert(key);
        }
        let (scope_label, area_id) = if st == "equipment" {
            unit_map
                .get(&sid)
                .cloned()
                .unwrap_or_else(|| (sid.clone(), sid.clone()))
        } else {
            (area_label(&sid).to_string(), sid.clone())
        };
        items.push(CasThresholdItemDto {
            id: r.try_get("id").map_err(db_err)?,
            scope_type: st,
            scope_id: sid,
            scope_label,
            area_id,
            parameter: param,
            value: decimal_canonical(r.try_get::<Decimal, _>("value").map_err(db_err)?),
            unit: r.try_get("unit").map_err(db_err)?,
            effective_from: wib_date_str(eff),
            approved_by: r.try_get("approved_by").map_err(db_err)?,
            current,
            scheduled: eff > now,
        });
    }
    Ok(CasThresholdListDto { items })
}

pub struct HistoryFilter<'a> {
    pub from: Option<&'a str>,
    pub to: Option<&'a str>,
    pub area_id: Option<&'a str>,
    pub kind: Option<&'a str>,
    pub status: Option<&'a str>,
    pub equipment_id: Option<&'a str>,
}

pub async fn history_readings(
    pool: &PgPool,
    scope: &[String],
    filter: HistoryFilter<'_>,
    now: DateTime<Utc>,
) -> Result<CasHistoryPageDto, AppError> {
    let (from, to) = date_range_params(filter.from, filter.to, now)?;
    let areas = match filter.area_id.filter(|v| !v.is_empty()) {
        Some(a) => {
            require_area_in_scope(scope, a, "Area")?;
            vec![a.to_string()]
        }
        None => scope.to_vec(),
    };
    let kind = filter.kind.filter(|v| !v.is_empty());
    if let Some(k) = kind
        && !matches!(k, "compressor" | "dryer" | "vessel")
    {
        return Err(AppError::bad_request("Jenis aset tidak dikenal."));
    }
    let status = filter.status.filter(|v| !v.is_empty());
    if let Some(st) = status
        && !matches!(st, "load" | "unload" | "standby" | "no-load" | "breakdown")
    {
        return Err(AppError::bad_request("Status tidak dikenal."));
    }
    let eq_id = filter.equipment_id.filter(|v| !v.is_empty());
    if let Some(id) = eq_id
        && !is_uuid(id)
    {
        return Err(AppError::not_found("Aset tidak ditemukan."));
    }

    let units: Vec<UnitRow> = fetch_units_during(pool, &areas, from, to)
        .await?
        .into_iter()
        .filter(|u| kind.is_none_or(|k| u.kind == k) && eq_id.is_none_or(|id| u.id == id))
        .collect();
    if eq_id.is_some() && units.is_empty() {
        return Err(AppError::not_found("Aset tidak ditemukan."));
    }
    if units.is_empty() {
        return Ok(CasHistoryPageDto {
            from: from.format("%Y-%m-%d").to_string(),
            to: to.format("%Y-%m-%d").to_string(),
            total: 0,
            truncated: false,
            items: Vec::new(),
        });
    }

    let unit_ids: Vec<String> = units.iter().map(|u| u.id.clone()).collect();
    let after_ts = wib_day_range(from).0 - Duration::days(1);
    let until_ts = wib_day_range(to).1 + Duration::days(1);

    let (raw_rows, resolver) = tokio::try_join!(
        async {
            sqlx::query(
                r#"
                SELECT r.id, r.equipment_id, r.kind, r.status, r.pressure_bar, r.element_outlet_c,
                       r.output_c, r.running_hours, r.pdp_c, r.inlet_c, r.outlet_c, r.condensate,
                       r.remarks, r.measured_at, s.id AS session_id, r.revision, s.business_date,
                       s.area_id, v.submitted_by_name,
                       COUNT(*) OVER()::bigint AS total_count
                FROM cas_readings r
                INNER JOIN cas_sessions s
                  ON s.id = r.session_id AND r.revision = s.current_revision AND s.status = 'submitted'
                INNER JOIN cas_session_revisions v
                  ON v.session_id = s.id AND v.revision = s.current_revision
                WHERE r.equipment_id = ANY($1)
                  AND s.business_date BETWEEN $2 AND $3
                  AND r.measured_at >= $4 AND r.measured_at < $5
                  AND ($6::text IS NULL OR r.status = $6)
                ORDER BY r.measured_at DESC, r.id DESC
                LIMIT $7
                "#,
            )
            .bind(&unit_ids)
            .bind(from)
            .bind(to)
            .bind(after_ts)
            .bind(until_ts)
            .bind(status)
            .bind(HISTORY_PAGE as i64)
            .fetch_all(pool)
            .await
            .map_err(db_err)
        },
        fetch_limits_resolver(pool, &units, now)
    )?;

    let total = raw_rows
        .first()
        .map(|r| r.try_get::<i64, _>("total_count"))
        .transpose()
        .map_err(db_err)?
        .unwrap_or(0)
        .max(0) as usize;
    let truncated = total > HISTORY_PAGE;
    let unit_map: HashMap<&str, &UnitRow> = units.iter().map(|u| (u.id.as_str(), u)).collect();
    let mut items = Vec::with_capacity(raw_rows.len());
    for row in &raw_rows {
        let r = VerifiedReading::from_row(row).map_err(db_err)?;
        let unit = unit_map.get(r.equipment_id.as_str()).copied();
        let over = unit
            .map(|u| over_of(u, &r, &resolver.resolve(u, r.business_date)))
            .unwrap_or_default();
        items.push(CasHistoryReadingDto {
            id: r.id,
            date: r.business_date.format("%Y-%m-%d").to_string(),
            measured_at: iso(r.measured_at),
            area_id: r.area_id,
            equipment_id: r.equipment_id,
            sec: unit.map(|u| u.display_sec.clone()).unwrap_or_default(),
            kind: r.kind,
            status: r.status,
            pressure_bar: r.pressure_bar,
            element_outlet_c: r.element_outlet_c,
            output_c: r.output_c,
            running_hours: r.running_hours,
            pdp_c: r.pdp_c,
            inlet_c: r.inlet_c,
            outlet_c: r.outlet_c,
            condensate: r.condensate,
            remarks: r.remarks,
            session_id: r.session_id,
            revision: r.revision,
            submitted_by_name: r.submitted_by_name,
            over,
        });
    }

    Ok(CasHistoryPageDto {
        from: from.format("%Y-%m-%d").to_string(),
        to: to.format("%Y-%m-%d").to_string(),
        total,
        truncated,
        items,
    })
}

pub async fn list_imports(pool: &PgPool) -> Result<CasImportListDto, AppError> {
    let rows = sqlx::query(
        r#"
        SELECT id, filename, sha256, status, summary, reason, created_by_name,
               created_at, committed_at, closed_at, version
        FROM cas_import_batches
        ORDER BY created_at DESC
        LIMIT 50
        "#,
    )
    .fetch_all(pool)
    .await
    .map_err(db_err)?;

    let mut batches = Vec::with_capacity(rows.len());
    for r in rows {
        let raw_summary: String = r.try_get("summary").map_err(db_err)?;
        let parsed: Value = serde_json::from_str(&raw_summary).unwrap_or(Value::Null);
        let summary = parsed.get("summary").cloned().unwrap_or(Value::Null);
        batches.push(CasImportBatchDto {
            id: r.try_get("id").map_err(db_err)?,
            filename: r.try_get("filename").map_err(db_err)?,
            sha256: r.try_get("sha256").map_err(db_err)?,
            status: r.try_get("status").map_err(db_err)?,
            summary,
            reason: r.try_get("reason").map_err(db_err)?,
            created_by_name: r.try_get("created_by_name").map_err(db_err)?,
            created_at: iso(r
                .try_get::<DateTime<Utc>, _>("created_at")
                .map_err(db_err)?),
            committed_at: iso_opt(
                r.try_get::<Option<DateTime<Utc>>, _>("committed_at")
                    .map_err(db_err)?,
            ),
            closed_at: iso_opt(
                r.try_get::<Option<DateTime<Utc>>, _>("closed_at")
                    .map_err(db_err)?,
            ),
            version: r.try_get("version").map_err(db_err)?,
        });
    }
    Ok(CasImportListDto { batches })
}

pub async fn portal_summary(
    pool: &PgPool,
    role: &str,
    scope: &[String],
    briefing: bool,
    now: DateTime<Utc>,
) -> Result<Value, AppError> {
    let today_str = wib_date_str(now);
    let today = wib_date(now);
    let at = as_of_date(today, now);
    let weeks = if briefing {
        Vec::new()
    } else {
        wib_week_starts(now, 12)
    };

    let (overview, comp_units, submitted_rows, recent_rows) = tokio::try_join!(
        areas_overview(pool, scope, Some(&today_str), now),
        async {
            let all = fetch_units_on(pool, scope, today).await?;
            Ok::<_, AppError>(
                all.into_iter()
                    .filter(|u| u.kind == "compressor")
                    .collect::<Vec<_>>(),
            )
        },
        async {
            if let Some(first_week) = weeks.first() {
                sqlx::query(
                    r#"
                    SELECT submitted_at
                    FROM cas_sessions
                    WHERE area_id = ANY($1)
                      AND status = 'submitted'
                      AND submitted_at >= $2
                    "#,
                )
                .bind(scope)
                .bind(first_week.start_at)
                .fetch_all(pool)
                .await
                .map_err(db_err)
            } else {
                Ok(Vec::new())
            }
        },
        async {
            sqlx::query(
                r#"
                SELECT id, area_id, business_date, owner_name, submitted_at, updated_at
                FROM cas_sessions
                WHERE area_id = ANY($1) AND status = 'submitted'
                ORDER BY submitted_at DESC
                LIMIT 5
                "#,
            )
            .bind(scope)
            .fetch_all(pool)
            .await
            .map_err(db_err)
        }
    )?;

    let comp_ids: Vec<String> = comp_units.iter().map(|u| u.id.clone()).collect();
    let (comp_events, comp_latest) = tokio::try_join!(
        fetch_active_events(pool, &comp_ids, at),
        fetch_latest_readings(pool, &comp_ids, today, false, 1)
    )?;

    let comp_states: Vec<&str> = comp_units
        .iter()
        .map(|u| {
            let status = comp_latest
                .get(&u.id)
                .and_then(|v| v.first())
                .filter(|r| r.business_date == today)
                .and_then(|r| r.status.as_deref());
            let has_bd = comp_events.iter().any(|e| e.equipment_id == u.id);
            cas_unit_state(status, has_bd)
        })
        .collect();
    let availability = cas_availability(&comp_states);
    let plant_unknown = comp_states.iter().filter(|s| **s == "unknown").count();
    let plant_breakdown = comp_states.iter().filter(|s| **s == "breakdown").count();

    let done = overview
        .areas
        .iter()
        .filter(|a| a.session.as_ref().is_some_and(|s| s.status == "submitted"))
        .count();
    let active: usize = overview.areas.iter().map(|a| a.active_breakdowns).sum();
    let low = overview
        .areas
        .iter()
        .filter(|a| a.pressure.as_ref().is_some_and(|p| p.low))
        .count();
    let remaining = overview.areas.len().saturating_sub(done);

    let group = json!({
        "key": "compressed-air",
        "label": "Compressed Air perlu perhatian",
        "unit": "item",
    });
    let mut attention = Vec::new();
    if low > 0 {
        attention.push(json!({
            "key": "low-pressure",
            "group": group,
            "label": "Tekanan PV di bawah minimum hari ini",
            "value": low,
            "severity": "danger",
            "href": "/compressed-air/inspection",
            "context": format!("{low} area dengan tekanan terukur di bawah minimum"),
            "actionLabel": "Lihat tekanan",
        }));
    }
    if active > 0 || plant_breakdown > 0 {
        attention.push(json!({
            "key": "active-breakdown",
            "group": group,
            "label": "Breakdown aktif",
            "value": if active > 0 { active } else { plant_breakdown },
            "severity": "danger",
            "context": format!("{plant_breakdown} kompresor berstatus Breakdown"),
            "href": "/compressed-air/breakdowns?status=active",
            "actionLabel": "Lihat breakdown",
        }));
    }
    if remaining > 0 {
        attention.push(json!({
            "key": "inspection-pending",
            "group": group,
            "label": "Area belum diinspeksi hari ini",
            "value": remaining,
            "severity": "warning",
            "context": format!("{done}/{} area selesai", overview.areas.len()),
            "href": "/compressed-air/inspection",
            "actionLabel": if can_cas(role, "inspect") { "Mulai inspeksi" } else { "Lihat inspeksi" },
        }));
    }
    if plant_unknown > 0 {
        attention.push(json!({
            "key": "compressor-unknown",
            "group": group,
            "label": "Kompresor berstatus Unknown",
            "value": plant_unknown,
            "severity": "warning",
            "context": "Status kompresor hari ini belum diketahui",
            "href": "/compressed-air",
            "actionLabel": "Lihat kompresor",
        }));
    }

    let submitted_ts: Vec<DateTime<Utc>> = submitted_rows
        .into_iter()
        .filter_map(|r| {
            r.try_get::<Option<DateTime<Utc>>, _>("submitted_at")
                .ok()
                .flatten()
        })
        .collect();
    let activity_weeks: Vec<Value> = weeks
        .iter()
        .map(|w| {
            let count = submitted_ts
                .iter()
                .filter(|t| **t >= w.start_at && **t < w.end_at)
                .count();
            json!({ "start": w.start, "count": count })
        })
        .collect();

    let mut recent = Vec::with_capacity(recent_rows.len());
    let mut updated_at = now;
    for (idx, r) in recent_rows.into_iter().enumerate() {
        let sub: Option<DateTime<Utc>> = r.try_get("submitted_at").map_err(db_err)?;
        let upd: DateTime<Utc> = r.try_get("updated_at").map_err(db_err)?;
        if idx == 0
            && let Some(s) = sub
        {
            updated_at = s;
        }
        let aid: String = r.try_get("area_id").map_err(db_err)?;
        let bdate: NaiveDate = r.try_get("business_date").map_err(db_err)?;
        let bdate_s = bdate.format("%Y-%m-%d").to_string();
        let owner: String = r.try_get("owner_name").map_err(db_err)?;
        recent.push(json!({
            "id": r.try_get::<String, _>("id").map_err(db_err)?,
            "title": area_label(&aid),
            "meta": format!("Inspeksi {bdate_s} · {owner}"),
            "at": iso(sub.unwrap_or(upd)),
            "href": format!("/compressed-air/inspection/{aid}?date={bdate_s}"),
        }));
    }

    let pct_caption = availability
        .percent
        .map(|p| format_percent_id(p, 2))
        .unwrap_or_else(|| "N/A".to_string());
    let mut health = json!({
        "label": "Kepatuhan inspeksi hari ini",
        "value": done,
        "total": overview.areas.len(),
        "format": "percent",
        "caption": format!("{done}/{} area sudah diinspeksi", overview.areas.len()),
        "segments": [
            { "label": "Selesai", "value": done, "tone": "accent" },
            { "label": "Belum inspeksi", "value": remaining, "tone": "neutral" },
        ],
        "metrics": [
            { "label": "Unknown", "value": plant_unknown, "tone": if plant_unknown > 0 { "warning" } else { "neutral" } },
            { "label": "Breakdown", "value": plant_breakdown, "tone": if plant_breakdown > 0 { "danger" } else { "neutral" } },
            { "label": "PV rendah", "value": low, "tone": if low > 0 { "danger" } else { "neutral" } },
        ],
    });
    if remaining > 0
        && let Some(obj) = health.as_object_mut()
    {
        obj.insert("warning".into(), json!("Inspeksi belum lengkap"));
    }

    let mut payload = json!({
        "appId": "compressed-air",
        "updatedAt": iso(updated_at),
        "headline": {
            "label": "Availability kompresor hari ini",
            "value": availability.available,
            "total": availability.total,
            "unit": "unit",
            "caption": format!("{pct_caption} · {done}/{} area sudah diinspeksi", overview.areas.len()),
            "href": "/compressed-air",
        },
        "health": health,
        "metrics": [
            {
                "key": "breakdowns",
                "label": "Breakdown aktif",
                "value": active,
                "href": "/compressed-air/breakdowns?status=active",
                "tone": if active > 0 { "warning" } else { "neutral" },
            },
            {
                "key": "low-pressure",
                "label": "PV di bawah minimum",
                "value": low,
                "href": "/compressed-air/inspection",
                "tone": if low > 0 { "warning" } else { "neutral" },
            },
        ],
        "attention": attention,
        "activity": {
            "unitSingular": "inspeksi",
            "weeks": activity_weeks,
        },
        "recent": recent,
    });
    if can_cas(role, "inspect")
        && let Some(obj) = payload.as_object_mut()
    {
        obj.insert(
            "action".into(),
            json!({
                "label": "Daily Inspection",
                "href": "/compressed-air/inspection",
                "icon": "air",
                "context": format!("{done}/{} area", overview.areas.len()),
            }),
        );
    }
    Ok(payload)
}

pub async fn portal_trend(
    pool: &PgPool,
    scope: &[String],
    now: DateTime<Utc>,
) -> Result<CasPortalTrendDto, AppError> {
    let today = wib_date(now);
    let dates_naive: Vec<NaiveDate> = (0..14).map(|i| today - Duration::days(13 - i)).collect();
    let tomorrow = today + Duration::days(1);

    let rows = sqlx::query(
        r#"
        SELECT business_date, COUNT(DISTINCT area_id)::bigint AS count
        FROM cas_sessions
        WHERE area_id = ANY($1)
          AND status = 'submitted'
          AND business_date >= $2
          AND business_date < $3
        GROUP BY business_date
        "#,
    )
    .bind(scope)
    .bind(dates_naive[0])
    .bind(tomorrow)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;

    let mut by_date: HashMap<NaiveDate, usize> = HashMap::new();
    for r in rows {
        let d: NaiveDate = r.try_get("business_date").map_err(db_err)?;
        let c: i64 = r.try_get("count").map_err(db_err)?;
        by_date.insert(d, c.max(0) as usize);
    }

    let dates: Vec<String> = dates_naive
        .iter()
        .map(|d| d.format("%Y-%m-%d").to_string())
        .collect();
    let values: Vec<Option<usize>> = dates_naive
        .iter()
        .map(|d| {
            if scope.is_empty() {
                None
            } else {
                Some(by_date.get(d).copied().unwrap_or(0))
            }
        })
        .collect();

    Ok(CasPortalTrendDto {
        dates,
        unit: "area".to_string(),
        capacity: scope.len(),
        series: vec![CasPortalTrendSeriesDto {
            key: "inspection".to_string(),
            label: "Kepatuhan inspeksi".to_string(),
            values,
        }],
    })
}

fn activity_title(action: &str) -> &str {
    match action {
        "inspection.submitted" => "Inspeksi dikirim",
        "inspection.corrected" => "Inspeksi dikoreksi",
        "breakdown.opened" => "Breakdown baru",
        "breakdown.solved" => "Breakdown solved",
        "breakdown.progress" => "Progres breakdown",
        _ => action,
    }
}

pub async fn activity(
    pool: &PgPool,
    scope: &[String],
    cursor_raw: Option<&str>,
) -> Result<CasActivityPageDto, AppError> {
    let cursor = decode_cursor(cursor_raw)?;
    const LIMIT: usize = 12;
    const ACTIONS: &[&str] = &[
        "inspection.submitted",
        "inspection.corrected",
        "breakdown.opened",
        "breakdown.solved",
        "breakdown.progress",
    ];
    let actions: Vec<String> = ACTIONS.iter().map(|s| (*s).to_string()).collect();

    let mut qb = QueryBuilder::<Postgres>::new(
        r#"SELECT id, action, actor_name, target_type, target_id, area_id, details, created_at
           FROM cas_audit
           WHERE area_id = ANY("#,
    );
    qb.push_bind(scope.to_vec());
    qb.push(") AND action = ANY(");
    qb.push_bind(actions);
    qb.push(")");
    if let Some((cat, ref cid)) = cursor {
        qb.push(" AND (created_at < ");
        qb.push_bind(cat);
        qb.push(" OR (created_at = ");
        qb.push_bind(cat);
        qb.push(" AND id < ");
        qb.push_bind(cid.clone());
        qb.push("))");
    }
    qb.push(" ORDER BY created_at DESC, id DESC LIMIT ");
    qb.push_bind((LIMIT + 1) as i64);

    let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
    let has_more = rows.len() > LIMIT;
    let slice = &rows[..rows.len().min(LIMIT)];

    let mut items = Vec::with_capacity(slice.len());
    let mut last_cursor = None;
    for (idx, r) in slice.iter().enumerate() {
        let id: String = r.try_get("id").map_err(db_err)?;
        let action: String = r.try_get("action").map_err(db_err)?;
        let actor_name: String = r.try_get("actor_name").map_err(db_err)?;
        let target_type: String = r.try_get("target_type").map_err(db_err)?;
        let target_id: String = r.try_get("target_id").map_err(db_err)?;
        let area_id: Option<String> = r.try_get("area_id").map_err(db_err)?;
        let details_raw: String = r.try_get("details").map_err(db_err)?;
        let created_at: DateTime<Utc> = r.try_get("created_at").map_err(db_err)?;
        if idx + 1 == LIMIT && has_more {
            last_cursor = Some(encode_cursor(created_at, &id));
        }

        let details: Value = serde_json::from_str(&details_raw).unwrap_or(Value::Null);
        let sec = details.get("sec").and_then(Value::as_str);
        let date = details.get("date").and_then(Value::as_str);
        let area = area_id
            .as_deref()
            .and_then(cas_area)
            .map(|a| a.label)
            .unwrap_or("");
        let subject = if let Some(s) = sec {
            format!("{s} · {area}")
        } else if let Some(d) = date {
            format!("{area} · {d}")
        } else {
            area.to_string()
        };
        let person = format_person_name(&actor_name);
        let body = [subject.as_str(), person.as_str()]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" · ");
        let href = if target_type == "breakdown" {
            format!("/compressed-air/breakdowns?id={target_id}")
        } else {
            let aid = area_id.as_deref().unwrap_or("");
            if let Some(d) = date {
                format!("/compressed-air/inspection/{aid}?date={d}")
            } else {
                format!("/compressed-air/inspection/{aid}")
            }
        };
        items.push(CasActivityItemDto {
            id,
            title: activity_title(&action).to_string(),
            body,
            href,
            created_at: iso(created_at),
        });
    }

    Ok(CasActivityPageDto {
        next_cursor: last_cursor,
        items,
    })
}

pub async fn discovery(
    pool: &PgPool,
    scope: &[String],
    q: &str,
    limit: Option<i64>,
) -> Result<CasDiscoveryDto, AppError> {
    let term: String = q.trim().chars().take(40).collect();
    if term.chars().count() < 2 {
        return Ok(CasDiscoveryDto {
            equipment: Vec::new(),
        });
    }
    let clamped = limit.unwrap_or(8).clamp(1, 15);
    let normalized: String = term
        .to_uppercase()
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    let pattern = format!("%{}%", like_escape(&normalized));

    let rows = sqlx::query(
        r#"
        SELECT id, display_sec, area_id, kind
        FROM cas_equipment
        WHERE area_id = ANY($1)
          AND retired_on IS NULL
          AND sec LIKE $2 ESCAPE '\'
        ORDER BY sort_order ASC
        LIMIT $3
        "#,
    )
    .bind(scope)
    .bind(&pattern)
    .bind(clamped)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;

    let equipment = rows
        .into_iter()
        .map(|r| {
            let aid: String = r.try_get("area_id")?;
            Ok(CasDiscoveryItemDto {
                id: r.try_get("id")?,
                sec: r.try_get("display_sec")?,
                area_label: area_label(&aid).to_string(),
                area_id: aid,
                kind: r.try_get("kind")?,
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_err)?;
    Ok(CasDiscoveryDto { equipment })
}

pub struct AuditFilter<'a> {
    pub cursor: Option<&'a str>,
    pub area_id: Option<&'a str>,
    pub group: Option<&'a str>,
    pub from: Option<&'a str>,
    pub to: Option<&'a str>,
}

pub async fn audit_history(
    pool: &PgPool,
    scope: &[String],
    filter: AuditFilter<'_>,
) -> Result<CasAuditPageDto, AppError> {
    let cursor = decode_cursor(filter.cursor)?;
    let area_id = filter.area_id.filter(|v| !v.is_empty());
    if let Some(a) = area_id {
        require_area_in_scope(scope, a, "Area")?;
    }
    let group_prefixes = match filter.group.filter(|v| !v.is_empty()) {
        Some(g) => Some(
            audit_group_prefixes(g)
                .ok_or_else(|| AppError::bad_request("Kelompok audit tidak dikenal."))?,
        ),
        None => None,
    };
    let from = match filter.from.filter(|v| !v.is_empty()) {
        Some(f) => Some(wib_day_range(parse_date_param(f, "Tanggal awal")?).0),
        None => None,
    };
    let to = match filter.to.filter(|v| !v.is_empty()) {
        Some(t) => Some(wib_day_range(parse_date_param(t, "Tanggal akhir")?).1),
        None => None,
    };

    let mut qb = QueryBuilder::<Postgres>::new(
        r#"SELECT id, action, actor_name, target_type, target_id, area_id, details, created_at
           FROM cas_audit
           WHERE (area_id IS NULL OR area_id = ANY("#,
    );
    qb.push_bind(scope.to_vec());
    qb.push("))");
    if let Some(a) = area_id {
        qb.push(" AND area_id = ");
        qb.push_bind(a);
    }
    if let Some(prefixes) = group_prefixes {
        qb.push(" AND (");
        for (i, p) in prefixes.iter().enumerate() {
            if i > 0 {
                qb.push(" OR ");
            }
            qb.push("action LIKE ");
            qb.push_bind(format!("{}%", like_escape(p)));
            qb.push(" ESCAPE '\\'");
        }
        qb.push(")");
    }
    if let Some(f) = from {
        qb.push(" AND created_at >= ");
        qb.push_bind(f);
    }
    if let Some(t) = to {
        qb.push(" AND created_at < ");
        qb.push_bind(t);
    }
    if let Some((cat, ref cid)) = cursor {
        qb.push(" AND (created_at < ");
        qb.push_bind(cat);
        qb.push(" OR (created_at = ");
        qb.push_bind(cat);
        qb.push(" AND id < ");
        qb.push_bind(cid.clone());
        qb.push("))");
    }
    qb.push(" ORDER BY created_at DESC, id DESC LIMIT ");
    qb.push_bind((PAGE + 1) as i64);

    let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
    let has_more = rows.len() > PAGE;
    let slice = &rows[..rows.len().min(PAGE)];

    let mut items = Vec::with_capacity(slice.len());
    let mut next_cursor = None;
    for (idx, r) in slice.iter().enumerate() {
        let id: String = r.try_get("id").map_err(db_err)?;
        let created_at: DateTime<Utc> = r.try_get("created_at").map_err(db_err)?;
        if idx + 1 == PAGE && has_more {
            next_cursor = Some(encode_cursor(created_at, &id));
        }
        let details_raw: String = r.try_get("details").map_err(db_err)?;
        let details: Value = serde_json::from_str(&details_raw).unwrap_or_else(|_| json!({}));
        items.push(CasAuditItemDto {
            id,
            action: r.try_get("action").map_err(db_err)?,
            actor_name: r.try_get("actor_name").map_err(db_err)?,
            target_type: r.try_get("target_type").map_err(db_err)?,
            target_id: r.try_get("target_id").map_err(db_err)?,
            area_id: r.try_get("area_id").map_err(db_err)?,
            details,
            created_at: iso(created_at),
        });
    }

    Ok(CasAuditPageDto { items, next_cursor })
}
