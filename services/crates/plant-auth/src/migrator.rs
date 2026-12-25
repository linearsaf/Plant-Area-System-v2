use std::str::FromStr;

use chrono::Utc;
use sha2::{Digest, Sha256};
use sqlx::migrate::Migrator;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::{Executor, PgPool};

pub static MIGRATOR_AUTH: Migrator = sqlx::migrate!("../../migrations/auth");
pub static MIGRATOR_BAG: Migrator = sqlx::migrate!("../../migrations/bag_filter");
pub static MIGRATOR_CAS: Migrator = sqlx::migrate!("../../migrations/compressed_air");
pub static MIGRATOR_CONSUMABLES: Migrator = sqlx::migrate!("../../migrations/consumables");
pub static MIGRATOR_DRAWINGS: Migrator = sqlx::migrate!("../../migrations/drawings");

const CAS_SEED_SQL: &str = include_str!("../../../migrations/compressed_air_seed.sql");

const CUTOVER_LOCK_ID: i64 = 71_845_392;
const R22_ROOM_ID: &str = "00000000-0000-4000-8000-000000000022";

const APP_CATALOG: &[(&str, &str, &str, Option<&str>)] = &[
    ("bag-filter", "Bag Filter", "active", Some("/bag-filter")),
    (
        "consumables",
        "Consumable Room",
        "active",
        Some("/consumables"),
    ),
    ("drawings", "Drawing Control", "active", Some("/drawings")),
    (
        "compressed-air",
        "Compressed Air Supply",
        "active",
        Some("/compressed-air"),
    ),
    ("rca", "Root Cause Analysis", "planned", None),
    ("part-cost", "Part Cost", "planned", None),
];

const BAG_EQUIPMENT_SPECS: &[(&str, i32, i32, [&str; 2])] = &[
    ("561-BF1", 12, 17, ["Utara", "Selatan"]),
    ("562-BF1", 12, 17, ["Utara", "Selatan"]),
    ("421-BF1", 15, 17, ["A", "B"]),
    ("422-BF1", 15, 17, ["A", "B"]),
    ("L61-BF1", 8, 16, ["Timur", "Barat"]),
    ("L62-BF1", 8, 16, ["Timur", "Barat"]),
];

const DEFAULT_DISCIPLINES: &[&str] = &[
    "Mechanical",
    "Piping",
    "Structural",
    "Electrical",
    "Instrumentation",
    "Civil",
];

fn pool_for_db(base_url: &str, database: &str) -> Result<PgPool, String> {
    let opts = PgConnectOptions::from_str(base_url)
        .map_err(|_| "PLANT_POSTGRES_TARGET_URL bukan URL PostgreSQL yang valid.".to_string())?
        .database(database)
        .application_name("plant-worker-migrate")
        .options([("timezone", "UTC")]);
    Ok(PgPoolOptions::new()
        .max_connections(2)
        .connect_lazy_with(opts))
}

/// Idempotent Drizzle -> sqlx adoption bridge.
///
/// When upgrading an existing database initialized by Drizzle (`drizzle.__drizzle_migrations` has
/// rows and `public._sqlx_migrations` is absent or empty), verifies each applied Drizzle SHA-256
/// hash against the embedded `sqlx` migrations in order and seeds `public._sqlx_migrations` with
/// the exact `sqlx` versions and SHA-384 checksums. Leaves `drizzle.__drizzle_migrations` untouched.
pub async fn adopt_drizzle_migrations(
    pool: &PgPool,
    migrator: &Migrator,
    db_name: &str,
) -> Result<usize, String> {
    let drizzle_exists: Option<String> =
        sqlx::query_scalar("SELECT to_regclass('drizzle.__drizzle_migrations')::text")
            .fetch_one(pool)
            .await
            .map_err(|e| format!("{db_name}: gagal memeriksa drizzle.__drizzle_migrations: {e}"))?;

    if drizzle_exists.is_none() {
        return Ok(0);
    }

    let drizzle_hashes: Vec<String> =
        sqlx::query_scalar("SELECT hash FROM drizzle.__drizzle_migrations ORDER BY id ASC")
            .fetch_all(pool)
            .await
            .map_err(|e| format!("{db_name}: gagal membaca drizzle.__drizzle_migrations: {e}"))?;

    if drizzle_hashes.is_empty() {
        return Ok(0);
    }

    let sqlx_exists: Option<String> =
        sqlx::query_scalar("SELECT to_regclass('public._sqlx_migrations')::text")
            .fetch_one(pool)
            .await
            .map_err(|e| format!("{db_name}: gagal memeriksa public._sqlx_migrations: {e}"))?;

    if sqlx_exists.is_some() {
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM public._sqlx_migrations")
            .fetch_one(pool)
            .await
            .map_err(|e| format!("{db_name}: gagal menghitung public._sqlx_migrations: {e}"))?;
        if count > 0 {
            return Ok(0);
        }
    }

    // Exact DDL from sqlx-postgres/src/migrate.rs
    sqlx::query(
        r#"
CREATE TABLE IF NOT EXISTS public._sqlx_migrations (
    version BIGINT PRIMARY KEY,
    description TEXT NOT NULL,
    installed_on TIMESTAMPTZ NOT NULL DEFAULT now(),
    success BOOLEAN NOT NULL,
    checksum BYTEA NOT NULL,
    execution_time BIGINT NOT NULL
);
        "#,
    )
    .execute(pool)
    .await
    .map_err(|e| format!("{db_name}: gagal membuat public._sqlx_migrations: {e}"))?;

    let embedded: Vec<_> = migrator
        .iter()
        .filter(|m| !m.migration_type.is_down_migration())
        .collect();

    if drizzle_hashes.len() > embedded.len() {
        return Err(format!(
            "{db_name}: jumlah migrasi Drizzle ({}) melebihi migrasi sqlx embedded ({}).",
            drizzle_hashes.len(),
            embedded.len()
        ));
    }

    let mut tx = pool
        .begin()
        .await
        .map_err(|e| format!("{db_name}: gagal memulai transaksi adopsi migrasi: {e}"))?;

    for (idx, drizzle_hash) in drizzle_hashes.iter().enumerate() {
        let m = embedded[idx];
        let sql_sha256 = hex::encode(Sha256::digest(m.sql.as_bytes()));
        if !sql_sha256.eq_ignore_ascii_case(drizzle_hash.trim()) {
            return Err(format!(
                "{db_name}: mismatch hash migrasi Drizzle pada indeks {idx} (version {}, description '{}'): \
                 drizzle={} vs embedded_sha256={sql_sha256}. Adopsi dibatalkan demi keamanan.",
                m.version, m.description, drizzle_hash
            ));
        }
        sqlx::query(
            "INSERT INTO public._sqlx_migrations \
             (version, description, installed_on, success, checksum, execution_time) \
             VALUES ($1, $2, now(), true, $3, 0) \
             ON CONFLICT (version) DO NOTHING",
        )
        .bind(m.version)
        .bind(m.description.as_ref())
        .bind(m.checksum.as_ref())
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("{db_name}: gagal menyimpan adopsi versi {}: {e}", m.version))?;
    }

    tx.commit()
        .await
        .map_err(|e| format!("{db_name}: gagal commit adopsi migrasi: {e}"))?;

    Ok(drizzle_hashes.len())
}

async fn verify_bag_catalog(bag_pool: &PgPool) -> Result<(), String> {
    let rows: Vec<(String, i32, i64)> = sqlx::query_as(
        "SELECT e.code, e.per_side, \
         (SELECT COUNT(*) FROM coordinates c WHERE c.equipment_code = e.code) \
         FROM equipment e",
    )
    .fetch_all(bag_pool)
    .await
    .map_err(|e| format!("Gagal memverifikasi katalog equipment Bag Filter: {e}"))?;

    if rows.len() != BAG_EQUIPMENT_SPECS.len() {
        return Err("Katalog equipment Bag Filter berbeda dari konfigurasi rilis.".to_string());
    }
    for (code, per_side, positions) in rows {
        let expected = BAG_EQUIPMENT_SPECS.iter().find(|(c, ..)| *c == code);
        let Some((_, exp_per_side, exp_rows, _)) = expected else {
            return Err("Katalog equipment Bag Filter berbeda dari konfigurasi rilis.".to_string());
        };
        let exp_positions = i64::from(*exp_per_side) * 2 * 8 * i64::from(*exp_rows);
        if per_side != *exp_per_side || positions != exp_positions {
            return Err("Katalog equipment Bag Filter berbeda dari konfigurasi rilis.".to_string());
        }
    }
    Ok(())
}

async fn seed_bag_equipment(bag_pool: &PgPool) -> Result<(), String> {
    let mut tx = bag_pool
        .begin()
        .await
        .map_err(|e| format!("Gagal memulai seed Bag Filter: {e}"))?;

    for &(code, per_side, rows, sides) in BAG_EQUIPMENT_SPECS {
        sqlx::query(
            "INSERT INTO equipment (code, per_side) VALUES ($1, $2) ON CONFLICT (code) DO NOTHING",
        )
        .bind(code)
        .bind(per_side)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Gagal seed equipment {code}: {e}"))?;

        let mut eq_codes = Vec::with_capacity((per_side as usize) * 2 * 8 * (rows as usize));
        let mut side_vals = Vec::with_capacity(eq_codes.capacity());
        let mut comp_vals = Vec::with_capacity(eq_codes.capacity());
        let mut col_vals = Vec::with_capacity(eq_codes.capacity());
        let mut row_vals = Vec::with_capacity(eq_codes.capacity());

        for side in sides {
            for comp in 1..=per_side {
                for col in 1..=8_i32 {
                    for row_no in 1..=rows {
                        eq_codes.push(code.to_string());
                        side_vals.push(side.to_string());
                        comp_vals.push(comp);
                        col_vals.push(col);
                        row_vals.push(row_no);
                    }
                }
            }
        }

        sqlx::query(
            "INSERT INTO coordinates (equipment_code, side, compartment, col, row_no) \
             SELECT * FROM UNNEST($1::text[], $2::text[], $3::int[], $4::int[], $5::int[]) \
             ON CONFLICT DO NOTHING",
        )
        .bind(&eq_codes)
        .bind(&side_vals)
        .bind(&comp_vals)
        .bind(&col_vals)
        .bind(&row_vals)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Gagal seed coordinates {code}: {e}"))?;
    }

    tx.commit()
        .await
        .map_err(|e| format!("Gagal commit seed Bag Filter: {e}"))?;
    Ok(())
}

async fn seed_empty_installation(
    bag_pool: &PgPool,
    consumables_pool: &PgPool,
    drawings_pool: &PgPool,
    cas_pool: &PgPool,
) -> Result<(), String> {
    seed_bag_equipment(bag_pool).await?;

    let now = Utc::now();
    sqlx::query(
        "INSERT INTO locations (id, name, created_at) VALUES ($1, 'R22', $2) ON CONFLICT DO NOTHING",
    )
    .bind(R22_ROOM_ID)
    .bind(now)
    .execute(consumables_pool)
    .await
    .map_err(|e| format!("Gagal seed lokasi R22: {e}"))?;

    for (idx, name) in DEFAULT_DISCIPLINES.iter().enumerate() {
        let id = format!("d15c0000-0000-4000-8000-{:012}", idx + 1);
        let sort_order = ((idx + 1) * 10) as i32;
        sqlx::query(
            "INSERT INTO disciplines (id, name, sort_order, created_at, updated_at) \
             VALUES ($1, $2, $3, $4, $4) ON CONFLICT DO NOTHING",
        )
        .bind(&id)
        .bind(*name)
        .bind(sort_order)
        .bind(now)
        .execute(drawings_pool)
        .await
        .map_err(|e| format!("Gagal seed disiplin {name}: {e}"))?;
    }

    let cas_seeded: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM cas_areas)")
        .fetch_one(cas_pool)
        .await
        .map_err(|e| format!("Gagal memeriksa seed CAS: {e}"))?;
    if !cas_seeded {
        cas_pool
            .execute(CAS_SEED_SQL)
            .await
            .map_err(|e| format!("Gagal menjalankan seed CAS: {e}"))?;
    }
    Ok(())
}

/// Runs `sqlx::migrate!` across all 5 PostgreSQL databases (with automatic Drizzle adoption bridge)
/// and optionally seeds reference data (`--seed`), matching `scripts/postgres-baseline.ts`.
pub async fn run_all_migrations(target_url: &str, seed: bool) -> Result<(), String> {
    if !target_url.starts_with("postgresql://") && !target_url.starts_with("postgres://") {
        return Err("PLANT_POSTGRES_TARGET_URL wajib berupa URL postgres(ql)://.".to_string());
    }

    let targets: [(&str, &Migrator); 5] = [
        ("plant_auth", &MIGRATOR_AUTH),
        ("plant_bag_filter", &MIGRATOR_BAG),
        ("plant_consumables", &MIGRATOR_CONSUMABLES),
        ("plant_drawings", &MIGRATOR_DRAWINGS),
        ("plant_compressed_air", &MIGRATOR_CAS),
    ];

    let mut pools: Vec<(&str, PgPool)> = Vec::with_capacity(5);
    let mut lock_conn: Option<sqlx::pool::PoolConnection<sqlx::Postgres>> = None;

    for (idx, (db_name, migrator)) in targets.iter().enumerate() {
        let pool = pool_for_db(target_url, db_name)?;
        if idx == 0 {
            let mut conn = pool
                .acquire()
                .await
                .map_err(|e| format!("{db_name}: gagal terhubung ke PostgreSQL: {e}"))?;
            let locked: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock($1)")
                .bind(CUTOVER_LOCK_ID)
                .fetch_one(&mut *conn)
                .await
                .map_err(|e| format!("{db_name}: gagal mengambil advisory lock: {e}"))?;
            if !locked {
                return Err("Baseline atau migrasi lain sedang berjalan.".to_string());
            }
            lock_conn = Some(conn);
        }

        let adopted = adopt_drizzle_migrations(&pool, migrator, db_name).await?;
        if adopted > 0 {
            println!(
                "{}",
                serde_json::json!({
                    "event": "postgres.migrate.drizzle_adopted",
                    "database": db_name,
                    "versions": adopted,
                })
            );
        }

        migrator
            .run(&pool)
            .await
            .map_err(|e| format!("{db_name}: migrasi sqlx gagal: {e}"))?;

        println!(
            "{}",
            serde_json::json!({
                "event": "postgres.baseline.ready",
                "database": db_name,
            })
        );
        pools.push((*db_name, pool));
    }

    if seed {
        let auth_pool = &pools[0].1;
        let bag_pool = &pools[1].1;
        let consumables_pool = &pools[2].1;
        let drawings_pool = &pools[3].1;
        let cas_pool = &pools[4].1;

        let installed: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM applications LIMIT 1)")
                .fetch_one(auth_pool)
                .await
                .map_err(|e| format!("Gagal memeriksa tabel applications: {e}"))?;

        if !installed {
            seed_empty_installation(bag_pool, consumables_pool, drawings_pool, cas_pool).await?;
        }
        verify_bag_catalog(bag_pool).await?;

        for &(id, name, status, path) in APP_CATALOG {
            sqlx::query(
                "INSERT INTO applications (id, name, status, path) VALUES ($1, $2, $3, $4) \
                 ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name",
            )
            .bind(id)
            .bind(name)
            .bind(status)
            .bind(path)
            .execute(auth_pool)
            .await
            .map_err(|e| format!("Gagal upsert aplikasi {id}: {e}"))?;
        }

        println!(
            "{}",
            serde_json::json!({
                "event": "postgres.seed.complete",
                "firstInstall": !installed,
            })
        );
    }

    drop(lock_conn);
    for (_, pool) in pools {
        pool.close().await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_migrators_contain_all_16_sql_migrations() {
        let counts = [
            ("auth", MIGRATOR_AUTH.iter().count(), 3),
            ("bag_filter", MIGRATOR_BAG.iter().count(), 2),
            ("compressed_air", MIGRATOR_CAS.iter().count(), 2),
            ("consumables", MIGRATOR_CONSUMABLES.iter().count(), 4),
            ("drawings", MIGRATOR_DRAWINGS.iter().count(), 5),
        ];
        for (name, actual, expected) in counts {
            assert_eq!(actual, expected, "{name} migration count mismatch");
        }
        assert!(CAS_SEED_SQL.contains("cas_areas"));
    }
}
