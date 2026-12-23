use std::str::FromStr;
use std::time::Duration;

use sqlx::PgPool;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};

/// Builds a bounded lazy PostgreSQL pool with the exact session guardrails used across TQ-CMMS:
/// `timezone=UTC`, `statement_timeout=30000`, `idle_in_transaction_session_timeout=60000`,
/// and `application_name=plant-worker`.
pub fn build_lazy_pool(url: &str, var_name: &str, max_connections: u32) -> Result<PgPool, String> {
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

pub async fn ping_pool(pool: &PgPool, timeout: Duration) -> bool {
    matches!(
        tokio::time::timeout(
            timeout,
            sqlx::query_scalar::<_, i32>("SELECT 1").fetch_one(pool),
        )
        .await,
        Ok(Ok(1))
    )
}
