pub mod bag_filter;
pub mod compressed_air;
pub mod excel;
pub mod health;
pub mod jobs;
pub mod pdf;

use axum::{Router, middleware};
use tower_http::trace::TraceLayer;

use plant_common::middleware::request_id::request_id_middleware;

use crate::state::AppState;

pub fn router(state: AppState) -> Router {
    Router::new()
        .merge(health::router())
        .merge(bag_filter::router(state.clone()))
        .merge(compressed_air::router(state.clone()))
        .merge(excel::router(state.clone()))
        .merge(jobs::router(state.clone()))
        .merge(pdf::router(state.clone()))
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
    use crate::db::DbPools;
    use crate::models::excel::ParseExcelResponse;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef";

    fn test_app(overrides: &[(&str, &str)]) -> (Router, AppState) {
        let mut pairs = HashMap::new();
        pairs.insert("SERVICE_TOKEN".to_string(), TOKEN.to_string());
        for (k, v) in overrides {
            pairs.insert((*k).to_string(), (*v).to_string());
        }
        let config = Config::from_lookup(|k| pairs.get(k).cloned()).unwrap();
        let db = Arc::new(DbPools::from_config(&config).unwrap());
        let state = AppState {
            db,
            http: reqwest::Client::new(),
            excel_slots: Arc::new(Semaphore::new(config.excel_concurrency)),
            pdf_slots: Arc::new(Semaphore::new(config.pdf_report_concurrency)),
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

    #[tokio::test]
    async fn consumables_pdf_route_enforces_auth_limits_busy_and_renders_when_typst_present() {
        let (app, state) = test_app(&[
            ("MAX_PDF_REPORT_JSON_BYTES", "4096"),
            ("PDF_REPORT_CONCURRENCY", "1"),
            ("PDF_REPORT_QUEUE_TIMEOUT_MS", "80"),
        ]);

        let valid_body = json!({
            "document": {
                "number": "R22-CO-2026-000123",
                "type": "consume",
                "createdAt": "2026-11-03T01:30:00.000Z",
                "hecOrLocation": "452-BU1",
                "wo": "WO-100",
                "note": "Normal #test [markup]",
                "requesterName": "Budi",
                "requesterNik": "1010",
                "actorName": "Kasir",
                "channel": "cashier"
            },
            "lines": [
                {
                    "lineNo": 1,
                    "mmid": "10001234",
                    "primaryName": "Filter Bag",
                    "description": "FILTER BAG NOMEX",
                    "quantityDisplay": "4",
                    "unit": "PCS"
                }
            ]
        });

        // 1. Missing token -> 401.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/pdf/consumables/document")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(valid_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

        // 2. Oversized body -> 413 PAYLOAD_TOO_LARGE.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/pdf/consumables/document")
                    .header(TOKEN_HEADER, TOKEN)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(vec![b' '; 5000]))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::PAYLOAD_TOO_LARGE);

        // 3. Unknown field (e.g. locationId) -> 400 BAD_REQUEST.
        let bad_body = json!({
            "document": {
                "number": "R22-CO-2026-000123",
                "type": "consume",
                "createdAt": "2026-11-03T01:30:00.000Z",
                "requesterName": "Budi",
                "actorName": "Kasir",
                "channel": "self",
                "locationId": "leak"
            },
            "lines": [{
                "lineNo": 1,
                "mmid": "1001",
                "primaryName": "Filter",
                "quantityDisplay": "1",
                "unit": "PCS"
            }]
        });
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/pdf/consumables/document")
                    .header(TOKEN_HEADER, TOKEN)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(bad_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);

        // 4. Held semaphore -> 503 WORKER_BUSY.
        let held = state.pdf_slots.clone().acquire_owned().await.unwrap();
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/pdf/consumables/document")
                    .header(TOKEN_HEADER, TOKEN)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(valid_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE);
        let err: ErrorResponse =
            serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(err.code, "WORKER_BUSY");
        drop(held);

        // 5. Real Typst compile when typst binary is installed (enforced inside Docker builder/runtime).
        let typst_available = std::process::Command::new("typst")
            .arg("--version")
            .output()
            .is_ok_and(|o| o.status.success());
        if typst_available || std::env::var("REQUIRE_TYPST_TEST").as_deref() == Ok("1") {
            let res = app
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/internal/pdf/consumables/document")
                        .header(TOKEN_HEADER, TOKEN)
                        .header(REQUEST_ID_HEADER, "r22-pdf-01")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(valid_body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::OK);
            assert_eq!(res.headers().get(REQUEST_ID_HEADER).unwrap(), "r22-pdf-01");
            assert_eq!(
                res.headers().get(header::CONTENT_TYPE).unwrap(),
                "application/pdf"
            );
            assert_eq!(
                res.headers().get(header::CONTENT_DISPOSITION).unwrap(),
                "attachment; filename=\"R22-CO-2026-000123.pdf\""
            );
            let bytes = res.into_body().collect().await.unwrap().to_bytes();
            assert!(bytes.starts_with(b"%PDF-"));
        }
    }

    #[tokio::test]
    async fn preview_warm_route_enforces_auth_validation_and_stateless_unavailable() {
        let (app, _) = test_app(&[]);

        let unauth = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/jobs/preview-warm")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "sha256": "a".repeat(64),
                            "storageKey": "files/2026/01234567-89ab-cdef-0123-456789abcdef.pdf"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

        let bad_sha = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/jobs/preview-warm")
                    .header(TOKEN_HEADER, TOKEN)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "sha256": "bad",
                            "storageKey": "files/2026/01234567-89ab-cdef-0123-456789abcdef.pdf"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_sha.status(), StatusCode::BAD_REQUEST);

        let traversal = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/jobs/preview-warm")
                    .header(TOKEN_HEADER, TOKEN)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "sha256": "a".repeat(64),
                            "storageKey": "../secret.pdf"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(traversal.status(), StatusCode::BAD_REQUEST);

        // Without DRAWINGS_DATABASE_URL, stateless worker returns 503 WARMER_UNAVAILABLE so Node falls back.
        let stateless = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/jobs/preview-warm")
                    .header(TOKEN_HEADER, TOKEN)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "sha256": "a".repeat(64),
                            "storageKey": "files/2026/01234567-89ab-cdef-0123-456789abcdef.pdf"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(stateless.status(), StatusCode::SERVICE_UNAVAILABLE);
        let err: ErrorResponse =
            serde_json::from_slice(&stateless.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(err.code, "WARMER_UNAVAILABLE");
    }

    #[tokio::test]
    async fn compressed_air_routes_enforce_auth_and_return_503_when_stateless() {
        let (app, _) = test_app(&[]);

        // Without COMPRESSED_AIR_DATABASE_URL, /health/ready still answers 200 OK.
        let health_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/health/ready")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(health_res.status(), StatusCode::OK);

        // Missing token -> 401.
        let unauth = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/compressed-air/trends")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

        // With valid token and stateless mode, all 3 direct DB routes return 503 CAS_DB_UNAVAILABLE.
        for (uri, payload) in [
            (
                "/internal/compressed-air/trends",
                json!({
                    "metric": "output_c",
                    "scope": "plant",
                    "from": "2026-12-01",
                    "to": "2026-12-02",
                    "allowedAreas": ["rmk1-process"]
                }),
            ),
            (
                "/internal/compressed-air/pressure-margins",
                json!({
                    "from": "2026-12-01",
                    "to": "2026-12-02",
                    "allowedAreas": ["rmk1-process"]
                }),
            ),
            (
                "/internal/compressed-air/export",
                json!({
                    "kind": "inspections",
                    "from": "2026-12-01",
                    "to": "2026-12-02",
                    "allowedAreas": ["rmk1-process"],
                    "actorName": "Budi",
                    "filterSummary": ""
                }),
            ),
        ] {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(uri)
                        .header(TOKEN_HEADER, TOKEN)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE, "{uri}");
            let err: ErrorResponse =
                serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(err.code, "CAS_DB_UNAVAILABLE", "{uri}");
        }
    }

    #[tokio::test]
    async fn bag_filter_routes_enforce_auth_and_return_503_when_stateless() {
        let (app, _state) = test_app(&[]);

        let ready = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/health/ready")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ready.status(), StatusCode::OK);

        let unauth = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/bag-filter/snapshot")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "code": "561-BF1" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

        for (uri, payload) in [
            (
                "/internal/bag-filter/snapshot",
                json!({ "code": "561-BF1" }),
            ),
            (
                "/internal/bag-filter/dashboard",
                json!({ "codes": ["561-BF1"], "year": 2026 }),
            ),
            (
                "/internal/bag-filter/portal-summary",
                json!({ "codes": ["561-BF1"], "readOnly": false }),
            ),
        ] {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(uri)
                        .header(TOKEN_HEADER, TOKEN)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE, "{uri}");
            let err: ErrorResponse =
                serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(err.code, "BAG_DB_UNAVAILABLE", "{uri}");
        }
    }
}
