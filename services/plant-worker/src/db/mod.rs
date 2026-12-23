// Optional, lazy PostgreSQL pools matching packages/server/src/postgres.ts guardrails.
pub mod bag_filter;
pub mod compressed_air;

use std::time::Duration;

use plant_common::pg::{build_lazy_pool, ping_pool};
use sqlx::PgPool;

use crate::config::Config;

#[derive(Clone, Default)]
pub struct DbPools {
    pub auth: Option<PgPool>,
    pub drawings: Option<PgPool>,
    pub consumables: Option<PgPool>,
    pub compressed_air: Option<PgPool>,
    pub bag_filter: Option<PgPool>,
}

impl DbPools {
    pub fn from_config(config: &Config) -> Result<Self, String> {
        let auth = config
            .auth_database_url
            .as_deref()
            .map(|url| {
                build_lazy_pool(
                    url,
                    "AUTH_DATABASE_URL",
                    config.pg_auth_pool_max_connections,
                )
            })
            .transpose()?;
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
            auth,
            drawings,
            consumables,
            compressed_air,
            bag_filter,
        })
    }

    pub async fn check_ready(&self, timeout: Duration) -> Result<(), &'static str> {
        if let Some(pool) = &self.auth
            && !ping_pool(pool, timeout).await
        {
            return Err("AUTH_DATABASE_URL belum siap");
        }
        if let Some(pool) = &self.drawings
            && !ping_pool(pool, timeout).await
        {
            return Err("DRAWINGS_DATABASE_URL belum siap");
        }
        if let Some(pool) = &self.consumables
            && !ping_pool(pool, timeout).await
        {
            return Err("CONSUMABLES_DATABASE_URL belum siap");
        }
        if let Some(pool) = &self.compressed_air
            && !ping_pool(pool, timeout).await
        {
            return Err("COMPRESSED_AIR_DATABASE_URL belum siap");
        }
        if let Some(pool) = &self.bag_filter
            && !ping_pool(pool, timeout).await
        {
            return Err("BAG_FILTER_DATABASE_URL belum siap");
        }
        Ok(())
    }

    pub async fn close(&self) {
        if let Some(pool) = &self.auth {
            pool.close().await;
        }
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
