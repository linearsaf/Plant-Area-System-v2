pub mod excel;
pub mod health;

use axum::{Router, middleware};
use tower_http::trace::TraceLayer;

use plant_common::middleware::request_id::request_id_middleware;

use crate::state::AppState;

pub fn router(state: AppState) -> Router {
    Router::new()
        .merge(health::router())
        .merge(excel::router(state.clone()))
        .with_state(state)
        .layer(TraceLayer::new_for_http())
        .layer(middleware::from_fn(request_id_middleware))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Arc;

    use axum::body::Body;
    use axum::http::{Request, StatusCode, header};
    use http_body_util::BodyExt;
    use serde_json::json;
    use tokio::sync::Semaphore;
    use tower::ServiceExt;

    use plant_common::middleware::request_id::REQUEST_ID_HEADER;
    use plant_common::middleware::service_token::TOKEN_HEADER;
    use plant_common::models::{ErrorResponse, HealthResponse};

    use crate::config::Config;
    use crate::models::excel::ParseExcelResponse;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef";

    fn test_app(overrides: &[(&str, &str)]) -> (Router, AppState) {
        let mut pairs = HashMap::new();
        pairs.insert("SERVICE_TOKEN".to_string(), TOKEN.to_string());
        for (k, v) in overrides {
            pairs.insert((*k).to_string(), (*v).to_string());
        }
        let config = Config::from_lookup(|k| pairs.get(k).cloned()).unwrap();
        let state = AppState {
            excel_slots: Arc::new(Semaphore::new(config.excel_concurrency)),
            config: Arc::new(config),
        };
        (router(state.clone()), state)
    }

    #[tokio::test]
    async fn health_and_service_token_guards_work() {
        let (app, _) = test_app(&[]);

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/health/ready")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let body: HealthResponse =
            serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(body.ok);

        let res = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/excel/parse")
                    .body(Body::from(b"PK\x03\x04".to_vec()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn export_then_parse_roundtrip_enforces_limits_and_request_id() {
        let (app, state) = test_app(&[
            ("MAX_PARSE_BYTES", "16384"),
            ("EXCEL_CONCURRENCY", "1"),
            ("EXCEL_QUEUE_TIMEOUT_MS", "80"),
        ]);

        let export_body = json!({
            "sheets": [
                {
                    "name": "Data",
                    "headers": ["Date", "Kompresor", "Catatan"],
                    "widths": [11, 12, 30],
                    "stickyRows": 1,
                    "rows": [
                        [
                            { "t": "date", "v": "2026-11-03" },
                            { "t": "string", "v": "D31-CX1" },
                            { "t": "string", "v": "=CMD('x')" }
                        ]
                    ]
                },
                {
                    "name": "Info",
                    "headers": [],
                    "widths": [18, 100],
                    "stickyRows": 0,
                    "rows": [
                        [
                            { "t": "boldString", "v": "Sumber" },
                            { "t": "string", "v": "TQ-CMMS" }
                        ]
                    ]
                }
            ]
        });

        // 1. Export produces binary XLSX.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/excel/compressed-air/export")
                    .header(TOKEN_HEADER, TOKEN)
                    .header(REQUEST_ID_HEADER, "cas-exp-1")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(export_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.headers().get(REQUEST_ID_HEADER).unwrap(), "cas-exp-1");
        let xlsx_bytes = res.into_body().collect().await.unwrap().to_bytes();
        assert!(xlsx_bytes.starts_with(b"PK\x03\x04"));

        // 2. Parse decodes the XLSX back into structured rows.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/excel/parse")
                    .header(TOKEN_HEADER, TOKEN)
                    .header(REQUEST_ID_HEADER, "cas-prs-1")
                    .header(
                        header::CONTENT_TYPE,
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    )
                    .body(Body::from(xlsx_bytes.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.headers().get(REQUEST_ID_HEADER).unwrap(), "cas-prs-1");
        let parsed: ParseExcelResponse =
            serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(parsed.sheet_name, "Data");
        assert_eq!(parsed.row_count, 1);
        assert_eq!(parsed.rows[0], vec!["03/11/2026", "D31-CX1", "=CMD('x')"]);

        // 3. Oversized payload -> 413 PAYLOAD_TOO_LARGE.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/excel/parse")
                    .header(TOKEN_HEADER, TOKEN)
                    .body(Body::from(vec![0u8; 20_000]))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::PAYLOAD_TOO_LARGE);

        // 4. Held semaphore -> 503 WORKER_BUSY.
        let held = state.excel_slots.clone().acquire_owned().await.unwrap();
        let res = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/excel/parse")
                    .header(TOKEN_HEADER, TOKEN)
                    .body(Body::from(xlsx_bytes))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE);
        let err: ErrorResponse =
            serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(err.code, "WORKER_BUSY");
        drop(held);
    }
}
