pub mod drawings;
pub mod health;

use axum::{Router, middleware};
use tower_http::trace::TraceLayer;

use crate::middleware::request_id::request_id_middleware;
use crate::state::AppState;

pub fn router(state: AppState) -> Router {
    Router::new()
        .merge(health::router())
        .merge(drawings::router(state.clone()))
        .with_state(state)
        .layer(TraceLayer::new_for_http())
        .layer(middleware::from_fn(request_id_middleware))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::path::PathBuf;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::time::Duration;

    use axum::body::Body;
    use axum::http::{Request, StatusCode, header};
    use http_body_util::BodyExt;
    use tokio::sync::{Notify, Semaphore};
    use tower::ServiceExt;

    use crate::config::Config;
    use crate::middleware::request_id::REQUEST_ID_HEADER;
    use crate::middleware::service_token::TOKEN_HEADER;
    use crate::models::common::{ErrorResponse, HealthResponse};
    use crate::models::drawings::{ImageOptimizeResponse, SlotResult};
    use crate::services::cache::Cache;
    use crate::services::pdf::{BoxFuture, PdfEngine, RenderError, Rgba, Spec};

    const TOKEN: &str = "0123456789abcdef0123456789abcdef";

    struct FakePdfEngine {
        alive: AtomicBool,
        render_calls: AtomicUsize,
        render_delay: Duration,
        gate: Option<Arc<Notify>>,
    }

    impl FakePdfEngine {
        fn new() -> Self {
            Self {
                alive: AtomicBool::new(true),
                render_calls: AtomicUsize::new(0),
                render_delay: Duration::ZERO,
                gate: None,
            }
        }
    }

    impl PdfEngine for FakePdfEngine {
        fn is_alive(&self) -> bool {
            self.alive.load(Ordering::Acquire)
        }

        fn page_sizes(
            &self,
            _path: PathBuf,
        ) -> BoxFuture<'_, Result<Vec<(f32, f32)>, RenderError>> {
            Box::pin(async { Ok(vec![(300.0, 220.0)]) })
        }

        fn render(
            &self,
            _path: PathBuf,
            _page_index: u16,
            spec: Spec,
        ) -> BoxFuture<'_, Result<Rgba, RenderError>> {
            self.render_calls.fetch_add(1, Ordering::SeqCst);
            let delay = self.render_delay;
            let gate = self.gate.clone();
            Box::pin(async move {
                if let Some(notify) = gate {
                    notify.notified().await;
                }
                if !delay.is_zero() {
                    tokio::time::sleep(delay).await;
                }
                let (width, height) = match spec {
                    Spec::Preview { width, height } => (width, height),
                    Spec::Tile { rect, .. } => (rect.width, rect.height),
                };
                Ok(Rgba {
                    width,
                    height,
                    data: vec![255; width as usize * height as usize * 4],
                })
            })
        }

        fn shutdown(&self) {
            self.alive.store(false, Ordering::Release);
        }
    }

    async fn test_app_with(
        name: &str,
        engine: Arc<FakePdfEngine>,
        overrides: &[(&str, &str)],
    ) -> (Router, AppState, PathBuf) {
        let dir =
            std::env::temp_dir().join(format!("renderer-router-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut pairs = HashMap::new();
        pairs.insert("SERVICE_TOKEN".to_string(), TOKEN.to_string());
        pairs.insert("CACHE_DIR".to_string(), dir.to_string_lossy().into_owned());
        for (k, v) in overrides {
            pairs.insert((*k).to_string(), (*v).to_string());
        }
        let config = Config::from_lookup(|k| pairs.get(k).cloned()).unwrap();
        let cache = Cache::open(
            config.cache_dir.clone(),
            config.pdf_cache_max_bytes,
            config.tile_cache_max_bytes,
            config.memory_cache_max_bytes,
            Duration::from_secs(config.eviction_min_interval_secs),
        )
        .await
        .unwrap();
        let state = AppState {
            encoders: Arc::new(Semaphore::new(config.encoder_concurrency)),
            image_slots: Arc::new(Semaphore::new(config.image_concurrency)),
            config: Arc::new(config),
            cache: Arc::new(cache),
            worker: engine,
        };
        (router(state.clone()), state, dir)
    }

    async fn test_app(
        name: &str,
        engine: Arc<FakePdfEngine>,
        max_json: usize,
    ) -> (Router, PathBuf) {
        let max_json_s = max_json.to_string();
        let (app, _state, dir) =
            test_app_with(name, engine, &[("MAX_JSON_BODY_BYTES", &max_json_s)]).await;
        (app, dir)
    }

    #[tokio::test]
    async fn propagates_request_id_formats_errors_and_enforces_json_body_limit() {
        let engine = Arc::new(FakePdfEngine::new());
        let (app, dir) = test_app("err-reqid", engine, 1024).await;

        // 1. Valid incoming x-request-id propagates to response header and error JSON.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/internal/documents/not-a-sha/pages")
                    .header(TOKEN_HEADER, TOKEN)
                    .header(REQUEST_ID_HEADER, "trace-abc-01")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);
        assert_eq!(
            res.headers().get(REQUEST_ID_HEADER).unwrap(),
            "trace-abc-01"
        );
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let err: ErrorResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(err.code, "BAD_REQUEST");
        assert_eq!(err.request_id, "trace-abc-01");

        // 2. Invalid incoming x-request-id is replaced by a generated UUID.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/internal/documents/not-a-sha/pages")
                    .header(REQUEST_ID_HEADER, "bad header value")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
        let generated_id = res
            .headers()
            .get(REQUEST_ID_HEADER)
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        assert!(uuid::Uuid::parse_str(&generated_id).is_ok());

        // 3. Oversized JSON payload on /internal/qr hits RequestBodyLimitLayer -> 413.
        let oversized = format!(r#"{{"data":"{}"}}"#, "a".repeat(2048));
        let res = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/qr")
                    .header(TOKEN_HEADER, TOKEN)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(oversized))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::PAYLOAD_TOO_LARGE);

        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn ready_is_non_blocking_during_blocked_renders_and_503_when_worker_dead() {
        let gate = Arc::new(Notify::new());
        let engine = Arc::new(FakePdfEngine {
            alive: AtomicBool::new(true),
            render_calls: AtomicUsize::new(0),
            render_delay: Duration::ZERO,
            gate: Some(gate.clone()),
        });
        let (app, dir) = test_app("ready-nonblock", engine.clone(), 65_536).await;
        let sha = "a".repeat(64);
        std::fs::write(dir.join("pdfs").join(format!("{sha}.pdf")), b"%PDF-1.7\n").unwrap();

        // Start a blocked render task in background.
        let render_app = app.clone();
        let render_uri = format!("/internal/documents/{sha}/pages/1/preview");
        let render_task = tokio::spawn(async move {
            render_app
                .oneshot(
                    Request::builder()
                        .uri(render_uri)
                        .header(TOKEN_HEADER, TOKEN)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap()
        });
        tokio::time::sleep(Duration::from_millis(25)).await;

        // /health/ready must answer 200 promptly while render is blocked.
        let res = tokio::time::timeout(
            Duration::from_millis(200),
            app.clone().oneshot(
                Request::builder()
                    .uri("/health/ready")
                    .body(Body::empty())
                    .unwrap(),
            ),
        )
        .await
        .expect("ready check must not block")
        .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let health: HealthResponse =
            serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(health.ok);

        // Mark worker dead -> 503.
        engine.alive.store(false, Ordering::Release);
        let res = app
            .oneshot(
                Request::builder()
                    .uri("/health/ready")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE);
        let health: HealthResponse =
            serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(!health.ok);

        gate.notify_waiters();
        let _ = render_task.await;
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn stamp_slot_uses_singleflight_and_memory_cache() {
        let engine = Arc::new(FakePdfEngine {
            alive: AtomicBool::new(true),
            render_calls: AtomicUsize::new(0),
            render_delay: Duration::from_millis(30),
            gate: None,
        });
        let (app, dir) = test_app("stamp-slot", engine.clone(), 65_536).await;
        let sha = "b".repeat(64);
        std::fs::write(dir.join("pdfs").join(format!("{sha}.pdf")), b"%PDF-1.7\n").unwrap();

        let uri = format!("/internal/documents/{sha}/pages/1/stamp-slot?w=80&h=30");
        let handles: Vec<_> = (0..6)
            .map(|_| {
                let app = app.clone();
                let uri = uri.clone();
                tokio::spawn(async move {
                    let res = app
                        .oneshot(
                            Request::builder()
                                .uri(uri)
                                .header(TOKEN_HEADER, TOKEN)
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(res.status(), StatusCode::OK);
                    let bytes = res.into_body().collect().await.unwrap().to_bytes();
                    serde_json::from_slice::<SlotResult>(&bytes).unwrap()
                })
            })
            .collect();

        let mut results = Vec::new();
        for handle in handles {
            results.push(handle.await.unwrap());
        }
        assert!(results.iter().all(|r| r == &results[0]));
        assert_eq!(engine.render_calls.load(Ordering::SeqCst), 1);

        // 7th sequential call hits moka memory cache without re-rendering.
        let res = app
            .oneshot(
                Request::builder()
                    .uri(uri)
                    .header(TOKEN_HEADER, TOKEN)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let seventh: SlotResult =
            serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(seventh, results[0]);
        assert_eq!(engine.render_calls.load(Ordering::SeqCst), 1);

        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn optimize_image_route_enforces_auth_limits_busy_and_returns_webp_variants() {
        use image::{ImageEncoder, RgbImage, codecs::png::PngEncoder};

        let engine = Arc::new(FakePdfEngine::new());
        let (app, state, dir) = test_app_with(
            "img-opt",
            engine,
            &[
                ("MAX_IMAGE_BYTES", "2048"),
                ("IMAGE_CONCURRENCY", "1"),
                ("IMAGE_QUEUE_TIMEOUT_MS", "100"),
            ],
        )
        .await;

        let img = RgbImage::from_fn(32, 16, |x, y| {
            image::Rgb([(x * 7) as u8, (y * 9) as u8, 90])
        });
        let mut png = Vec::new();
        PngEncoder::new(&mut png)
            .write_image(&img, 32, 16, image::ExtendedColorType::Rgb8)
            .unwrap();

        // 1. Missing token -> 401.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/images/optimize")
                    .header(header::CONTENT_TYPE, "image/png")
                    .body(Body::from(png.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

        // 2. Oversized payload -> 413.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/images/optimize")
                    .header(TOKEN_HEADER, TOKEN)
                    .header(header::CONTENT_TYPE, "image/png")
                    .body(Body::from(vec![0u8; 4096]))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::PAYLOAD_TOO_LARGE);

        // 3. Held semaphore beyond timeout -> 503 IMAGE_BUSY.
        let held = state.image_slots.clone().acquire_owned().await.unwrap();
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/images/optimize")
                    .header(TOKEN_HEADER, TOKEN)
                    .header(header::CONTENT_TYPE, "image/png")
                    .body(Body::from(png.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE);
        let busy_err: ErrorResponse =
            serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(busy_err.code, "IMAGE_BUSY");
        drop(held);

        // 4. Valid PNG -> 200 + x-request-id + main & thumb WebP.
        let res = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/images/optimize")
                    .header(TOKEN_HEADER, TOKEN)
                    .header(REQUEST_ID_HEADER, "img-req-01")
                    .header(header::CONTENT_TYPE, "image/png")
                    .body(Body::from(png))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.headers().get(REQUEST_ID_HEADER).unwrap(), "img-req-01");
        let ok: ImageOptimizeResponse =
            serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(ok.converted);
        assert_eq!(ok.mime, "image/webp");
        assert_eq!((ok.main.width, ok.main.height), (32, 16));
        assert_eq!((ok.thumb.width, ok.thumb.height), (32, 16));
        assert!(ok.main.data_base64.is_some());
        assert!(ok.thumb.data_base64.is_some());

        let _ = std::fs::remove_dir_all(dir);
    }
}
