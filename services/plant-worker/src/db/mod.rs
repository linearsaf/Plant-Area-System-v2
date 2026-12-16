// Optional, lazy PostgreSQL pools matching packages/server/src/postgres.ts guardrails.
pub mod bag_filter;
pub mod compressed_air;

use std::str::FromStr;
use std::time::Duration;

use sqlx::PgPool;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};

use crate::config::Config;

#[derive(Clone, Default)]
pub struct DbPools {
    pub drawings: Option<PgPool>,
    pub consumables: Option<PgPool>,
    pub compressed_air: Option<PgPool>,
    pub bag_filter: Option<PgPool>,
}

impl DbPools {
    pub fn from_config(config: &Config) -> Result<Self, String> {
        let drawings = config
            .drawings_database_url
            .as_deref()
            .map(|url| {
                build_lazy_pool(url, "DRAWINGS_DATABASE_URL", config.pg_pool_max_connections)
            })
            .transpose()?;
        let consumables = config
            .consumables_database_url
            .as_deref()
            .map(|url| {
                build_lazy_pool(
                    url,
                    "CONSUMABLES_DATABASE_URL",
                    config.pg_pool_max_connections,
                )
            })
            .transpose()?;
        let compressed_air = config
            .compressed_air_database_url
            .as_deref()
            .map(|url| {
                build_lazy_pool(
                    url,
                    "COMPRESSED_AIR_DATABASE_URL",
                    config.pg_pool_max_connections,
                )
            })
            .transpose()?;
        let bag_filter = config
            .bag_filter_database_url
            .as_deref()
            .map(|url| {
                build_lazy_pool(
                    url,
                    "BAG_FILTER_DATABASE_URL",
                    config.pg_pool_max_connections,
                )
            })
            .transpose()?;
        Ok(Self {
            drawings,
            consumables,
            compressed_air,
            bag_filter,
        })
    }

    pub async fn check_ready(&self, timeout: Duration) -> Result<(), &'static str> {
        if let Some(pool) = &self.drawings {
            ping_pool(pool, timeout)
                .await
                .map_err(|_| "DRAWINGS_DATABASE_URL belum siap")?;
        }
        if let Some(pool) = &self.consumables {
            ping_pool(pool, timeout)
                .await
                .map_err(|_| "CONSUMABLES_DATABASE_URL belum siap")?;
        }
        if let Some(pool) = &self.compressed_air {
            ping_pool(pool, timeout)
                .await
                .map_err(|_| "COMPRESSED_AIR_DATABASE_URL belum siap")?;
        }
        if let Some(pool) = &self.bag_filter {
            ping_pool(pool, timeout)
                .await
                .map_err(|_| "BAG_FILTER_DATABASE_URL belum siap")?;
        }
        Ok(())
    }

    pub async fn close(&self) {
        if let Some(pool) = &self.drawings {
            pool.close().await;
        }
        if let Some(pool) = &self.consumables {
            pool.close().await;
        }
        if let Some(pool) = &self.compressed_air {
            pool.close().await;
        }
        if let Some(pool) = &self.bag_filter {
            pool.close().await;
        }
    }
}

fn build_lazy_pool(url: &str, var_name: &str, max_connections: u32) -> Result<PgPool, String> {
    let opts = PgConnectOptions::from_str(url)
        .map_err(|_| format!("{var_name} bukan connection string PostgreSQL yang valid."))?
        .application_name("plant-worker")
        .options([
            ("timezone", "UTC"),
            ("statement_timeout", "30000"),
            ("idle_in_transaction_session_timeout", "60000"),
        ]);
    Ok(PgPoolOptions::new()
        .max_connections(max_connections)
        .min_connections(0)
        .acquire_timeout(Duration::from_secs(10))
        .idle_timeout(Some(Duration::from_secs(60)))
        .connect_lazy_with(opts))
}

async fn ping_pool(pool: &PgPool, timeout: Duration) -> Result<(), ()> {
    match tokio::time::timeout(
        timeout,
        sqlx::query_scalar::<_, i32>("SELECT 1").fetch_one(pool),
    )
    .await
    {
        Ok(Ok(1)) => Ok(()),
        _ => Err(()),
    }
}
