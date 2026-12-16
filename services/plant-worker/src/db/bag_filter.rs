// Runtime PostgreSQL repository for plant_bag_filter (uses installation_latest_idx INCLUDE(batch_id)).
use chrono::{DateTime, Utc};
use sqlx::{PgPool, Row};

#[derive(Clone, Debug)]
pub struct SnapshotInstallRow {
    pub id: String,
    pub batch_id: String,
    pub side: String,
    pub compartment: i32,
    pub column: i32,
    pub row: i32,
    pub installed_at: DateTime<Utc>,
    pub brand: Option<String>,
}

#[derive(Clone, Debug)]
pub struct YearlyCountsRow {
    pub total: i64,
    pub previous_total: i64,
}

#[derive(Clone, Debug)]
pub struct CurrentInstallRow {
    pub equipment_code: String,
    pub side: String,
    pub compartment: i32,
    pub installed_at: DateTime<Utc>,
}

#[derive(Clone, Debug)]
pub struct QuarterlyHistoryRow {
    pub year: i32,
    pub quarter: i32,
    pub brand: Option<String>,
    pub total: i64,
}

#[derive(Clone, Debug)]
pub struct WoComplianceRow {
    pub has_wo: bool,
    pub batches: i64,
    pub bags: i64,
}

#[derive(Clone, Debug)]
pub struct RecentBatchRow {
    pub id: String,
    pub equipment_code: String,
    pub wo: String,
    pub reason: String,
    pub brand: Option<String>,
    pub position_count: i32,
    pub actor_name: String,
    pub installed_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
}

pub async fn fetch_equipment_positions(
    pool: &PgPool,
    code: &str,
) -> Result<Vec<SnapshotInstallRow>, sqlx::Error> {
    let rows = sqlx::query(
        r#"
        SELECT r.id::text AS id,
               r.batch_id,
               r.side,
               r.compartment,
               r.col AS column_no,
               r.row_no,
               r.installed_at,
               b.brand
        FROM (
          SELECT i.*,
                 ROW_NUMBER() OVER (
                   PARTITION BY side, compartment, col, row_no
                   ORDER BY installed_at DESC, id DESC
                 ) AS rn
          FROM installations i
          WHERE equipment_code = $1
            AND NOT EXISTS (
              SELECT 1 FROM batch_cancellations c WHERE c.batch_id = i.batch_id
            )
        ) r
        INNER JOIN replacement_batches b ON b.id = r.batch_id
        WHERE r.rn = 1
        ORDER BY r.side, r.compartment, r.col, r.row_no
        "#,
    )
    .bind(code)
    .fetch_all(pool)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(SnapshotInstallRow {
            id: row.try_get("id")?,
            batch_id: row.try_get("batch_id")?,
            side: row.try_get("side")?,
            compartment: row.try_get("compartment")?,
            column: row.try_get("column_no")?,
            row: row.try_get("row_no")?,
            installed_at: row.try_get("installed_at")?,
            brand: row.try_get("brand")?,
        });
    }
    Ok(out)
}

pub async fn fetch_yearly_replacement_counts(
    pool: &PgPool,
    code: &str,
    previous_start: DateTime<Utc>,
    current_start: DateTime<Utc>,
    next_start: DateTime<Utc>,
    max_installed: DateTime<Utc>,
) -> Result<YearlyCountsRow, sqlx::Error> {
    let row = sqlx::query(
        r#"
        SELECT
          COALESCE(SUM(CASE WHEN installed_at >= $2 THEN position_count ELSE 0 END), 0)::bigint AS total,
          COALESCE(SUM(CASE WHEN installed_at < $2 THEN position_count ELSE 0 END), 0)::bigint AS previous_total
        FROM replacement_batches b
        WHERE equipment_code = $1
          AND installed_at >= $3
          AND installed_at < $4
          AND installed_at <= $5
          AND NOT EXISTS (
            SELECT 1 FROM batch_cancellations c WHERE c.batch_id = b.id
          )
        "#,
    )
    .bind(code)
    .bind(current_start)
    .bind(previous_start)
    .bind(next_start)
    .bind(max_installed)
    .fetch_one(pool)
    .await?;

    Ok(YearlyCountsRow {
        total: row.try_get("total")?,
        previous_total: row.try_get("previous_total")?,
    })
}

pub async fn fetch_equipment_last_updated(
    pool: &PgPool,
    code: &str,
) -> Result<Option<DateTime<Utc>>, sqlx::Error> {
    let row = sqlx::query(
        r#"
        SELECT MAX(changed_at) AS updated_at
        FROM (
          SELECT created_at AS changed_at
          FROM replacement_batches
          WHERE equipment_code = $1
          UNION ALL
          SELECT c.cancelled_at
          FROM batch_cancellations c
          INNER JOIN replacement_batches b ON b.id = c.batch_id
          WHERE b.equipment_code = $1
        ) changes
        "#,
    )
    .bind(code)
    .fetch_one(pool)
    .await?;

    row.try_get("updated_at")
}

pub async fn fetch_current_installations_for_codes(
    pool: &PgPool,
    codes: &[String],
) -> Result<Vec<CurrentInstallRow>, sqlx::Error> {
    if codes.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        r#"
        SELECT equipment_code, side, compartment, installed_at
        FROM (
          SELECT equipment_code, side, compartment, installed_at,
                 ROW_NUMBER() OVER (
                   PARTITION BY equipment_code, side, compartment, col, row_no
                   ORDER BY installed_at DESC, id DESC
                 ) AS rn
          FROM installations i
          WHERE equipment_code = ANY($1)
            AND NOT EXISTS (
              SELECT 1 FROM batch_cancellations c WHERE c.batch_id = i.batch_id
            )
        ) r
        WHERE rn = 1
        "#,
    )
    .bind(codes)
    .fetch_all(pool)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(CurrentInstallRow {
            equipment_code: row.try_get("equipment_code")?,
            side: row.try_get("side")?,
            compartment: row.try_get("compartment")?,
            installed_at: row.try_get("installed_at")?,
        });
    }
    Ok(out)
}

pub async fn fetch_quarterly_history(
    pool: &PgPool,
    codes: &[String],
    start: DateTime<Utc>,
    end: DateTime<Utc>,
    max_installed: DateTime<Utc>,
) -> Result<Vec<QuarterlyHistoryRow>, sqlx::Error> {
    if codes.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        r#"
        SELECT EXTRACT(YEAR FROM installed_at AT TIME ZONE 'Asia/Jakarta')::int AS year,
               EXTRACT(QUARTER FROM installed_at AT TIME ZONE 'Asia/Jakarta')::int AS quarter,
               brand,
               COALESCE(SUM(position_count), 0)::bigint AS total
        FROM replacement_batches b
        WHERE equipment_code = ANY($1)
          AND NOT EXISTS (
            SELECT 1 FROM batch_cancellations c WHERE c.batch_id = b.id
          )
          AND installed_at >= $2
          AND installed_at < $3
          AND installed_at <= $4
        GROUP BY year, quarter, brand
        ORDER BY year, quarter
        "#,
    )
    .bind(codes)
    .bind(start)
    .bind(end)
    .bind(max_installed)
    .fetch_all(pool)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(QuarterlyHistoryRow {
            year: row.try_get("year")?,
            quarter: row.try_get("quarter")?,
            brand: row.try_get("brand")?,
            total: row.try_get("total")?,
        });
    }
    Ok(out)
}

pub async fn fetch_wo_compliance(
    pool: &PgPool,
    codes: &[String],
    year_start: DateTime<Utc>,
    end: DateTime<Utc>,
    max_installed: DateTime<Utc>,
) -> Result<Vec<WoComplianceRow>, sqlx::Error> {
    if codes.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        r#"
        SELECT (COALESCE(wo, '') COLLATE "und-x-icu" ~ '[[:alnum:]]') AS has_wo,
               COUNT(*)::bigint AS batches,
               COALESCE(SUM(position_count), 0)::bigint AS bags
        FROM replacement_batches b
        WHERE equipment_code = ANY($1)
          AND NOT EXISTS (
            SELECT 1 FROM batch_cancellations c WHERE c.batch_id = b.id
          )
          AND installed_at >= $2
          AND installed_at < $3
          AND installed_at <= $4
        GROUP BY has_wo
        "#,
    )
    .bind(codes)
    .bind(year_start)
    .bind(end)
    .bind(max_installed)
    .fetch_all(pool)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(WoComplianceRow {
            has_wo: row.try_get("has_wo")?,
            batches: row.try_get("batches")?,
            bags: row.try_get("bags")?,
        });
    }
    Ok(out)
}

pub async fn fetch_recent_batches(
    pool: &PgPool,
    codes: &[String],
    limit: i64,
) -> Result<Vec<RecentBatchRow>, sqlx::Error> {
    if codes.is_empty() || limit <= 0 {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        r#"
        SELECT id,
               equipment_code,
               wo,
               reason,
               brand,
               position_count,
               actor_name,
               installed_at,
               created_at
        FROM replacement_batches b
        WHERE equipment_code = ANY($1)
          AND NOT EXISTS (
            SELECT 1 FROM batch_cancellations c WHERE c.batch_id = b.id
          )
        ORDER BY created_at DESC, id DESC
        LIMIT $2
        "#,
    )
    .bind(codes)
    .bind(limit)
    .fetch_all(pool)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(RecentBatchRow {
            id: row.try_get("id")?,
            equipment_code: row.try_get("equipment_code")?,
            wo: row.try_get("wo")?,
            reason: row.try_get("reason")?,
            brand: row.try_get("brand")?,
            position_count: row.try_get("position_count")?,
            actor_name: row.try_get("actor_name")?,
            installed_at: row.try_get("installed_at")?,
            created_at: row.try_get("created_at")?,
        });
    }
    Ok(out)
}

pub async fn fetch_weekly_batch_times(
    pool: &PgPool,
    codes: &[String],
    start: DateTime<Utc>,
    end: DateTime<Utc>,
    max_installed: DateTime<Utc>,
) -> Result<Vec<DateTime<Utc>>, sqlx::Error> {
    if codes.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(
        r#"
        SELECT installed_at
        FROM replacement_batches b
        WHERE equipment_code = ANY($1)
          AND NOT EXISTS (
            SELECT 1 FROM batch_cancellations c WHERE c.batch_id = b.id
          )
          AND installed_at >= $2
          AND installed_at < $3
          AND installed_at <= $4
        "#,
    )
    .bind(codes)
    .bind(start)
    .bind(end)
    .bind(max_installed)
    .fetch_all(pool)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(row.try_get("installed_at")?);
    }
    Ok(out)
}
