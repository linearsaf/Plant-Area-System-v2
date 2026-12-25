//! `plant-worker ops dev seed-cas [--reset] [--days N]`.
//! Deterministic dummy seed for Compressed Air Supply in `plant-v2-dev` ONLY.
use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Duration as ChronoDuration, NaiveDate, TimeZone, Utc};
use plant_common::pg::build_lazy_pool;
use rust_decimal::Decimal;
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};
use uuid::Uuid;

const DEV_DB_MARKER: &str = "127.0.0.1:14306/plant_compressed_air";
const ACTOR_ID: &str = "00000000-0000-4000-8000-00000000ca5d";
const TRANSACTIONAL_TABLES: &[&str] = &[
    "cas_readings",
    "cas_session_revisions",
    "cas_breakdown_updates",
    "cas_breakdowns",
    "cas_sessions",
    "cas_watchlist_updates",
    "cas_watchlist",
    "cas_meter_events",
    "cas_relationships",
    "cas_idempotency",
    "cas_audit",
];
const CAS_AREAS: &[(&str, bool)] = &[
    ("rmk1-process", true),
    ("rmk1-non-process", false),
    ("rmk2-process", true),
    ("rmk2-non-process", false),
    ("fmd1-process", false),
    ("fmd2-process", false),
    ("rmp-process", false),
    ("jetty-process", false),
    ("raw-silo-talavera", false),
    ("cement-silo-talavera", false),
];

struct Mulberry32(u32);
impl Mulberry32 {
    fn next_f64(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6d2b_79f5);
        let mut t = (self.0 ^ (self.0 >> 15)).wrapping_mul(1 | self.0);
        t = (t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t))) ^ t;
        ((t ^ (t >> 14)) as f64) / 4_294_967_296.0
    }
    fn between(&mut self, min: f64, max: f64) -> f64 {
        min + self.next_f64() * (max - min)
    }
    fn noise(&mut self, spread: f64) -> f64 {
        (self.next_f64() + self.next_f64() + self.next_f64() - 1.5) * spread
    }
}

fn dec1(v: f64) -> Option<Decimal> {
    format!("{v:.1}").parse::<Decimal>().ok()
}

fn inspector_id(name: &str) -> String {
    let hex = hex::encode(Sha256::digest(name.as_bytes()));
    format!("00000000-0000-4000-8000-{}", &hex[..12])
}

fn at_wib(date: NaiveDate, hour: u32, minute: u32) -> DateTime<Utc> {
    let naive = date.and_hms_opt(hour, minute, 0).expect("valid hms");
    Utc.from_utc_datetime(&naive) - ChronoDuration::hours(7)
}

pub fn check_dev_seed_allowed(url: &str, allow_override: bool) -> Result<(), String> {
    if url.contains(DEV_DB_MARKER) || allow_override {
        Ok(())
    } else {
        Err(
            "Seed dummy hanya untuk plant-v2-dev (127.0.0.1:14306/plant_compressed_air) atau dengan PLANT_ALLOW_DEV_SEED=1."
                .to_string(),
        )
    }
}

fn parse_days(args: &[String]) -> Result<usize, String> {
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--days" {
            let raw = args
                .get(i + 1)
                .ok_or_else(|| "--days memerlukan angka.".to_string())?;
            let n = raw
                .parse::<usize>()
                .map_err(|_| "--days harus bilangan bulat 7..=366.".to_string())?;
            if !(7..=366).contains(&n) {
                return Err("--days harus bilangan bulat 7..=366.".to_string());
            }
            return Ok(n);
        }
        if let Some(raw) = args[i].strip_prefix("--days=") {
            let n = raw
                .parse::<usize>()
                .map_err(|_| "--days harus bilangan bulat 7..=366.".to_string())?;
            if !(7..=366).contains(&n) {
                return Err("--days harus bilangan bulat 7..=366.".to_string());
            }
            return Ok(n);
        }
        i += 1;
    }
    Ok(180)
}

pub async fn run(args: &[String]) -> i32 {
    if args.first().map(String::as_str) != Some("seed-cas") {
        eprintln!("plant-worker ops dev: gunakan seed-cas [--reset] [--days N]");
        return 2;
    }
    let rest = &args[1..];
    let reset = rest.iter().any(|a| a == "--reset");
    let days = match parse_days(rest) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("plant-worker ops dev seed-cas: {e}");
            return 2;
        }
    };
    let db_url = std::env::var("COMPRESSED_AIR_DATABASE_URL").unwrap_or_default();
    let allow_override = std::env::var("PLANT_ALLOW_DEV_SEED").ok().as_deref() == Some("1");
    if let Err(msg) = check_dev_seed_allowed(&db_url, allow_override) {
        eprintln!("plant-worker ops dev seed-cas: {msg}");
        return 1;
    }
    let pool = match build_lazy_pool(&db_url, "COMPRESSED_AIR_DATABASE_URL", 2) {
        Ok(p) => p,
        Err(e) => {
            eprintln!("plant-worker ops dev seed-cas: {e}");
            return 1;
        }
    };
    let res = seed_cas(&pool, reset, days).await;
    pool.close().await;
    match res {
        Ok(summary) => {
            println!("{}", serde_json::to_string(&summary).unwrap_or_default());
            0
        }
        Err(e) => {
            eprintln!("plant-worker ops dev seed-cas: {e}");
            1
        }
    }
}

#[derive(Clone)]
struct Unit {
    id: String,
    area_id: String,
    kind: String,
}

async fn seed_cas(pool: &PgPool, reset: bool, days: usize) -> Result<serde_json::Value, String> {
    let existing: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM cas_sessions")
        .fetch_one(pool)
        .await
        .map_err(|_| "Gagal membaca cas_sessions.".to_string())?;
    if existing > 0 && !reset {
        return Err(format!(
            "cas_sessions sudah berisi {existing} sesi. Jalankan dengan --reset untuk menimpa."
        ));
    }
    if reset {
        for table in TRANSACTIONAL_TABLES {
            sqlx::query(&format!("DELETE FROM \"{table}\""))
                .execute(pool)
                .await
                .map_err(|_| format!("Gagal mengosongkan tabel {table}."))?;
        }
    }

    let unit_rows = sqlx::query(
        "SELECT id, area_id, kind FROM cas_equipment WHERE retired_on IS NULL ORDER BY area_id, sort_order",
    )
    .fetch_all(pool)
    .await
    .map_err(|_| "Gagal membaca cas_equipment.".to_string())?;
    let units: Vec<Unit> = unit_rows
        .into_iter()
        .map(|r| Unit {
            id: r.try_get("id").unwrap_or_default(),
            area_id: r.try_get("area_id").unwrap_or_default(),
            kind: r.try_get("kind").unwrap_or_default(),
        })
        .collect();

    let today = (Utc::now() + ChronoDuration::hours(7)).date_naive();
    let dates: Vec<NaiveDate> = (0..days)
        .map(|i| today - ChronoDuration::days((days - 1 - i) as i64))
        .collect();
    let now = Utc::now();

    let threshold_defs = [
        ("output_c_max", "100", "°C"),
        ("element_outlet_c_max", "105", "°C"),
        ("outlet_c_max", "45", "°C"),
        ("pdp_c_max", "8", "°C"),
    ];
    let existing_th: HashSet<(String, String)> =
        sqlx::query("SELECT scope_id, parameter FROM cas_thresholds WHERE scope_type = 'area'")
            .fetch_all(pool)
            .await
            .map_err(|_| "Gagal membaca cas_thresholds.".to_string())?
            .into_iter()
            .map(|r| {
                (
                    r.try_get::<String, _>("scope_id").unwrap_or_default(),
                    r.try_get::<String, _>("parameter").unwrap_or_default(),
                )
            })
            .collect();
    for &(area_id, _) in CAS_AREAS {
        for (param, val, unit) in threshold_defs {
            if !existing_th.contains(&(area_id.to_string(), param.to_string())) {
                let eff = at_wib(dates[0], 0, 0);
                sqlx::query(
                    "INSERT INTO cas_thresholds \
                     (id, scope_type, scope_id, parameter, value, unit, effective_from, approved_by, created_by_id, created_at) \
                     VALUES ($1,'area',$2,$3,$4,$5,$6,'Dummy dev',$7,$8)",
                )
                .bind(Uuid::new_v4().to_string())
                .bind(area_id)
                .bind(param)
                .bind(val.parse::<Decimal>().unwrap())
                .bind(unit)
                .bind(eff)
                .bind(ACTOR_ID)
                .bind(now)
                .execute(pool)
                .await
                .map_err(|_| "Gagal menyisipkan cas_thresholds.".to_string())?;
            }
        }
    }

    let mut rng = Mulberry32(0x05ee_dca5);
    let inspectors = [
        "Andi Saputra",
        "Budi Hartono",
        "Rina Wulandari",
        "Dedi Kurniawan",
    ];
    let mut skipped: HashSet<(String, usize)> = HashSet::new();
    for &(area_id, _) in CAS_AREAS {
        for d in 0..days.saturating_sub(1) {
            if rng.next_f64() < 0.03 {
                skipped.insert((area_id.to_string(), d));
            }
        }
    }
    skipped.insert(("jetty-process".to_string(), days - 1));
    skipped.insert(("raw-silo-talavera".to_string(), days - 1));

    let mut profile: HashMap<String, (f64, i64, bool)> = HashMap::new();
    for (i, u) in units.iter().enumerate() {
        profile.insert(
            u.id.clone(),
            (
                rng.between(-4.0, 4.0),
                rng.between(8000.0, 42000.0).round() as i64,
                u.kind == "compressor" && i % 4 == 3,
            ),
        );
    }

    let mut sessions_count = 0usize;
    let mut readings_count = 0usize;

    for (day, &date) in dates.iter().enumerate() {
        let season = ((2.0 * std::f64::consts::PI * (day as f64)) / 365.0).sin() * 3.0;
        for (area_idx, &(area_id, has_line)) in CAS_AREAS.iter().enumerate() {
            if skipped.contains(&(area_id.to_string(), day)) {
                continue;
            }
            let sid = Uuid::new_v4().to_string();
            let at = at_wib(
                date,
                8,
                (area_idx as u32) * 5 + (rng.next_f64() * 5.0) as u32,
            );
            let owner = inspectors[area_idx % inspectors.len()];
            let owner_id = inspector_id(owner);
            sqlx::query(
                "INSERT INTO cas_sessions \
                 (id, area_id, business_date, status, owner_id, owner_name, current_revision, version, created_at, updated_at, submitted_at) \
                 VALUES ($1,$2,$3,'submitted',$4,$5,1,1,$6,$6,$6)",
            )
            .bind(&sid)
            .bind(area_id)
            .bind(date)
            .bind(&owner_id)
            .bind(owner)
            .bind(at)
            .execute(pool)
            .await
            .map_err(|_| "Gagal menyisipkan cas_sessions.".to_string())?;
            sessions_count += 1;

            let (raw_mill, cooling_tower, flow) = if has_line {
                (
                    Some(if rng.next_f64() < 0.9 { "run" } else { "stop" }),
                    Some(if rng.next_f64() < 0.95 { "run" } else { "stop" }),
                    dec1(rng.between(820.0, 1180.0)),
                )
            } else {
                (None, None, None)
            };
            sqlx::query(
                "INSERT INTO cas_session_revisions \
                 (id, session_id, revision, measured_at, submitted_at, submitted_by_id, submitted_by_name, raw_mill, cooling_tower, flow, reason) \
                 VALUES ($1,$2,1,$3,$3,$4,$5,$6,$7,$8,NULL)",
            )
            .bind(Uuid::new_v4().to_string())
            .bind(&sid)
            .bind(at)
            .bind(&owner_id)
            .bind(owner)
            .bind(raw_mill)
            .bind(cooling_tower)
            .bind(flow)
            .execute(pool)
            .await
            .map_err(|_| "Gagal menyisipkan cas_session_revisions.".to_string())?;

            for u in units.iter().filter(|u| u.area_id == area_id) {
                let p = profile.get_mut(&u.id).unwrap();
                let (status, pressure, elem, out_c, rh, pdp, in_c, dr_out, cond) =
                    match u.kind.as_str() {
                        "vessel" => {
                            let min_bar = if area_id.ends_with("non-process") {
                                8.5
                            } else {
                                6.5
                            };
                            let bar = min_bar + 0.6 + p.0 / 10.0 + rng.noise(0.25);
                            (None, dec1(bar), None, None, None, None, None, None, None)
                        }
                        "compressor" => {
                            let roll = rng.next_f64();
                            let st = if p.2 {
                                if roll < 0.7 { "standby" } else { "load" }
                            } else if roll < 0.8 {
                                "load"
                            } else if roll < 0.93 {
                                "unload"
                            } else {
                                "standby"
                            };
                            if st != "standby" {
                                p.1 += if st == "load" {
                                    rng.between(21.0, 24.0).round() as i64
                                } else {
                                    24
                                };
                            }
                            let base = if st == "unload" { 72.0 } else { 87.0 };
                            let output = if st == "standby" {
                                None
                            } else {
                                Some(base + p.0 + season + rng.noise(2.0))
                            };
                            (
                                Some(st),
                                None,
                                output.and_then(|o| dec1(o + 6.0 + rng.noise(1.5))),
                                output.and_then(dec1),
                                Some(Decimal::from(p.1)),
                                None,
                                None,
                                None,
                                Some(if st == "standby" {
                                    "na"
                                } else if rng.next_f64() < 0.015 {
                                    "abnormal"
                                } else {
                                    "normal"
                                }),
                            )
                        }
                        _ => {
                            let st = if rng.next_f64() < 0.85 {
                                "load"
                            } else {
                                "no-load"
                            };
                            (
                                Some(st),
                                None,
                                None,
                                None,
                                None,
                                dec1(3.5 + p.0 / 3.0 + rng.noise(1.0)),
                                dec1(38.0 + season + p.0 / 2.0 + rng.noise(1.5)),
                                dec1(35.0 + season + p.0 / 2.0 + rng.noise(1.5)),
                                Some(if rng.next_f64() < 0.015 {
                                    "abnormal"
                                } else {
                                    "normal"
                                }),
                            )
                        }
                    };

                sqlx::query(
                    "INSERT INTO cas_readings \
                     (id, session_id, revision, equipment_id, kind, status, pressure_bar, element_outlet_c, \
                      output_c, running_hours, pdp_c, inlet_c, outlet_c, condensate, remarks, breakdown_id, measured_at) \
                     VALUES ($1,$2,1,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NULL,NULL,$14)",
                )
                .bind(Uuid::new_v4().to_string())
                .bind(&sid)
                .bind(&u.id)
                .bind(&u.kind)
                .bind(status)
                .bind(pressure)
                .bind(elem)
                .bind(out_c)
                .bind(rh)
                .bind(pdp)
                .bind(in_c)
                .bind(dr_out)
                .bind(cond)
                .bind(at)
                .execute(pool)
                .await
                .map_err(|_| "Gagal menyisipkan cas_readings.".to_string())?;
                readings_count += 1;
            }
        }
    }

    Ok(json!({
        "event": "cas.dev_seeded",
        "days": days,
        "sessions": sessions_count,
        "readings": readings_count,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dev_seed_cas_refuses_non_dev_database_url() {
        assert!(
            check_dev_seed_allowed("postgresql://u:p@postgres:5432/plant_compressed_air", false)
                .is_err()
        );
        assert!(
            check_dev_seed_allowed(
                "postgresql://u:p@127.0.0.1:14306/plant_compressed_air",
                false
            )
            .is_ok()
        );
        assert!(
            check_dev_seed_allowed("postgresql://u:p@postgres:5432/plant_compressed_air", true)
                .is_ok()
        );
    }
}
