pub mod admin_search;
pub mod auth;
pub mod bag_filter;
pub mod compressed_air;
pub mod direct;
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
        .merge(auth::router(state.clone()))
        .merge(admin_search::router())
        .merge(direct::router())
        .merge(direct::internal_drawings_router(state.clone()))
        .merge(bag_filter::router(state.clone()))
        .merge(compressed_air::router(state.clone()))
        .merge(excel::router(state.clone()))
        .merge(jobs::router(state.clone()))
        .merge(pdf::router(state.clone()))
        .fallback(|| async {
            plant_common::errors::AppError::not_found("Endpoint tidak ditemukan.")
        })
        .with_state(state)
        .layer(TraceLayer::new_for_http())
        .layer(middleware::from_fn(request_id_middleware))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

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
    use crate::services::global_search::SearchCircuitBreaker;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef";

    fn test_app(overrides: &[(&str, &str)]) -> (Router, AppState) {
        let mut pairs = HashMap::new();
        pairs.insert("SERVICE_TOKEN".to_string(), TOKEN.to_string());
        for (k, v) in overrides {
            pairs.insert((*k).to_string(), (*v).to_string());
        }
        let config = Config::from_lookup(|k| pairs.get(k).cloned()).unwrap();
        let db = Arc::new(DbPools::from_config(&config).unwrap());
        let http = reqwest::Client::new();
        let drawings_renderer = plant_drawings::renderer_client::RendererClient::new(
            http.clone(),
            config.drawings_renderer_url.clone(),
            config.service_token.clone(),
            config.drawings_rust_direct_storage,
        );
        let state = AppState {
            db,
            http,
            drawings_storage: None,
            drawings_renderer,
            auth_hash_slots: Arc::new(Semaphore::new(config.auth_hash_concurrency)),
            excel_slots: Arc::new(Semaphore::new(config.excel_concurrency)),
            pdf_slots: Arc::new(Semaphore::new(config.pdf_report_concurrency)),
            search_breaker: Arc::new(Mutex::new(SearchCircuitBreaker::new(
                3,
                Duration::from_secs(15),
            ))),
            config: Arc::new(config),
        };
        (router(state.clone()), state)
    }

    #[tokio::test]
    async fn health_and_service_token_guards_work() {
        let (app, _) = test_app(&[]);

        for uri in ["/health/ready", "/auth/health/ready"] {
            let res = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::OK, "{uri}");
            let body: HealthResponse =
                serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert!(body.ok, "{uri}");
        }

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
    async fn excel_export_and_parse_enforce_limits_and_request_id() {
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

        // 2. Oversized payload -> 413 PAYLOAD_TOO_LARGE.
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

        // 3. Held semaphore -> 503 WORKER_BUSY.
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

    async fn spawn_mock_auth_and_meili() -> (String, String, tokio::task::JoinHandle<()>) {
        use axum::{Json, routing::get, routing::post};

        let mock_auth = Router::new().route(
            "/auth/internal/session",
            get(|headers: axum::http::HeaderMap| async move {
                let tok = headers
                    .get(TOKEN_HEADER)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");
                if tok != TOKEN {
                    return (
                        StatusCode::FORBIDDEN,
                        Json(json!({ "error": "Akses internal ditolak." })),
                    );
                }
                let cookie = headers
                    .get(header::COOKIE)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");
                if cookie == "sid=temporary" {
                    (
                        StatusCode::FORBIDDEN,
                        Json(json!({ "error": "Ganti password sementara.", "code": "PASSWORD_CHANGE_REQUIRED" })),
                    )
                } else if cookie == "sid=no-grants" {
                    (
                        StatusCode::OK,
                        Json(json!({
                            "identity": {
                                "id": "u-no-grant",
                                "name": "No Grant",
                                "email": "no-grant@example.test",
                                "position": "",
                                "portalAdmin": false,
                                "mustChangePassword": false,
                                "grants": []
                            }
                        })),
                    )
                } else if cookie.contains("sid=yolo") {
                    (
                        StatusCode::OK,
                        Json(json!({
                            "identity": {
                                "id": "u-yolo-1",
                                "name": "Yolo Dev",
                                "email": "yolo@example.test",
                                "position": "Developer",
                                "portalAdmin": true,
                                "mustChangePassword": false,
                                "yoloAdmin": true,
                                "grants": [
                                    { "appId": "bag-filter", "role": "admin", "equipment": ["561-BF1"] },
                                    { "appId": "compressed-air", "role": "admin", "areas": "all" },
                                    { "appId": "consumables", "role": "admin" },
                                    { "appId": "drawings", "role": "admin" }
                                ]
                            }
                        })),
                    )
                } else if cookie.contains("sid=admin") {
                    (
                        StatusCode::OK,
                        Json(json!({
                            "identity": {
                                "id": "u-admin-1",
                                "name": "Admin User",
                                "email": "admin@example.test",
                                "position": "Admin",
                                "portalAdmin": true,
                                "mustChangePassword": false,
                                "grants": [
                                    { "appId": "bag-filter", "role": "admin", "equipment": ["561-BF1"] },
                                    { "appId": "compressed-air", "role": "admin", "areas": "all" },
                                    { "appId": "consumables", "role": "admin" },
                                    { "appId": "drawings", "role": "admin" }
                                ]
                            }
                        })),
                    )
                } else if cookie.contains("sid=valid") {
                    (
                        StatusCode::OK,
                        Json(json!({
                            "identity": {
                                "id": "u-dev-1",
                                "name": "Dev User",
                                "email": "developer@example.test",
                                "position": "Dev",
                                "portalAdmin": false,
                                "mustChangePassword": false,
                                "grants": [
                                    { "appId": "bag-filter", "role": "viewer", "equipment": ["561-BF1"] },
                                    { "appId": "compressed-air", "role": "viewer", "areas": ["rmk1-process"] },
                                    { "appId": "consumables", "role": "operator" },
                                    { "appId": "drawings", "role": "viewer" }
                                ]
                            }
                        })),
                    )
                } else {
                    (
                        StatusCode::UNAUTHORIZED,
                        Json(json!({ "error": "Silakan login.", "code": "UNAUTHENTICATED" })),
                    )
                }
            }),
        );

        let mock_meili = Router::new().route(
            "/multi-search",
            post(|Json(body): Json<serde_json::Value>| async move {
                let results: Vec<_> = body["queries"].as_array().unwrap().iter().map(|query| {
                    let index = query["indexUid"].as_str().unwrap();
                    let (hits, total) = match index {
                        "consumables_materials" => (json!([{ "id": "m-1", "mmid": "1001" }]), 12),
                        "consumables_documents" => (json!([]), 0),
                        "drawings" => (json!([{ "id": "d-1", "number": "", "title": "", "otherHacs": null }]), 1),
                        "drawings_requests" => (json!([{ "id": "r-1", "number": "DRQ-2026-000001" }]), 1),
                        _ => panic!("unexpected search index {index}"),
                    };
                    json!({ "indexUid": index, "hits": hits, "estimatedTotalHits": total })
                }).collect();
                Json(json!({ "results": results }))
            }),
        );

        let auth_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let auth_addr = auth_listener.local_addr().unwrap();
        let meili_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let meili_addr = meili_listener.local_addr().unwrap();

        let h = tokio::spawn(async move {
            tokio::select! {
                _ = axum::serve(auth_listener, mock_auth) => {},
                _ = axum::serve(meili_listener, mock_meili) => {},
            }
        });
        (
            format!("http://{auth_addr}"),
            format!("http://{meili_addr}"),
            h,
        )
    }

    #[tokio::test]
    async fn cas_exports_reject_busy_requests_before_querying_postgres() {
        let (auth_url, _, handle) = spawn_mock_auth_and_meili().await;
        let (app, state) = test_app(&[
            ("AUTH_INTERNAL_URL", &auth_url),
            (
                "COMPRESSED_AIR_DATABASE_URL",
                "postgres://test:test@127.0.0.1/plant_compressed_air",
            ),
            ("EXCEL_CONCURRENCY", "1"),
            ("EXCEL_QUEUE_TIMEOUT_MS", "50"),
        ]);
        // The lazy pool has opened no connections. Once closed, any query fails immediately.
        state.db.compressed_air.as_ref().unwrap().close().await;
        let _held = state.excel_slots.clone().acquire_owned().await.unwrap();
        let internal = Request::builder()
            .method("POST")
            .uri("/internal/compressed-air/export")
            .header(TOKEN_HEADER, TOKEN)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "kind": "inspections",
                    "from": "2026-01-01",
                    "to": "2026-01-02",
                    "allowedAreas": ["rmk1-process"],
                    "actorName": "Budi",
                    "filterSummary": "",
                })
                .to_string(),
            ))
            .unwrap();
        let direct = Request::builder()
            .uri("/compressed-air/api/export/inspections")
            .header(header::COOKIE, "sid=valid")
            .body(Body::empty())
            .unwrap();
        for request in [internal, direct] {
            let response = app.clone().oneshot(request).await.unwrap();
            assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
            let error: ErrorResponse =
                serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(error.code, "WORKER_BUSY");
        }
        handle.abort();
    }

    #[tokio::test]
    async fn gateway_direct_reads_enforce_session_and_domain_grants() {
        let (auth_url, _, handle) = spawn_mock_auth_and_meili().await;
        let (app, _) = test_app(&[("AUTH_INTERNAL_URL", &auth_url)]);
        for path in [
            "/bag-filter/api/dashboard",
            "/consumables/api/inventory",
            "/api/search?q=fan",
        ] {
            let cases = [
                ("", StatusCode::UNAUTHORIZED),
                ("sid=temporary", StatusCode::UNAUTHORIZED),
                (
                    "sid=no-grants",
                    if path.starts_with("/api/search") {
                        StatusCode::OK
                    } else {
                        StatusCode::FORBIDDEN
                    },
                ),
            ];
            for (cookie, status) in cases {
                let response = app
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(path)
                            .header(header::COOKIE, cookie)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(response.status(), status, "{path} with {cookie}");
                if cookie == "sid=temporary" {
                    let error: ErrorResponse = serde_json::from_slice(
                        &response.into_body().collect().await.unwrap().to_bytes(),
                    )
                    .unwrap();
                    assert_eq!(error.code, "PASSWORD_CHANGE_REQUIRED");
                }
            }
        }
        handle.abort();
    }

    #[tokio::test]
    async fn global_search_limits_the_wait_for_drawing_permissions() {
        let (auth_url, meili_url, handle) = spawn_mock_auth_and_meili().await;
        // Accepting TCP connections without completing a database handshake
        // keeps the pool acquisition pending past the search deadline.
        let stalled_db = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let drawings_url = format!(
            "postgres://test:test@{}/plant_drawings?sslmode=disable",
            stalled_db.local_addr().unwrap(),
        );
        let (app, _) = test_app(&[
            ("AUTH_INTERNAL_URL", &auth_url),
            ("MEILISEARCH_URL", &meili_url),
            ("DRAWINGS_DATABASE_URL", &drawings_url),
        ]);
        for suffix in ["", "&scope=drawing", "&scope=request"] {
            let request = Request::builder()
                .uri(format!("/api/search?q=fan{suffix}"))
                .header(header::COOKIE, "sid=valid")
                .body(Body::empty())
                .unwrap();
            let response =
                tokio::time::timeout(Duration::from_secs(2), app.clone().oneshot(request))
                    .await
                    .expect("search should finish before the database pool timeout")
                    .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let body: serde_json::Value =
                serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            if suffix.is_empty() {
                assert_eq!(body["drawingsUnavailable"], true);
                assert_eq!(body["materials"][0]["id"], "m-1");
                assert_eq!(body["drawings"], json!([]));
                assert_eq!(body["requests"], json!([]));
                assert_eq!(body["totals"]["drawings"], 0);
                assert_eq!(body["totals"]["requests"], 0);
            } else {
                assert_eq!(body, json!({ "engine": "fallback" }));
            }
        }
        handle.abort();
    }

    #[tokio::test]
    async fn direct_routes_require_auth_and_search_omits_unverified_drawings() {
        let (auth_url, meili_url, handle) = spawn_mock_auth_and_meili().await;
        let (app, _) = test_app(&[
            ("AUTH_INTERNAL_URL", &auth_url),
            ("MEILISEARCH_URL", &meili_url),
        ]);

        // Unauthenticated session -> 401
        let unauth = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/search?q=fan")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

        // Indexed drawing hits cannot be served without the current permissions in PostgreSQL.
        let search_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/search?q=fan")
                    .header(header::COOKIE, "sid=valid")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(search_res.status(), StatusCode::OK);
        assert_eq!(
            search_res
                .headers()
                .get("x-plant-served-by")
                .and_then(|v| v.to_str().ok()),
            Some("plant-worker")
        );
        let search_json: serde_json::Value =
            serde_json::from_slice(&search_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(search_json["engine"], "meilisearch");
        assert_eq!(search_json["drawingsUnavailable"], true);
        assert_eq!(search_json["drawings"], json!([]));
        assert_eq!(search_json["requests"], json!([]));
        assert_eq!(search_json["materials"][0]["id"], "m-1");

        // Bag Filter unknown equipment -> 404, unauthorized equipment -> 403
        let bad_eq = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/bag-filter/api/equipment/UNKNOWN/state")
                    .header(header::COOKIE, "sid=valid")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_eq.status(), StatusCode::NOT_FOUND);

        let forbidden_eq = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/bag-filter/api/equipment/421-BF1/state")
                    .header(header::COOKIE, "sid=valid")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(forbidden_eq.status(), StatusCode::FORBIDDEN);

        // Bag Filter authorized without DB -> 503 BAG_DB_UNAVAILABLE; invalid year -> 400
        let bag_ok_rbac = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/bag-filter/api/equipment/561-BF1/state")
                    .header(header::COOKIE, "sid=valid")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bag_ok_rbac.status(), StatusCode::SERVICE_UNAVAILABLE);

        let bad_year = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/bag-filter/api/dashboard?year=1999")
                    .header(header::COOKIE, "sid=valid")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_year.status(), StatusCode::BAD_REQUEST);

        // CAS invalid export kind -> 404, valid export kind without DB -> 503 CAS_DB_UNAVAILABLE
        let bad_export = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/compressed-air/api/export/unknown")
                    .header(header::COOKIE, "sid=valid")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_export.status(), StatusCode::NOT_FOUND);

        let export_no_db = app
            .oneshot(
                Request::builder()
                    .uri("/compressed-air/api/export/inspections")
                    .header(header::COOKIE, "sid=valid")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(export_no_db.status(), StatusCode::SERVICE_UNAVAILABLE);

        handle.abort();
    }

    #[tokio::test]
    async fn phase4_auth_routes_enforce_service_token_origin_and_stateless_503() {
        let (app, _) = test_app(&[("PUBLIC_ORIGIN", "https://tq-cmms.com")]);

        // Internal auth without token -> 403 FORBIDDEN (matches @plant/server:verifyInternal)
        let bad_internal = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/auth/internal/session")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_internal.status(), StatusCode::FORBIDDEN);

        // Internal auth with valid token in stateless mode -> 503 AUTH_UNAVAILABLE
        let stateless_internal = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/auth/internal/verify")
                    .header(TOKEN_HEADER, TOKEN)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(stateless_internal.status(), StatusCode::SERVICE_UNAVAILABLE);

        // Sign-in with wrong Origin -> 403 FORBIDDEN
        let bad_origin = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/auth/api/sign-in/email")
                    .header(header::ORIGIN, "https://evil.test")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({ "email": "a@b.test", "password": "secret-password-123" })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_origin.status(), StatusCode::FORBIDDEN);

        // Unknown /auth/api/* route (e.g. sign-up) -> 404
        let sign_up = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/auth/api/sign-up/email")
                    .header(header::ORIGIN, "https://tq-cmms.com")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sign_up.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn phase5_read_and_admin_search_routes_enforce_contracts_and_headers() {
        let (auth_url, _, handle) = spawn_mock_auth_and_meili().await;
        let (app, _) = test_app(&[
            ("AUTH_INTERNAL_URL", &auth_url),
            ("PUBLIC_ORIGIN", "http://localhost:3000"),
        ]);

        // Bag Filter /equipment -> 200 with X-Plant-Served-By
        let bag_eq = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/bag-filter/api/equipment")
                    .header(header::COOKIE, "sid=valid")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bag_eq.status(), StatusCode::OK);
        assert_eq!(
            bag_eq.headers().get("x-plant-served-by").unwrap(),
            "plant-worker"
        );
        let bag_body: serde_json::Value =
            serde_json::from_slice(&bag_eq.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(bag_body["equipment"].as_array().unwrap().len(), 1);
        assert_eq!(bag_body["equipment"][0]["code"], "561-BF1");

        // Compressed Air /me -> 200 with areas + navigation
        let cas_me = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/compressed-air/api/me")
                    .header(header::COOKIE, "sid=valid")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(cas_me.status(), StatusCode::OK);
        assert_eq!(
            cas_me.headers().get("x-plant-served-by").unwrap(),
            "plant-worker"
        );
        let cas_body: serde_json::Value =
            serde_json::from_slice(&cas_me.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(cas_body["role"], "viewer");
        assert_eq!(cas_body["areas"], json!(["rmk1-process"]));

        // Drawings /me -> 200 with role + navigation
        let drw_me = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/drawings/api/me")
                    .header(header::COOKIE, "sid=valid")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(drw_me.status(), StatusCode::OK);
        assert_eq!(
            drw_me.headers().get("x-plant-served-by").unwrap(),
            "plant-worker"
        );
        let drw_body: serde_json::Value =
            serde_json::from_slice(&drw_me.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(drw_body["role"], "viewer");

        // Consumables /locations -> 410 GONE; ?locationId=x -> 400 BAD_REQUEST
        let loc_gone = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/consumables/api/locations")
                    .header(header::COOKIE, "sid=valid")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(loc_gone.status(), StatusCode::GONE);
        assert_eq!(
            loc_gone.headers().get("x-plant-served-by").unwrap(),
            "plant-worker"
        );

        let loc_sub = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/consumables/api/locations/legacy-room")
                    .header(header::COOKIE, "sid=valid")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(loc_sub.status(), StatusCode::GONE);

        let loc_param = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/consumables/api/materials?locationId=r22")
                    .header(header::COOKIE, "sid=valid")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(loc_param.status(), StatusCode::BAD_REQUEST);

        let loc_encoded = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/consumables/api/materials?%6cocationId=r22")
                    .header(header::COOKIE, "sid=valid")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(loc_encoded.status(), StatusCode::BAD_REQUEST);

        // Unknown route returns JSON AppError 404
        let not_found = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/bag-filter/api/does-not-exist")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(not_found.status(), StatusCode::NOT_FOUND);
        let nf_body: ErrorResponse =
            serde_json::from_slice(&not_found.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(nf_body.code, "NOT_FOUND");

        // Admin search in stateless mode -> 503 AUTH_UNAVAILABLE; cross-origin writes -> 403 CSRF
        let admin_search = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/admin/search/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(admin_search.status(), StatusCode::SERVICE_UNAVAILABLE);

        for (method, path, body) in [
            ("PUT", "/api/admin/search/settings", r#"{"config":{}}"#),
            ("POST", "/api/admin/search/settings/reset", "{}"),
            ("POST", "/api/admin/search/flush", ""),
            ("POST", "/api/admin/search/reindex", "{}"),
            (
                "POST",
                "/api/admin/search/test",
                r#"{"index":"drawings","q":"a"}"#,
            ),
        ] {
            let cross_origin = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(method)
                        .uri(path)
                        .header(header::ORIGIN, "https://evil.example")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                cross_origin.status(),
                StatusCode::FORBIDDEN,
                "expected 403 on cross-origin {method} {path}"
            );

            let same_origin_stateless = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(method)
                        .uri(path)
                        .header(header::ORIGIN, "http://localhost:3000")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                same_origin_stateless.status(),
                StatusCode::SERVICE_UNAVAILABLE,
                "expected 503 AUTH_UNAVAILABLE on stateless {method} {path}"
            );
        }

        handle.abort();
    }

    #[tokio::test]
    async fn phase6a_consumables_write_routes_enforce_origin_410_and_stateless_503() {
        let (auth_url, _, handle) = spawn_mock_auth_and_meili().await;
        let (app, _) = test_app(&[
            ("AUTH_INTERNAL_URL", &auth_url),
            ("PUBLIC_ORIGIN", "http://localhost:3000"),
        ]);

        // Cross-origin POST/PATCH -> 403 CSRF
        for (method, path) in [
            ("POST", "/consumables/api/consume-orders"),
            ("POST", "/consumables/api/return-orders"),
            ("POST", "/consumables/api/picklist-receipts"),
            ("POST", "/consumables/api/opening-balances"),
            ("POST", "/consumables/api/adjustments"),
            ("POST", "/consumables/api/materials"),
            ("PATCH", "/consumables/api/materials/mat-1"),
            ("POST", "/consumables/api/inventory"),
            ("PATCH", "/consumables/api/inventory/inv-1"),
            ("POST", "/consumables/api/issues"),
            ("POST", "/consumables/api/receipts"),
            ("POST", "/consumables/api/locations"),
            ("PATCH", "/consumables/api/locations/r22"),
        ] {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(method)
                        .uri(path)
                        .header(header::ORIGIN, "https://evil.example")
                        .header(header::COOKIE, "sid=valid")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from("{}"))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                res.status(),
                StatusCode::FORBIDDEN,
                "expected 403 on cross-origin {method} {path}"
            );
        }

        // Legacy /issues, /receipts, and /locations writes -> 410 GONE with X-Plant-Served-By
        for (method, path, expected_snippet) in [
            ("POST", "/consumables/api/issues", "/consume-orders"),
            ("POST", "/consumables/api/receipts", "/picklist-receipts"),
            ("POST", "/consumables/api/locations", "satu stok"),
            ("PATCH", "/consumables/api/locations", "satu stok"),
            ("PATCH", "/consumables/api/locations/legacy", "satu stok"),
        ] {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(method)
                        .uri(path)
                        .header(header::ORIGIN, "http://localhost:3000")
                        .header(header::COOKIE, "sid=valid")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::GONE, "{method} {path}");
            assert_eq!(
                res.headers().get("x-plant-served-by").unwrap(),
                "plant-worker"
            );
            let body: serde_json::Value =
                serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert!(
                body["error"]
                    .as_str()
                    .unwrap_or("")
                    .contains(expected_snippet),
                "{method} {path}: {body}"
            );
        }

        // Same-origin write routes without CONSUMABLES_DATABASE_URL -> 503 CONSUMABLES_DB_UNAVAILABLE
        for (method, path) in [
            ("POST", "/consumables/api/consume-orders"),
            ("POST", "/consumables/api/return-orders"),
            ("POST", "/consumables/api/picklist-receipts"),
            ("POST", "/consumables/api/opening-balances"),
            ("POST", "/consumables/api/adjustments"),
            ("POST", "/consumables/api/materials"),
            ("PATCH", "/consumables/api/materials/mat-1"),
            ("POST", "/consumables/api/inventory"),
            ("PATCH", "/consumables/api/inventory/inv-1"),
        ] {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(method)
                        .uri(path)
                        .header(header::ORIGIN, "http://localhost:3000")
                        .header(header::COOKIE, "sid=valid")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from("{}"))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                res.status(),
                StatusCode::SERVICE_UNAVAILABLE,
                "expected 503 on stateless {method} {path}"
            );
            let err: ErrorResponse =
                serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(err.code, "CONSUMABLES_DB_UNAVAILABLE");
        }

        // Oversized write body (> 256 KiB) -> 413 PAYLOAD_TOO_LARGE
        let big = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/consumables/api/consume-orders")
                    .header(header::ORIGIN, "http://localhost:3000")
                    .header(header::COOKIE, "sid=valid")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(vec![b' '; 300 * 1024]))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(big.status(), StatusCode::PAYLOAD_TOO_LARGE);

        handle.abort();
    }

    #[tokio::test]
    async fn phase6b_drawings_routes_enforce_origin_service_token_and_stateless_503() {
        let (auth_url, _, handle) = spawn_mock_auth_and_meili().await;
        let (app, _) = test_app(&[
            ("AUTH_INTERNAL_URL", &auth_url),
            ("PUBLIC_ORIGIN", "http://localhost:3000"),
        ]);

        // 1. Internal QR verify requires x-plant-service-token -> 401 without, 503 stateless with token
        let verify_unauth = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/drawings/internal/verify/abcdefghijklmnopqrstuvwx")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(verify_unauth.status(), StatusCode::UNAUTHORIZED);

        let verify_stateless = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/drawings/internal/verify/abcdefghijklmnopqrstuvwx")
                    .header(TOKEN_HEADER, TOKEN)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(verify_stateless.status(), StatusCode::SERVICE_UNAVAILABLE);

        // 2. Cross-origin POST/PATCH on Drawing Control writes & uploads -> 403 CSRF
        for (method, path) in [
            ("POST", "/drawings/api/uploads?kind=pdf"),
            ("POST", "/drawings/api/drawings"),
            ("POST", "/drawings/api/drawings/legacy"),
            (
                "PATCH",
                "/drawings/api/drawings/00000000-0000-0000-0000-000000000001",
            ),
            (
                "POST",
                "/drawings/api/drawings/00000000-0000-0000-0000-000000000001/void",
            ),
            (
                "POST",
                "/drawings/api/drawings/00000000-0000-0000-0000-000000000001/owner",
            ),
            (
                "POST",
                "/drawings/api/drawings/00000000-0000-0000-0000-000000000001/revisions",
            ),
            (
                "POST",
                "/drawings/api/revisions/00000000-0000-0000-0000-000000000001/submit",
            ),
            (
                "POST",
                "/drawings/api/revisions/00000000-0000-0000-0000-000000000001/check",
            ),
            (
                "POST",
                "/drawings/api/revisions/00000000-0000-0000-0000-000000000001/approve-l1",
            ),
            (
                "POST",
                "/drawings/api/revisions/00000000-0000-0000-0000-000000000001/approve-l2",
            ),
            (
                "POST",
                "/drawings/api/revisions/00000000-0000-0000-0000-000000000001/cancel",
            ),
            (
                "PATCH",
                "/drawings/api/revisions/00000000-0000-0000-0000-000000000001/approval-plan",
            ),
            ("POST", "/drawings/api/requests"),
            (
                "POST",
                "/drawings/api/requests/00000000-0000-0000-0000-000000000001/review",
            ),
            (
                "POST",
                "/drawings/api/requests/00000000-0000-0000-0000-000000000001/drafter-decision",
            ),
            (
                "POST",
                "/drawings/api/requests/00000000-0000-0000-0000-000000000001/cancel",
            ),
            ("POST", "/drawings/api/notifications/read"),
            ("POST", "/drawings/api/masters/disciplines"),
            (
                "PATCH",
                "/drawings/api/masters/disciplines/00000000-0000-0000-0000-000000000001",
            ),
        ] {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(method)
                        .uri(path)
                        .header(header::ORIGIN, "https://evil.example")
                        .header(header::COOKIE, "sid=valid")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from("{}"))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                res.status(),
                StatusCode::FORBIDDEN,
                "expected 403 on cross-origin {method} {path}"
            );
        }

        // 3. Same-origin stateless Drawing write routes -> 503 DRAWINGS_DB_UNAVAILABLE
        for (method, path) in [
            ("POST", "/drawings/api/drawings"),
            (
                "PATCH",
                "/drawings/api/drawings/00000000-0000-0000-0000-000000000001",
            ),
            (
                "POST",
                "/drawings/api/revisions/00000000-0000-0000-0000-000000000001/approve-l2",
            ),
            ("POST", "/drawings/api/requests"),
            ("POST", "/drawings/api/notifications/read"),
            ("POST", "/drawings/api/masters/disciplines"),
        ] {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(method)
                        .uri(path)
                        .header(header::ORIGIN, "http://localhost:3000")
                        .header(header::COOKIE, "sid=valid")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from("{}"))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                res.status(),
                StatusCode::SERVICE_UNAVAILABLE,
                "expected 503 on stateless {method} {path}"
            );
            let err: ErrorResponse =
                serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(err.code, "DRAWINGS_DB_UNAVAILABLE");
        }

        // 4. Oversized JSON write (> 256 KiB) -> 413 PAYLOAD_TOO_LARGE
        let big_json = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/drawings/api/drawings")
                    .header(header::ORIGIN, "http://localhost:3000")
                    .header(header::COOKIE, "sid=valid")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(vec![b' '; 300 * 1024]))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(big_json.status(), StatusCode::PAYLOAD_TOO_LARGE);

        // 5. Upload route allows > 256 KiB (not blocked by JSON 256 KiB limit); viewer role cannot upload -> 403
        let upload_viewer = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/drawings/api/uploads?kind=pdf")
                    .header(header::ORIGIN, "http://localhost:3000")
                    .header(header::COOKIE, "sid=valid")
                    .header(header::CONTENT_TYPE, "application/pdf")
                    .body(Body::from(vec![b'x'; 300 * 1024]))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(upload_viewer.status(), StatusCode::FORBIDDEN);

        handle.abort();
    }

    #[tokio::test]
    async fn phase6c_bag_and_cas_write_routes_enforce_csrf_rbac_limits_and_stateless_503() {
        let (auth_url, _, handle) = spawn_mock_auth_and_meili().await;
        let (app, _) = test_app(&[
            ("AUTH_INTERNAL_URL", &auth_url),
            ("PUBLIC_ORIGIN", "http://localhost:3000"),
        ]);

        // 1. Cross-origin POST/PATCH on Bag Filter & CAS write/import routes -> 403 CSRF
        for (method, path) in [
            ("POST", "/bag-filter/api/equipment/561-BF1/batches"),
            (
                "POST",
                "/bag-filter/api/equipment/561-BF1/batches/00000000-0000-0000-0000-000000000001/cancel",
            ),
            (
                "POST",
                "/compressed-air/api/inspections/rmk1-process/2026-12-23/draft",
            ),
            (
                "POST",
                "/compressed-air/api/inspections/rmk1-process/2026-12-23/discard",
            ),
            (
                "POST",
                "/compressed-air/api/inspections/rmk1-process/2026-12-23/submit",
            ),
            (
                "POST",
                "/compressed-air/api/sessions/00000000-0000-0000-0000-000000000001/corrections",
            ),
            (
                "POST",
                "/compressed-air/api/breakdowns/00000000-0000-0000-0000-000000000001/updates",
            ),
            ("POST", "/compressed-air/api/equipment"),
            (
                "PATCH",
                "/compressed-air/api/equipment/00000000-0000-0000-0000-000000000001",
            ),
            (
                "POST",
                "/compressed-air/api/equipment/00000000-0000-0000-0000-000000000001/retire",
            ),
            ("POST", "/compressed-air/api/watchlist"),
            (
                "POST",
                "/compressed-air/api/watchlist/00000000-0000-0000-0000-000000000001/updates",
            ),
            (
                "POST",
                "/compressed-air/api/watchlist/00000000-0000-0000-0000-000000000001/close",
            ),
            ("POST", "/compressed-air/api/thresholds"),
            (
                "POST",
                "/compressed-air/api/equipment/00000000-0000-0000-0000-000000000001/relationships",
            ),
            (
                "POST",
                "/compressed-air/api/relationships/00000000-0000-0000-0000-000000000001/end",
            ),
            (
                "POST",
                "/compressed-air/api/equipment/00000000-0000-0000-0000-000000000001/meter-events",
            ),
            ("POST", "/compressed-air/api/imports"),
            (
                "POST",
                "/compressed-air/api/imports/00000000-0000-0000-0000-000000000001/commit",
            ),
            (
                "POST",
                "/compressed-air/api/imports/00000000-0000-0000-0000-000000000001/rollback",
            ),
            (
                "POST",
                "/compressed-air/api/imports/00000000-0000-0000-0000-000000000001/discard",
            ),
        ] {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(method)
                        .uri(path)
                        .header(header::ORIGIN, "https://evil.example")
                        .header(header::COOKIE, "sid=admin")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from("{}"))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                res.status(),
                StatusCode::FORBIDDEN,
                "expected 403 CSRF on {method} {path}"
            );
        }

        // 2. Bag Filter RBAC: viewer denied (403); admin hits stateless 503 BAG_DB_UNAVAILABLE; cancel > 8KB -> 413
        let viewer_bag = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/bag-filter/api/equipment/561-BF1/batches")
                    .header(header::ORIGIN, "http://localhost:3000")
                    .header(header::COOKIE, "sid=valid")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(viewer_bag.status(), StatusCode::FORBIDDEN);

        let admin_bag = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/bag-filter/api/equipment/561-BF1/batches")
                    .header(header::ORIGIN, "http://localhost:3000")
                    .header(header::COOKIE, "sid=admin")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(admin_bag.status(), StatusCode::SERVICE_UNAVAILABLE);
        let err: ErrorResponse =
            serde_json::from_slice(&admin_bag.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(err.code, "BAG_DB_UNAVAILABLE");

        let big_cancel = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/bag-filter/api/equipment/561-BF1/batches/00000000-0000-0000-0000-000000000001/cancel")
                    .header(header::ORIGIN, "http://localhost:3000")
                    .header(header::COOKIE, "sid=admin")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(vec![b' '; 9_000]))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(big_cancel.status(), StatusCode::PAYLOAD_TOO_LARGE);

        // 3. CAS stateless 503 on GET import detail & POST/PATCH writes, plus 8 MiB import route accepts > 256 KiB
        let cas_import_detail = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/compressed-air/api/imports/00000000-0000-0000-0000-000000000001")
                    .header(header::COOKIE, "sid=admin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(cas_import_detail.status(), StatusCode::SERVICE_UNAVAILABLE);

        let cas_import_big = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/compressed-air/api/imports")
                    .header(header::ORIGIN, "http://localhost:3000")
                    .header(header::COOKIE, "sid=admin")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(vec![b' '; 300 * 1024]))
                    .unwrap(),
            )
            .await
            .unwrap();
        // Not blocked by the 256 KiB JSON layer -> reaches handler -> 503 CAS_DB_UNAVAILABLE
        assert_eq!(cas_import_big.status(), StatusCode::SERVICE_UNAVAILABLE);
        let err: ErrorResponse = serde_json::from_slice(
            &cas_import_big
                .into_body()
                .collect()
                .await
                .unwrap()
                .to_bytes(),
        )
        .unwrap();
        assert_eq!(err.code, "CAS_DB_UNAVAILABLE");

        // Regular CAS JSON write > 256 KiB -> 413 PAYLOAD_TOO_LARGE
        let cas_json_big = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/compressed-air/api/equipment")
                    .header(header::ORIGIN, "http://localhost:3000")
                    .header(header::COOKIE, "sid=admin")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(vec![b' '; 300 * 1024]))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(cas_json_big.status(), StatusCode::PAYLOAD_TOO_LARGE);

        handle.abort();
    }

    #[tokio::test]
    async fn phase_6d_yolo_and_portal_api_routes_enforce_fail_closed_guards() {
        let (auth_url, _, handle) = spawn_mock_auth_and_meili().await;
        let (app, _) = test_app(&[
            ("AUTH_INTERNAL_URL", &auth_url),
            ("PUBLIC_ORIGIN", "http://localhost:3000"),
            ("YOLO_ADMIN_EMAILS", "yolo@example.test"),
        ]);

        // 1. Non-YOLO portal admin is denied (403 FORBIDDEN) on all 3 domain YOLO workbenches.
        for uri in [
            "/bag-filter/api/yolo/utilities",
            "/consumables/api/yolo/utilities",
            "/drawings/api/yolo/utilities",
        ] {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("GET")
                        .uri(uri)
                        .header(header::COOKIE, "sid=admin")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::FORBIDDEN, "{uri}");
        }

        // 2. Authorized YOLO admin gets 200 OK + X-Plant-Served-By: plant-worker on utilities.
        for uri in [
            "/bag-filter/api/yolo/utilities",
            "/consumables/api/yolo/utilities",
            "/drawings/api/yolo/utilities",
        ] {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("GET")
                        .uri(uri)
                        .header(header::COOKIE, "sid=yolo")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::OK, "{uri}");
            assert_eq!(
                res.headers().get("x-plant-served-by").unwrap(),
                "plant-worker"
            );
        }

        // 3. Mutating YOLO request without x-plant-yolo: 1 is rejected with 403 YOLO_MODE_REQUIRED.
        let missing_hdr = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/bag-filter/api/yolo/batches/preview-delete")
                    .header(header::ORIGIN, "http://localhost:3000")
                    .header(header::COOKIE, "sid=yolo")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "ids": ["b-1"] }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(missing_hdr.status(), StatusCode::FORBIDDEN);
        let err: ErrorResponse =
            serde_json::from_slice(&missing_hdr.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(err.code, "YOLO_MODE_REQUIRED");

        // 4. Mutating YOLO request with bad Origin is rejected (403).
        let bad_origin = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/consumables/api/yolo/materials/preview-delete")
                    .header(header::ORIGIN, "https://evil.example")
                    .header(header::COOKIE, "sid=yolo")
                    .header("x-plant-yolo", "1")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "ids": ["m-1"] }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_origin.status(), StatusCode::FORBIDDEN);

        // 5. Valid YOLO mutation reaches domain DB check -> 503 *_DB_UNAVAILABLE in stateless mode.
        for (uri, expected_code) in [
            (
                "/bag-filter/api/yolo/batches/preview-delete",
                "BAG_DB_UNAVAILABLE",
            ),
            (
                "/consumables/api/yolo/materials/preview-delete",
                "CONSUMABLES_DB_UNAVAILABLE",
            ),
            (
                "/drawings/api/yolo/drawings/preview-delete",
                "DRAWINGS_DB_UNAVAILABLE",
            ),
        ] {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(uri)
                        .header(header::ORIGIN, "http://localhost:3000")
                        .header(header::COOKIE, "sid=yolo")
                        .header("x-plant-yolo", "1")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(json!({ "ids": ["x"] }).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE, "{uri}");
            let err: ErrorResponse =
                serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(err.code, expected_code, "{uri}");
        }

        // 6. YOLO body > 64 KiB -> 413 PAYLOAD_TOO_LARGE.
        let big_yolo = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/drawings/api/yolo/files/purge")
                    .header(header::ORIGIN, "http://localhost:3000")
                    .header(header::COOKIE, "sid=yolo")
                    .header("x-plant-yolo", "1")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(vec![b' '; 70 * 1024]))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(big_yolo.status(), StatusCode::PAYLOAD_TOO_LARGE);

        // 7. Portal /api/profile, /api/admin/users, /api/admin/yolo/tables, and /drawings/api/revisions/{id}/context
        // are directly mounted on plant-worker (503 AUTH_UNAVAILABLE / DRAWINGS_DB_UNAVAILABLE in stateless mode).
        for (method, uri, expected_code) in [
            ("GET", "/api/admin/users", "AUTH_UNAVAILABLE"),
            ("GET", "/api/admin/yolo/tables", "AUTH_UNAVAILABLE"),
            (
                "GET",
                "/drawings/api/revisions/00000000-0000-0000-0000-000000000001/context",
                "DRAWINGS_DB_UNAVAILABLE",
            ),
        ] {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(method)
                        .uri(uri)
                        .header(header::COOKIE, "sid=yolo")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE, "{uri}");
            let err: ErrorResponse =
                serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(err.code, expected_code, "{uri}");
        }

        handle.abort();
    }
}
