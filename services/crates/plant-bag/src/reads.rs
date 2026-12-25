use std::collections::HashMap;

use chrono::{DateTime, Datelike, Duration, FixedOffset, NaiveDate, TimeZone, Utc};
use plant_common::errors::AppError;
use sqlx::{PgPool, Postgres, QueryBuilder, Row};

use crate::cursor::{decode_cursor, encode_cursor};
use crate::models::{
    BAG_AGE_SCALE_DAYS, BagActivityItem, BagActivityPageDto, BagAuditItemDto, BagAuditPageDto,
    BagBatchItemDto, BagBatchPageDto, BagDiscoveryDto, BagPortalTrendDto,
    BagPositionHistoryItemDto, BagPositionHistoryPageDto, BatchCancellationDto, BatchPositionDto,
    PortalTrendBagAgeDto, PortalTrendSeriesDto, build_equipment_config, catalog_for_codes,
    valid_position,
};

const WIB_OFFSET_SECS: i32 = 7 * 3600;

fn db_err(err: sqlx::Error) -> AppError {
    tracing::error!(error = %err, "bag filter query failed");
    AppError::internal("Gagal membaca data Bag Filter.")
}

fn wib() -> FixedOffset {
    FixedOffset::east_opt(WIB_OFFSET_SECS).unwrap()
}

fn format_iso(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn like_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 2);
    out.push('%');
    for ch in raw.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(ch);
    }
    out.push('%');
    out
}

fn build_cancellation(
    cancelled_at: Option<DateTime<Utc>>,
    actor_id: Option<String>,
    actor_name: Option<String>,
    reason: Option<String>,
) -> Option<BatchCancellationDto> {
    cancelled_at.map(|at| BatchCancellationDto {
        reason: reason.unwrap_or_default(),
        actor_id: actor_id.unwrap_or_default(),
        actor_name: actor_name.unwrap_or_default(),
        cancelled_at: format_iso(at),
    })
}

/// `GET /bag-filter/api/equipment/:code/batches`
pub async fn batch_history(
    pool: &PgPool,
    code: &str,
    query: &str,
    after: Option<&str>,
) -> Result<BagBatchPageDto, AppError> {
    let Some(eq) = build_equipment_config(code) else {
        return Err(AppError::not_found("Equipment tidak ditemukan."));
    };
    if query.chars().count() > 200 {
        return Err(AppError::bad_request("Pencarian maksimal 200 karakter."));
    }
    let cursor = decode_cursor(after)?;
    let trimmed = query.trim();

    let mut qb: QueryBuilder<Postgres> = QueryBuilder::new(
        "SELECT b.id, b.equipment_code, b.installed_at, b.created_at, \
                b.reason, b.wo, b.brand, b.actor_name, b.position_count, \
                c.cancelled_at, c.actor_id AS cancelled_by_id, \
                c.actor_name AS cancelled_by_name, c.reason AS cancellation_reason \
         FROM replacement_batches b \
         LEFT JOIN batch_cancellations c ON c.batch_id = b.id \
         WHERE b.equipment_code = ",
    );
    qb.push_bind(code.to_string());

    if !trimmed.is_empty() {
        let like_pat = like_text(trimmed);
        let like_lower = like_pat.to_lowercase();
        qb.push(" AND (b.id = ");
        qb.push_bind(trimmed.to_string());
        qb.push(" OR b.wo LIKE ");
        qb.push_bind(like_pat.clone());
        qb.push(" OR b.reason LIKE ");
        qb.push_bind(like_pat.clone());
        qb.push(
            " OR to_char(b.installed_at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI') LIKE ",
        );
        qb.push_bind(like_pat);
        qb.push(
            " OR EXISTS (SELECT 1 FROM installations p WHERE p.batch_id = b.id AND lower(CASE ",
        );
        for s in &eq.sides {
            qb.push("WHEN p.side = ");
            qb.push_bind(s.name.clone());
            qb.push(" THEN (");
            qb.push_bind(s.labels.clone());
            qb.push("::text[])[p.compartment] ");
        }
        let col_labels: Vec<String> = eq.columns.chars().map(|c| c.to_string()).collect();
        qb.push("ELSE '' END || ' ' || (");
        qb.push_bind(col_labels);
        qb.push("::text[])[p.col] || p.row_no::text) COLLATE \"C\" LIKE ");
        qb.push_bind(like_lower);
        qb.push("))");
    }

    if let Some((at, id)) = cursor {
        qb.push(" AND (b.created_at < ");
        qb.push_bind(at);
        qb.push(" OR (b.created_at = ");
        qb.push_bind(at);
        qb.push(" AND b.id < ");
        qb.push_bind(id);
        qb.push("))");
    }

    qb.push(" ORDER BY b.created_at DESC, b.id DESC LIMIT 51");

    let rows = qb
        .build()
        .fetch_all(pool)
        .await
        .map_err(|_| AppError::unavailable("Gagal membaca riwayat penggantian.", "DB_ERROR"))?;

    let has_more = rows.len() > 50;
    let page_rows = &rows[..rows.len().min(50)];
    let batch_ids: Vec<String> = page_rows
        .iter()
        .map(|r| r.try_get::<String, _>("id"))
        .collect::<Result<_, _>>()
        .map_err(db_err)?;

    let mut pos_map: HashMap<String, Vec<BatchPositionDto>> = HashMap::new();
    if !batch_ids.is_empty() {
        let pos_rows = sqlx::query(
            "SELECT batch_id, side, compartment, col, row_no \
             FROM installations WHERE batch_id = ANY($1)",
        )
        .bind(&batch_ids)
        .fetch_all(pool)
        .await
        .map_err(|_| AppError::unavailable("Gagal membaca posisi penggantian.", "DB_ERROR"))?;
        for r in pos_rows {
            let bid: String = r.try_get("batch_id").map_err(db_err)?;
            let pos = BatchPositionDto {
                batch_id: bid.clone(),
                side: r.try_get("side").map_err(db_err)?,
                compartment: r.try_get("compartment").map_err(db_err)?,
                column: r.try_get("col").map_err(db_err)?,
                row: r.try_get("row_no").map_err(db_err)?,
            };
            pos_map.entry(bid).or_default().push(pos);
        }
    }

    let mut items = Vec::with_capacity(page_rows.len());
    for r in page_rows {
        let id: String = r.try_get("id").map_err(db_err)?;
        let installed_at: DateTime<Utc> = r.try_get("installed_at").map_err(db_err)?;
        let created_at: DateTime<Utc> = r.try_get("created_at").map_err(db_err)?;
        let cancelled_at: Option<DateTime<Utc>> = r.try_get("cancelled_at").map_err(db_err)?;
        let cancellation = build_cancellation(
            cancelled_at,
            r.try_get("cancelled_by_id").map_err(db_err)?,
            r.try_get("cancelled_by_name").map_err(db_err)?,
            r.try_get("cancellation_reason").map_err(db_err)?,
        );
        let status = if cancellation.is_some() {
            "cancelled".to_string()
        } else {
            "active".to_string()
        };
        let positions = pos_map.remove(&id).unwrap_or_default();
        items.push(BagBatchItemDto {
            id,
            equipment_code: r.try_get("equipment_code").map_err(db_err)?,
            installed_at: format_iso(installed_at),
            created_at: format_iso(created_at),
            reason: r.try_get("reason").map_err(db_err)?,
            wo: r.try_get("wo").map_err(db_err)?,
            brand: r.try_get("brand").map_err(db_err)?,
            actor_name: r.try_get("actor_name").map_err(db_err)?,
            position_count: r.try_get("position_count").map_err(db_err)?,
            status,
            cancellation,
            positions,
        });
    }

    let next_cursor = if has_more {
        items
            .last()
            .map(|last| encode_cursor(&last.created_at, &last.id))
    } else {
        None
    };

    Ok(BagBatchPageDto { items, next_cursor })
}

/// `GET /bag-filter/api/equipment/:code/positions`
pub async fn position_history(
    pool: &PgPool,
    code: &str,
    side: &str,
    compartment: i32,
    column: i32,
    row_no: i32,
    after: Option<&str>,
) -> Result<BagPositionHistoryPageDto, AppError> {
    let Some(eq) = build_equipment_config(code) else {
        return Err(AppError::not_found("Equipment tidak ditemukan."));
    };
    if !valid_position(&eq, side, compartment, column, row_no) {
        return Err(AppError::bad_request("Koordinat tidak valid."));
    }
    let cursor = decode_cursor(after)?;
    let cursor_parsed: Option<(DateTime<Utc>, i64)> = match cursor {
        None => None,
        Some((at, id_str)) => {
            if !id_str.bytes().all(|b| b.is_ascii_digit()) {
                return Err(AppError::bad_request("Cursor koordinat tidak valid."));
            }
            let id_num: i64 = id_str
                .parse()
                .map_err(|_| AppError::bad_request("Cursor koordinat tidak valid."))?;
            Some((at, id_num))
        }
    };

    let mut qb: QueryBuilder<Postgres> = QueryBuilder::new(
        "WITH coordinate AS ( \
           SELECT i.* FROM installations i \
           WHERE equipment_code = ",
    );
    qb.push_bind(code.to_string());
    qb.push(" AND side = ");
    qb.push_bind(side.to_string());
    qb.push(" AND compartment = ");
    qb.push_bind(compartment);
    qb.push(" AND col = ");
    qb.push_bind(column);
    qb.push(" AND row_no = ");
    qb.push_bind(row_no);
    qb.push(
        "), valid AS ( \
           SELECT i.id, LEAD(i.installed_at) OVER (ORDER BY i.installed_at, i.id) AS ended_at \
           FROM coordinate i \
           WHERE NOT EXISTS (SELECT 1 FROM batch_cancellations c WHERE c.batch_id = i.batch_id) \
         ) \
         SELECT r.id::text AS id, r.batch_id, r.installed_at, v.ended_at, \
                b.reason, b.wo, b.brand, b.actor_name, b.created_at, \
                c.cancelled_at, c.actor_id AS cancelled_by_id, \
                c.actor_name AS cancelled_by_name, c.reason AS cancellation_reason \
         FROM coordinate r \
         JOIN replacement_batches b ON b.id = r.batch_id \
         LEFT JOIN valid v ON v.id = r.id \
         LEFT JOIN batch_cancellations c ON c.batch_id = b.id",
    );
    if let Some((at, id_num)) = cursor_parsed {
        qb.push(" WHERE (r.installed_at < ");
        qb.push_bind(at);
        qb.push(" OR (r.installed_at = ");
        qb.push_bind(at);
        qb.push(" AND r.id < ");
        qb.push_bind(id_num);
        qb.push("))");
    }
    qb.push(" ORDER BY r.installed_at DESC, r.id DESC LIMIT 51");

    let rows = qb
        .build()
        .fetch_all(pool)
        .await
        .map_err(|_| AppError::unavailable("Gagal membaca riwayat posisi.", "DB_ERROR"))?;

    let has_more = rows.len() > 50;
    let page_rows = &rows[..rows.len().min(50)];
    let mut items = Vec::with_capacity(page_rows.len());
    for r in page_rows {
        let installed_at: DateTime<Utc> = r.try_get("installed_at").map_err(db_err)?;
        let ended_at: Option<DateTime<Utc>> = r.try_get("ended_at").map_err(db_err)?;
        let created_at: DateTime<Utc> = r.try_get("created_at").map_err(db_err)?;
        let cancelled_at: Option<DateTime<Utc>> = r.try_get("cancelled_at").map_err(db_err)?;
        let cancellation = build_cancellation(
            cancelled_at,
            r.try_get("cancelled_by_id").map_err(db_err)?,
            r.try_get("cancelled_by_name").map_err(db_err)?,
            r.try_get("cancellation_reason").map_err(db_err)?,
        );
        let status = if cancellation.is_some() {
            "cancelled".to_string()
        } else {
            "active".to_string()
        };
        items.push(BagPositionHistoryItemDto {
            id: r.try_get("id").map_err(db_err)?,
            batch_id: r.try_get("batch_id").map_err(db_err)?,
            installed_at: format_iso(installed_at),
            ended_at: ended_at.map(format_iso),
            reason: r.try_get("reason").map_err(db_err)?,
            wo: r.try_get("wo").map_err(db_err)?,
            brand: r.try_get("brand").map_err(db_err)?,
            actor_name: r.try_get("actor_name").map_err(db_err)?,
            created_at: format_iso(created_at),
            status,
            cancellation,
        });
    }

    let next_cursor = if has_more {
        items
            .last()
            .map(|last| encode_cursor(&last.installed_at, &last.id))
    } else {
        None
    };

    Ok(BagPositionHistoryPageDto { items, next_cursor })
}

/// Shared activity query used by `/activity` and `/discovery`.
pub async fn activity(
    pool: &PgPool,
    codes: &[String],
    query: &str,
    limit: i64,
    cursor: Option<(DateTime<Utc>, String)>,
) -> Result<Vec<BagActivityItem>, AppError> {
    if query.chars().count() > 200 {
        return Err(AppError::bad_request("Pencarian maksimal 200 karakter."));
    }
    let catalog = catalog_for_codes(codes);
    if catalog.is_empty() {
        return Ok(Vec::new());
    }
    let valid_codes: Vec<String> = catalog.into_iter().map(|e| e.code).collect();
    let trimmed = query.trim();

    let mut qb: QueryBuilder<Postgres> = QueryBuilder::new(
        "SELECT id, equipment_code, wo, reason, brand, position_count, \
                actor_name, installed_at, created_at \
         FROM replacement_batches b \
         WHERE equipment_code = ANY(",
    );
    qb.push_bind(valid_codes);
    qb.push(") AND NOT EXISTS (SELECT 1 FROM batch_cancellations c WHERE c.batch_id = b.id)");

    if !trimmed.is_empty() {
        let like_pat = like_text(trimmed);
        let like_lower = like_pat.to_lowercase();
        qb.push(" AND (wo LIKE ");
        qb.push_bind(like_pat.clone());
        qb.push(" OR reason LIKE ");
        qb.push_bind(like_pat.clone());
        qb.push(" OR brand LIKE ");
        qb.push_bind(like_pat);
        qb.push(" OR lower(equipment_code) LIKE ");
        qb.push_bind(like_lower);
        qb.push(" OR id = ");
        qb.push_bind(trimmed.to_string());
        qb.push(")");
    }

    if let Some((at, id)) = cursor {
        qb.push(" AND (b.created_at, b.id) < (");
        qb.push_bind(at);
        qb.push(", ");
        qb.push_bind(id);
        qb.push(")");
    }

    qb.push(" ORDER BY created_at DESC, id DESC LIMIT ");
    qb.push_bind(limit.clamp(1, 50));

    let rows =
        qb.build().fetch_all(pool).await.map_err(|_| {
            AppError::unavailable("Gagal membaca aktivitas Bag Filter.", "DB_ERROR")
        })?;

    rows.into_iter()
        .map(|r| {
            let installed_at: DateTime<Utc> = r.try_get("installed_at")?;
            let created_at: DateTime<Utc> = r.try_get("created_at")?;
            Ok(BagActivityItem {
                id: r.try_get("id")?,
                equipment_code: r.try_get("equipment_code")?,
                wo: r.try_get("wo")?,
                reason: r.try_get("reason")?,
                brand: r.try_get("brand")?,
                position_count: r.try_get("position_count")?,
                actor_name: r.try_get("actor_name")?,
                installed_at: format_iso(installed_at),
                created_at: format_iso(created_at),
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_err)
}

/// `GET /bag-filter/api/activity`
pub async fn activity_page(
    pool: &PgPool,
    codes: &[String],
    cursor: Option<&str>,
) -> Result<BagActivityPageDto, AppError> {
    let decoded = decode_cursor(cursor)?;
    let rows = activity(pool, codes, "", 13, decoded).await?;
    let has_more = rows.len() > 12;
    let items: Vec<BagActivityItem> = rows.into_iter().take(12).collect();
    let next_cursor = if has_more {
        items
            .last()
            .map(|last| encode_cursor(&last.created_at, &last.id))
    } else {
        None
    };
    Ok(BagActivityPageDto { items, next_cursor })
}

/// `GET /bag-filter/api/discovery`
pub async fn discovery(
    pool: &PgPool,
    codes: &[String],
    query: &str,
) -> Result<BagDiscoveryDto, AppError> {
    let q_lower = query.to_lowercase();
    let equipment = catalog_for_codes(codes)
        .into_iter()
        .filter(|e| e.code.to_lowercase().contains(&q_lower))
        .collect();
    let items = activity(pool, codes, query, 12, None).await?;
    Ok(BagDiscoveryDto { equipment, items })
}

/// `GET /bag-filter/api/audit`
pub async fn audit_history(
    pool: &PgPool,
    codes: &[String],
    after: Option<&str>,
) -> Result<BagAuditPageDto, AppError> {
    if codes.is_empty() {
        return Ok(BagAuditPageDto {
            items: Vec::new(),
            next_cursor: None,
        });
    }
    let cursor = decode_cursor(after)?;
    let mut qb: QueryBuilder<Postgres> = QueryBuilder::new(
        "SELECT id, batch_id, equipment_code, actor_id, actor_name, action, details, created_at \
         FROM bag_audit WHERE equipment_code = ANY(",
    );
    qb.push_bind(codes.to_vec());
    qb.push(")");
    if let Some((at, id)) = cursor {
        qb.push(" AND (created_at < ");
        qb.push_bind(at);
        qb.push(" OR (created_at = ");
        qb.push_bind(at);
        qb.push(" AND id < ");
        qb.push_bind(id);
        qb.push("))");
    }
    qb.push(" ORDER BY created_at DESC, id DESC LIMIT 51");

    let rows = qb
        .build()
        .fetch_all(pool)
        .await
        .map_err(|_| AppError::unavailable("Gagal membaca audit Bag Filter.", "DB_ERROR"))?;

    let has_more = rows.len() > 50;
    let page_rows = &rows[..rows.len().min(50)];
    let mut items = Vec::with_capacity(page_rows.len());
    for r in page_rows {
        let created_at: DateTime<Utc> = r.try_get("created_at").map_err(db_err)?;
        let raw_details: String = r.try_get("details").map_err(db_err)?;
        let details = serde_json::from_str(&raw_details).unwrap_or_else(|_| serde_json::json!({}));
        items.push(BagAuditItemDto {
            id: r.try_get("id").map_err(db_err)?,
            batch_id: r.try_get("batch_id").map_err(db_err)?,
            equipment_code: r.try_get("equipment_code").map_err(db_err)?,
            actor_id: r.try_get("actor_id").map_err(db_err)?,
            actor_name: r.try_get("actor_name").map_err(db_err)?,
            action: r.try_get("action").map_err(db_err)?,
            created_at: format_iso(created_at),
            details,
        });
    }
    let next_cursor = if has_more {
        items
            .last()
            .map(|last| encode_cursor(&last.created_at, &last.id))
    } else {
        None
    };
    Ok(BagAuditPageDto { items, next_cursor })
}

fn wib_week_starts(now: DateTime<Utc>, count: usize) -> Vec<(String, DateTime<Utc>)> {
    let wib_now = now.with_timezone(&wib());
    let days_from_monday = wib_now.weekday().num_days_from_monday() as i64;
    let current_monday = wib_now.date_naive() - Duration::days(days_from_monday);
    (0..count)
        .map(|i| {
            let weeks_ago = (count - 1 - i) as i64;
            let monday = current_monday - Duration::weeks(weeks_ago);
            let start_wib = wib()
                .from_local_datetime(&monday.and_hms_opt(0, 0, 0).unwrap())
                .unwrap();
            (
                monday.format("%Y-%m-%d").to_string(),
                start_wib.with_timezone(&Utc),
            )
        })
        .collect()
}

/// `GET /bag-filter/api/portal-trend` (replacement counts per WIB week)
pub async fn portal_trend(
    pool: &PgPool,
    codes: &[String],
    unit: Option<&str>,
    range: Option<&str>,
    now: DateTime<Utc>,
) -> Result<BagPortalTrendDto, AppError> {
    if let Some(u) = unit.filter(|s| !s.is_empty())
        && !codes.iter().any(|c| c == u)
    {
        return Err(AppError::forbidden(
            "Akses equipment belum diberikan.",
            "FORBIDDEN",
        ));
    }
    let selected: Vec<String> = match unit.filter(|s| !s.is_empty()) {
        Some(u) => vec![u.to_string()],
        None => codes.to_vec(),
    };
    let count = match range {
        Some("4") => 4,
        Some("26") => 26,
        _ => 12,
    };
    let weeks = wib_week_starts(now, count);
    let mut map: HashMap<String, i64> = HashMap::new();
    if !selected.is_empty() {
        let rows: Vec<(String, i64)> = sqlx::query_as(
            "SELECT to_char(date_trunc('week', installed_at AT TIME ZONE 'Asia/Jakarta'), 'YYYY-MM-DD') AS week, \
                    COALESCE(SUM(position_count), 0)::bigint AS count \
             FROM replacement_batches b \
             WHERE equipment_code = ANY($1) \
               AND installed_at >= $2 \
               AND installed_at <= $3 \
               AND NOT EXISTS (SELECT 1 FROM batch_cancellations c WHERE c.batch_id = b.id) \
             GROUP BY 1",
        )
        .bind(&selected)
        .bind(weeks[0].1)
        .bind(now)
        .fetch_all(pool)
        .await
        .map_err(|_| AppError::unavailable("Gagal membaca tren Bag Filter.", "DB_ERROR"))?;
        for (w, cnt) in rows {
            map.insert(w, cnt);
        }
    }

    let dates: Vec<String> = weeks.iter().map(|(d, _)| d.clone()).collect();
    let values: Vec<Option<i64>> = weeks
        .iter()
        .map(|(d, _)| Some(*map.get(d).unwrap_or(&0)))
        .collect();

    Ok(BagPortalTrendDto {
        dates,
        unit: "bag".to_string(),
        series: vec![PortalTrendSeriesDto {
            key: "replacements".to_string(),
            label: "Bag diganti".to_string(),
            values,
        }],
        bag_age: None,
    })
}

fn add_months_ym(year: i32, month: i32, delta: i32) -> (i32, u32) {
    let total = year * 12 + (month - 1) + delta;
    let y = total.div_euclid(12);
    let m = (total.rem_euclid(12) + 1) as u32;
    (y, m)
}

/// `GET /bag-filter/api/portal-trend?metric=age`
pub async fn portal_age_trend(
    pool: &PgPool,
    codes: &[String],
    unit: Option<&str>,
    range: Option<&str>,
    now: DateTime<Utc>,
) -> Result<BagPortalTrendDto, AppError> {
    if let Some(u) = unit.filter(|s| !s.is_empty())
        && !codes.iter().any(|c| c == u)
    {
        return Err(AppError::forbidden(
            "Akses equipment belum diberikan.",
            "FORBIDDEN",
        ));
    }
    let selected: Vec<String> = match unit.filter(|s| !s.is_empty()) {
        Some(u) => vec![u.to_string()],
        None => codes.to_vec(),
    };
    let count: i32 = match range {
        Some("3") => 3,
        Some("6") => 6,
        _ => 12,
    };
    let today_wib = now.with_timezone(&wib());
    let mut points: Vec<(String, DateTime<Utc>)> = Vec::with_capacity(count as usize);
    for i in 0..count {
        let delta = -count + 1 + i;
        let (next_y, next_m) = add_months_ym(today_wib.year(), today_wib.month() as i32, delta + 1);
        let next_first = NaiveDate::from_ymd_opt(next_y, next_m, 1)
            .unwrap()
            .and_hms_opt(0, 0, 0)
            .unwrap();
        let next_first_utc = wib()
            .from_local_datetime(&next_first)
            .unwrap()
            .with_timezone(&Utc);
        let end_utc = next_first_utc - Duration::milliseconds(1);
        let at = if end_utc < now { end_utc } else { now };
        let date_str = at.with_timezone(&wib()).format("%Y-%m-%d").to_string();
        points.push((date_str, at));
    }

    let mut row_map: HashMap<String, (Option<f64>, i64, i64)> = HashMap::new();
    let mut last_recorded = 0i64;
    let mut last_critical = 0i64;
    if !selected.is_empty() {
        let snap_dates: Vec<String> = points.iter().map(|(d, _)| d.clone()).collect();
        let snap_ats: Vec<DateTime<Utc>> = points.iter().map(|(_, t)| *t).collect();
        let rows: Vec<(String, Option<f64>, i64, i64)> = sqlx::query_as(
            "WITH snapshots AS ( \
               SELECT * FROM UNNEST($1::text[], $2::timestamptz[]) AS t(date, at) \
             ), \
             history AS ( \
               SELECT i.installed_at, LEAD(i.installed_at) OVER ( \
                 PARTITION BY i.equipment_code, i.side, i.compartment, i.col, i.row_no \
                 ORDER BY i.installed_at, i.id \
               ) AS next_at \
               FROM installations i \
               WHERE i.equipment_code = ANY($3) \
                 AND i.installed_at <= $4 \
                 AND NOT EXISTS (SELECT 1 FROM batch_cancellations c WHERE c.batch_id = i.batch_id) \
             ) \
             SELECT s.date, \
                    AVG(EXTRACT(EPOCH FROM (s.at - h.installed_at)) / 86400.0)::double precision AS mean, \
                    COUNT(h.installed_at)::bigint AS recorded, \
                    COUNT(h.installed_at) FILTER (WHERE s.at - h.installed_at >= ($5::int * INTERVAL '1 day'))::bigint AS critical \
             FROM snapshots s \
             LEFT JOIN history h ON h.installed_at <= s.at AND (h.next_at IS NULL OR h.next_at > s.at) \
             GROUP BY s.date \
             ORDER BY s.date",
        )
        .bind(&snap_dates)
        .bind(&snap_ats)
        .bind(&selected)
        .bind(now)
        .bind(BAG_AGE_SCALE_DAYS as i32)
        .fetch_all(pool)
        .await
        .map_err(|_| AppError::unavailable("Gagal membaca tren umur Bag Filter.", "DB_ERROR"))?;

        if let Some((_, _, rec, crit)) = rows.last() {
            last_recorded = *rec;
            last_critical = *crit;
        }
        for (d, mean, rec, crit) in rows {
            row_map.insert(d, (mean, rec, crit));
        }
    }

    let dates: Vec<String> = points.iter().map(|(d, _)| d.clone()).collect();
    let values: Vec<Option<i64>> = points
        .iter()
        .map(|(d, _)| {
            row_map
                .get(d)
                .and_then(|(m, _, _)| m.map(|v| v.round() as i64))
        })
        .collect();

    Ok(BagPortalTrendDto {
        dates,
        unit: "hari".to_string(),
        series: vec![PortalTrendSeriesDto {
            key: "age".to_string(),
            label: "Rata-rata umur bag".to_string(),
            values,
        }],
        bag_age: Some(PortalTrendBagAgeDto {
            recorded: last_recorded,
            critical: last_critical,
        }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_positions_and_month_math() {
        let eq = build_equipment_config("561-BF1").unwrap();
        assert!(valid_position(&eq, "Utara", 12, 8, 17));
        assert!(!valid_position(&eq, "Utara", 13, 8, 17));
        assert!(!valid_position(&eq, "Timur", 1, 1, 1));

        let l6 = build_equipment_config("L61-BF1").unwrap();
        assert!(valid_position(&l6, "Timur", 8, 8, 16));
        assert!(!valid_position(&l6, "Timur", 8, 8, 17));

        assert_eq!(add_months_ym(2026, 1, -1), (2025, 12));
        assert_eq!(add_months_ym(2026, 12, 1), (2027, 1));
    }
}
