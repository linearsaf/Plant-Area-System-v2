// Read-only runtime sqlx repository for plant_compressed_air (zero compile-time DB requirement).
use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Duration, NaiveDate, Utc};
use rust_decimal::Decimal;
use sqlx::{PgPool, Row};

#[derive(Clone, Debug)]
pub struct EquipmentRow {
    pub id: String,
    pub area_id: String,
    pub display_sec: String,
    pub kind: String,
    pub effective_from: NaiveDate,
    pub retired_on: Option<NaiveDate>,
}

#[derive(Clone, Debug)]
pub struct TrendPointRow {
    pub equipment_id: String,
    pub business_date: NaiveDate,
    pub measured_at: DateTime<Utc>,
    pub value: Decimal,
}

#[derive(Clone, Debug)]
pub struct PriorRunningHoursRow {
    pub measured_at: DateTime<Utc>,
    pub running_hours: Decimal,
}

#[derive(Clone, Debug)]
pub struct MeterEventRow {
    pub equipment_id: String,
    pub occurred_at: DateTime<Utc>,
    pub meter_before: Option<Decimal>,
    pub meter_after: Decimal,
}

#[derive(Clone, Debug)]
pub struct ThresholdRow {
    pub scope_type: String,
    pub scope_id: String,
    pub value: Decimal,
    pub effective_from: DateTime<Utc>,
}

#[derive(Clone, Debug)]
pub struct VerifiedReadingRow {
    pub business_date: NaiveDate,
    pub measured_at: DateTime<Utc>,
    pub area_id: String,
    pub equipment_id: String,
    pub kind: String,
    pub status: Option<String>,
    pub pressure_bar: Option<Decimal>,
    pub element_outlet_c: Option<Decimal>,
    pub output_c: Option<Decimal>,
    pub running_hours: Option<Decimal>,
    pub pdp_c: Option<Decimal>,
    pub inlet_c: Option<Decimal>,
    pub outlet_c: Option<Decimal>,
    pub condensate: Option<String>,
    pub remarks: Option<String>,
    pub raw_mill: Option<String>,
    pub cooling_tower: Option<String>,
    pub flow: Option<Decimal>,
    pub session_id: String,
    pub revision: i32,
    pub submitted_by_name: String,
}

#[derive(Clone, Debug)]
pub struct BreakdownExportRow {
    pub area_id: String,
    pub sec: String,
    pub kind: String,
    pub started_at: DateTime<Utc>,
    pub ended_at: Option<DateTime<Utc>>,
    pub reason: String,
    pub pic: String,
    pub action: Option<String>,
    pub remarks: Option<String>,
    pub resolution_action: Option<String>,
    pub resolved_by: Option<String>,
    pub opened_by_name: String,
    pub closed_by_name: Option<String>,
}

#[derive(Clone, Debug)]
pub struct WatchlistExportRow {
    pub area_id: String,
    pub sec: String,
    pub parameter: String,
    pub finding: String,
    pub started_at: DateTime<Utc>,
    pub pic: String,
    pub recommended_action: Option<String>,
    pub condition: Option<String>,
    pub status: String,
    pub closed_at: Option<DateTime<Utc>>,
    pub close_reason: Option<String>,
    pub closed_by_name: Option<String>,
    pub created_by_name: String,
}

fn map_equipment_row(row: &sqlx::postgres::PgRow) -> Result<EquipmentRow, sqlx::Error> {
    Ok(EquipmentRow {
        id: row.try_get("id")?,
        area_id: row.try_get("area_id")?,
        display_sec: row.try_get("display_sec")?,
        kind: row.try_get("kind")?,
        effective_from: row.try_get("effective_from")?,
        retired_on: row.try_get("retired_on")?,
    })
}

pub async fn fetch_equipment_by_id(
    pool: &PgPool,
    id: &str,
) -> Result<Option<EquipmentRow>, sqlx::Error> {
    let row = sqlx::query(
        r#"
        SELECT id, area_id, display_sec, kind, effective_from, retired_on
        FROM cas_equipment
        WHERE id = $1
        LIMIT 1
        "#,
    )
    .bind(id)
    .fetch_optional(pool)
    .await?;
    row.as_ref().map(map_equipment_row).transpose()
}

pub async fn fetch_units_during(
    pool: &PgPool,
    area_ids: &[String],
    from: NaiveDate,
    to: NaiveDate,
) -> Result<Vec<EquipmentRow>, sqlx::Error> {
    if area_ids.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        r#"
        SELECT id, area_id, display_sec, kind, effective_from, retired_on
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
    .await?;

    rows.iter().map(map_equipment_row).collect()
}

pub async fn fetch_verified_trend_points(
    pool: &PgPool,
    metric_col: &str,
    unit_ids: &[String],
    from: NaiveDate,
    to: NaiveDate,
    after_ts: DateTime<Utc>,
    until_ts: DateTime<Utc>,
) -> Result<Vec<TrendPointRow>, sqlx::Error> {
    if unit_ids.is_empty() {
        return Ok(Vec::new());
    }
    // Allowlist static column mapping; SQL stays constant per branch.
    let sql_query = match metric_col {
        "running_hours" => {
            r#"
            SELECT r.equipment_id, s.business_date, r.measured_at, r.running_hours AS value
            FROM cas_readings r
            INNER JOIN cas_sessions s
              ON s.id = r.session_id AND r.revision = s.current_revision AND s.status = 'submitted'
            INNER JOIN cas_session_revisions v
              ON v.session_id = s.id AND v.revision = s.current_revision
            WHERE r.equipment_id = ANY($1)
              AND s.business_date BETWEEN $2 AND $3
              AND r.measured_at >= $4 AND r.measured_at < $5
              AND r.running_hours IS NOT NULL
            ORDER BY r.measured_at ASC, r.id ASC
            "#
        }
        "output_c" => {
            r#"
            SELECT r.equipment_id, s.business_date, r.measured_at, r.output_c AS value
            FROM cas_readings r
            INNER JOIN cas_sessions s
              ON s.id = r.session_id AND r.revision = s.current_revision AND s.status = 'submitted'
            INNER JOIN cas_session_revisions v
              ON v.session_id = s.id AND v.revision = s.current_revision
            WHERE r.equipment_id = ANY($1)
              AND s.business_date BETWEEN $2 AND $3
              AND r.measured_at >= $4 AND r.measured_at < $5
              AND r.output_c IS NOT NULL
            ORDER BY r.measured_at ASC, r.id ASC
            "#
        }
        "outlet_c" => {
            r#"
            SELECT r.equipment_id, s.business_date, r.measured_at, r.outlet_c AS value
            FROM cas_readings r
            INNER JOIN cas_sessions s
              ON s.id = r.session_id AND r.revision = s.current_revision AND s.status = 'submitted'
            INNER JOIN cas_session_revisions v
              ON v.session_id = s.id AND v.revision = s.current_revision
            WHERE r.equipment_id = ANY($1)
              AND s.business_date BETWEEN $2 AND $3
              AND r.measured_at >= $4 AND r.measured_at < $5
              AND r.outlet_c IS NOT NULL
            ORDER BY r.measured_at ASC, r.id ASC
            "#
        }
        "pdp_c" => {
            r#"
            SELECT r.equipment_id, s.business_date, r.measured_at, r.pdp_c AS value
            FROM cas_readings r
            INNER JOIN cas_sessions s
              ON s.id = r.session_id AND r.revision = s.current_revision AND s.status = 'submitted'
            INNER JOIN cas_session_revisions v
              ON v.session_id = s.id AND v.revision = s.current_revision
            WHERE r.equipment_id = ANY($1)
              AND s.business_date BETWEEN $2 AND $3
              AND r.measured_at >= $4 AND r.measured_at < $5
              AND r.pdp_c IS NOT NULL
            ORDER BY r.measured_at ASC, r.id ASC
            "#
        }
        _ => {
            r#"
            SELECT r.equipment_id, s.business_date, r.measured_at, r.pressure_bar AS value
            FROM cas_readings r
            INNER JOIN cas_sessions s
              ON s.id = r.session_id AND r.revision = s.current_revision AND s.status = 'submitted'
            INNER JOIN cas_session_revisions v
              ON v.session_id = s.id AND v.revision = s.current_revision
            WHERE r.equipment_id = ANY($1)
              AND s.business_date BETWEEN $2 AND $3
              AND r.measured_at >= $4 AND r.measured_at < $5
              AND r.pressure_bar IS NOT NULL
            ORDER BY r.measured_at ASC, r.id ASC
            "#
        }
    };

    let rows = sqlx::query(sql_query)
        .bind(unit_ids)
        .bind(from)
        .bind(to)
        .bind(after_ts)
        .bind(until_ts)
        .fetch_all(pool)
        .await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(TrendPointRow {
            equipment_id: row.try_get("equipment_id")?,
            business_date: row.try_get("business_date")?,
            measured_at: row.try_get("measured_at")?,
            value: row.try_get("value")?,
        });
    }
    Ok(out)
}

pub async fn fetch_prior_running_hours(
    pool: &PgPool,
    unit_ids: &[String],
    before_date: NaiveDate,
    min_measured_lookback: DateTime<Utc>,
    max_measured_before: DateTime<Utc>,
) -> Result<HashMap<String, Vec<PriorRunningHoursRow>>, sqlx::Error> {
    let mut map: HashMap<String, Vec<PriorRunningHoursRow>> = HashMap::new();
    if unit_ids.is_empty() {
        return Ok(map);
    }

    let recent_rows = sqlx::query(
        r#"
        SELECT DISTINCT ON (r.equipment_id)
          r.equipment_id, r.measured_at, r.running_hours
        FROM cas_readings r
        INNER JOIN cas_sessions s
          ON s.id = r.session_id AND r.revision = s.current_revision AND s.status = 'submitted'
        WHERE r.equipment_id = ANY($1)
          AND s.business_date < $2
          AND r.running_hours IS NOT NULL
          AND r.measured_at >= $3
          AND r.measured_at < $4
        ORDER BY r.equipment_id ASC, s.business_date DESC, r.measured_at DESC, r.id DESC
        "#,
    )
    .bind(unit_ids)
    .bind(before_date)
    .bind(min_measured_lookback)
    .bind(max_measured_before)
    .fetch_all(pool)
    .await?;

    let mut found = HashSet::new();
    for row in recent_rows {
        let eq_id: String = row.try_get("equipment_id")?;
        found.insert(eq_id.clone());
        map.entry(eq_id).or_default().push(PriorRunningHoursRow {
            measured_at: row.try_get("measured_at")?,
            running_hours: row.try_get("running_hours")?,
        });
    }

    let missing: Vec<String> = unit_ids
        .iter()
        .filter(|id| !found.contains(*id))
        .cloned()
        .collect();
    if !missing.is_empty() {
        let fallback_rows = sqlx::query(
            r#"
            SELECT DISTINCT ON (r.equipment_id)
              r.equipment_id, r.measured_at, r.running_hours
            FROM cas_readings r
            INNER JOIN cas_sessions s
              ON s.id = r.session_id AND r.revision = s.current_revision AND s.status = 'submitted'
            WHERE r.equipment_id = ANY($1)
              AND s.business_date < $2
              AND r.running_hours IS NOT NULL
              AND r.measured_at < $3
            ORDER BY r.equipment_id ASC, s.business_date DESC, r.measured_at DESC, r.id DESC
            "#,
        )
        .bind(&missing)
        .bind(before_date)
        .bind(max_measured_before + Duration::days(1))
        .fetch_all(pool)
        .await?;

        for row in fallback_rows {
            let eq_id: String = row.try_get("equipment_id")?;
            map.entry(eq_id).or_default().push(PriorRunningHoursRow {
                measured_at: row.try_get("measured_at")?,
                running_hours: row.try_get("running_hours")?,
            });
        }
    }

    Ok(map)
}

pub async fn fetch_meter_events(
    pool: &PgPool,
    unit_ids: &[String],
    until_end: DateTime<Utc>,
) -> Result<Vec<MeterEventRow>, sqlx::Error> {
    if unit_ids.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        r#"
        SELECT equipment_id, occurred_at, meter_before, meter_after
        FROM cas_meter_events
        WHERE equipment_id = ANY($1) AND occurred_at <= $2
        "#,
    )
    .bind(unit_ids)
    .bind(until_end)
    .fetch_all(pool)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(MeterEventRow {
            equipment_id: row.try_get("equipment_id")?,
            occurred_at: row.try_get("occurred_at")?,
            meter_before: row.try_get("meter_before")?,
            meter_after: row.try_get("meter_after")?,
        });
    }
    Ok(out)
}

pub async fn fetch_thresholds(
    pool: &PgPool,
    parameter: &str,
    area_ids: &[String],
    unit_ids: &[String],
) -> Result<Vec<ThresholdRow>, sqlx::Error> {
    if unit_ids.is_empty() && area_ids.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        r#"
        SELECT scope_type, scope_id, value, effective_from
        FROM cas_thresholds
        WHERE parameter = $1
          AND (
            (scope_type = 'area' AND scope_id = ANY($2))
            OR (scope_type = 'equipment' AND scope_id = ANY($3))
          )
        ORDER BY effective_from DESC
        "#,
    )
    .bind(parameter)
    .bind(area_ids)
    .bind(unit_ids)
    .fetch_all(pool)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(ThresholdRow {
            scope_type: row.try_get("scope_type")?,
            scope_id: row.try_get("scope_id")?,
            value: row.try_get("value")?,
            effective_from: row.try_get("effective_from")?,
        });
    }
    Ok(out)
}

pub struct VerifiedExportQuery<'a> {
    pub unit_ids: &'a [String],
    pub from: NaiveDate,
    pub to: NaiveDate,
    pub after_ts: DateTime<Utc>,
    pub until_ts: DateTime<Utc>,
    pub status_filter: Option<&'a str>,
    pub limit_plus_one: i64,
}

pub async fn fetch_verified_readings_for_export(
    pool: &PgPool,
    q: VerifiedExportQuery<'_>,
) -> Result<Vec<VerifiedReadingRow>, sqlx::Error> {
    if q.unit_ids.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        r#"
        SELECT
          s.business_date,
          r.measured_at,
          s.area_id,
          r.equipment_id,
          r.kind,
          r.status,
          r.pressure_bar,
          r.element_outlet_c,
          r.output_c,
          r.running_hours,
          r.pdp_c,
          r.inlet_c,
          r.outlet_c,
          r.condensate,
          r.remarks,
          v.raw_mill,
          v.cooling_tower,
          v.flow,
          s.id AS session_id,
          r.revision,
          v.submitted_by_name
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
    .bind(q.unit_ids)
    .bind(q.from)
    .bind(q.to)
    .bind(q.after_ts)
    .bind(q.until_ts)
    .bind(q.status_filter)
    .bind(q.limit_plus_one)
    .fetch_all(pool)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(VerifiedReadingRow {
            business_date: row.try_get("business_date")?,
            measured_at: row.try_get("measured_at")?,
            area_id: row.try_get("area_id")?,
            equipment_id: row.try_get("equipment_id")?,
            kind: row.try_get("kind")?,
            status: row.try_get("status")?,
            pressure_bar: row.try_get("pressure_bar")?,
            element_outlet_c: row.try_get("element_outlet_c")?,
            output_c: row.try_get("output_c")?,
            running_hours: row.try_get("running_hours")?,
            pdp_c: row.try_get("pdp_c")?,
            inlet_c: row.try_get("inlet_c")?,
            outlet_c: row.try_get("outlet_c")?,
            condensate: row.try_get("condensate")?,
            remarks: row.try_get("remarks")?,
            raw_mill: row.try_get("raw_mill")?,
            cooling_tower: row.try_get("cooling_tower")?,
            flow: row.try_get("flow")?,
            session_id: row.try_get("session_id")?,
            revision: row.try_get("revision")?,
            submitted_by_name: row.try_get("submitted_by_name")?,
        });
    }
    Ok(out)
}

pub async fn fetch_breakdowns_for_export(
    pool: &PgPool,
    unit_ids: &[String],
    from_start: DateTime<Utc>,
    to_end: DateTime<Utc>,
    limit_plus_one: i64,
) -> Result<Vec<BreakdownExportRow>, sqlx::Error> {
    if unit_ids.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        r#"
        SELECT
          b.area_id,
          e.display_sec AS sec,
          e.kind,
          b.started_at,
          b.ended_at,
          b.reason,
          b.pic,
          b.action,
          b.remarks,
          b.resolution_action,
          b.resolved_by,
          b.opened_by_name,
          b.closed_by_name
        FROM cas_breakdowns b
        INNER JOIN cas_equipment e ON e.id = b.equipment_id
        WHERE b.equipment_id = ANY($1)
          AND b.started_at < $2
          AND (b.ended_at IS NULL OR b.ended_at >= $3)
        ORDER BY b.started_at DESC
        LIMIT $4
        "#,
    )
    .bind(unit_ids)
    .bind(to_end)
    .bind(from_start)
    .bind(limit_plus_one)
    .fetch_all(pool)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(BreakdownExportRow {
            area_id: row.try_get("area_id")?,
            sec: row.try_get("sec")?,
            kind: row.try_get("kind")?,
            started_at: row.try_get("started_at")?,
            ended_at: row.try_get("ended_at")?,
            reason: row.try_get("reason")?,
            pic: row.try_get("pic")?,
            action: row.try_get("action")?,
            remarks: row.try_get("remarks")?,
            resolution_action: row.try_get("resolution_action")?,
            resolved_by: row.try_get("resolved_by")?,
            opened_by_name: row.try_get("opened_by_name")?,
            closed_by_name: row.try_get("closed_by_name")?,
        });
    }
    Ok(out)
}

pub async fn fetch_watchlist_for_export(
    pool: &PgPool,
    unit_ids: &[String],
    from_start: DateTime<Utc>,
    to_end: DateTime<Utc>,
    limit_plus_one: i64,
) -> Result<Vec<WatchlistExportRow>, sqlx::Error> {
    if unit_ids.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        r#"
        SELECT
          w.area_id,
          e.display_sec AS sec,
          w.parameter,
          w.finding,
          w.started_at,
          w.pic,
          w.recommended_action,
          w.current_condition,
          w.status,
          w.closed_at,
          w.close_reason,
          w.closed_by_name,
          w.created_by_name
        FROM cas_watchlist w
        INNER JOIN cas_equipment e ON e.id = w.equipment_id
        WHERE w.equipment_id = ANY($1)
          AND w.started_at < $2
          AND (w.closed_at IS NULL OR w.closed_at >= $3)
        ORDER BY w.started_at DESC
        LIMIT $4
        "#,
    )
    .bind(unit_ids)
    .bind(to_end)
    .bind(from_start)
    .bind(limit_plus_one)
    .fetch_all(pool)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(WatchlistExportRow {
            area_id: row.try_get("area_id")?,
            sec: row.try_get("sec")?,
            parameter: row.try_get("parameter")?,
            finding: row.try_get("finding")?,
            started_at: row.try_get("started_at")?,
            pic: row.try_get("pic")?,
            recommended_action: row.try_get("recommended_action")?,
            condition: row.try_get("current_condition")?,
            status: row.try_get("status")?,
            closed_at: row.try_get("closed_at")?,
            close_reason: row.try_get("close_reason")?,
            closed_by_name: row.try_get("closed_by_name")?,
            created_by_name: row.try_get("created_by_name")?,
        });
    }
    Ok(out)
}

pub async fn insert_export_audit(
    pool: &PgPool,
    actor_id: &str,
    actor_name: &str,
    area_id: Option<&str>,
    details_json: &str,
    created_at: DateTime<Utc>,
) -> Result<(), sqlx::Error> {
    let audit_id = uuid::Uuid::new_v4().to_string();
    let target_id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        r#"
        INSERT INTO cas_audit (id, actor_id, actor_name, action, target_type, target_id, area_id, details, created_at)
        VALUES ($1, $2, $3, 'export.created', 'export', $4, $5, $6, $7)
        "#,
    )
    .bind(audit_id)
    .bind(actor_id)
    .bind(actor_name)
    .bind(target_id)
    .bind(area_id)
    .bind(details_json)
    .bind(created_at)
    .execute(pool)
    .await?;
    Ok(())
}
