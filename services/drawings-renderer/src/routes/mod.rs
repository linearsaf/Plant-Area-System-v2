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
    use crate::services::storage::{ByteStream, ObjectStoreOrigin, OriginStorage, StorageError};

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

    async fn test_app_with_storage(
        name: &str,
        engine: Arc<FakePdfEngine>,
        storage: Option<Arc<dyn OriginStorage>>,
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
            pdf_pipeline_slots: Arc::new(Semaphore::new(config.pdf_pipeline_concurrency)),
            heavy_media_slots: Arc::new(Semaphore::new(config.heavy_media_concurrency)),
            storage,
            config: Arc::new(config),
            cache: Arc::new(cache),
            worker: engine,
        };
        (router(state.clone()), state, dir)
    }

    async fn test_app_with(
        name: &str,
        engine: Arc<FakePdfEngine>,
        overrides: &[(&str, &str)],
    ) -> (Router, AppState, PathBuf) {
        test_app_with_storage(name, engine, None, overrides).await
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

        gate.notify_one();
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

    fn simple_pdf_bytes() -> Vec<u8> {
        use lopdf::{Object, Stream, dictionary};

        let mut doc = lopdf::Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let content_id = doc.add_object(Stream::new(dictionary! {}, b"q Q".to_vec()));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 842.into(), 595.into()],
            "Contents" => content_id,
            "Resources" => dictionary! {},
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![page_id.into()],
                "Count" => 1,
            }),
        );
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    #[tokio::test]
    async fn heavy_media_routes_reject_busy_uploads_before_polling_the_body() {
        use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};

        let (app, state, dir) = test_app_with(
            "busy-upload",
            Arc::new(FakePdfEngine::new()),
            &[
                ("HEAVY_MEDIA_CONCURRENCY", "1"),
                ("PDF_PIPELINE_QUEUE_TIMEOUT_MS", "100"),
                ("IMAGE_QUEUE_TIMEOUT_MS", "100"),
            ],
        )
        .await;
        let _held = state
            .heavy_media_slots
            .clone()
            .acquire_owned()
            .await
            .unwrap();
        let stamp_meta = URL_SAFE_NO_PAD.encode(
            br#"{"approvedBy":"Budi","approvedAt":"2026-12-16T00:30:00Z","revisionNo":"2","verifyUrl":"https://example.test/verify/token","autoSlot":false,"compress":false}"#,
        );
        for (uri, code) in [
            ("/internal/pdf/process", "PDF_PIPELINE_BUSY"),
            ("/internal/pdf/stamp", "PDF_PIPELINE_BUSY"),
            ("/internal/images/optimize", "IMAGE_BUSY"),
        ] {
            let body = Body::from_stream(futures_util::stream::poll_fn(
                |_| -> std::task::Poll<Option<Result<bytes::Bytes, std::io::Error>>> {
                    panic!("queued upload attempted to read its body");
                },
            ));
            let response = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(uri)
                        .header(TOKEN_HEADER, TOKEN)
                        .header("x-plant-stamp-meta", &stamp_meta)
                        .body(body)
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE, "{uri}");
            let error: ErrorResponse =
                serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(error.code, code, "{uri}");
        }
        let _ = tokio::fs::remove_dir_all(dir).await;
    }

    #[tokio::test]
    async fn pdf_process_and_stamp_routes_enforce_auth_limits_and_prewarm_cache() {
        use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};

        let engine = Arc::new(FakePdfEngine::new());
        let (app, state, dir) = test_app_with(
            "pdf-pipe",
            engine,
            &[
                ("MAX_PDF_BYTES", "16384"),
                ("PDF_PIPELINE_CONCURRENCY", "1"),
                ("PDF_PIPELINE_QUEUE_TIMEOUT_MS", "100"),
                ("QPDF_BIN", "nonexistent-qpdf-for-router-test"),
            ],
        )
        .await;
        let pdf = simple_pdf_bytes();

        // 1. /internal/pdf/process rejects missing token, corrupt PDF, and oversized body.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/pdf/process")
                    .body(Body::from(pdf.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/pdf/process")
                    .header(TOKEN_HEADER, TOKEN)
                    .body(Body::from(b"not-a-pdf".to_vec()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNPROCESSABLE_ENTITY);

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/pdf/process")
                    .header(TOKEN_HEADER, TOKEN)
                    .body(Body::from(vec![b'%'; 20_000]))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::PAYLOAD_TOO_LARGE);

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/pdf/process?compress=false")
                    .header(TOKEN_HEADER, TOKEN)
                    .header(REQUEST_ID_HEADER, "pipe-proc-1")
                    .body(Body::from(pdf.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::NO_CONTENT);
        assert_eq!(res.headers().get("x-plant-page-count").unwrap(), "1");
        assert_eq!(
            res.headers().get("x-plant-pdf-compressed").unwrap(),
            "false"
        );

        // 2. Held semaphore -> 503 PDF_PIPELINE_BUSY.
        let held = state
            .pdf_pipeline_slots
            .clone()
            .acquire_owned()
            .await
            .unwrap();
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/pdf/process")
                    .header(TOKEN_HEADER, TOKEN)
                    .body(Body::from(pdf.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE);
        let busy: ErrorResponse =
            serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(busy.code, "PDF_PIPELINE_BUSY");
        drop(held);

        // 3. /internal/pdf/stamp returns valid stamped PDF and pre-warms HEAD /internal/documents/{sha}.
        let meta = serde_json::json!({
            "approvedBy": "Approver Test",
            "approvedAt": "2026-12-16T00:00:00Z",
            "revisionNo": "1",
            "verifyUrl": "https://tq-cmms.test/drawings/verify/0123456789abcdef012345",
            "autoSlot": true,
            "compress": false
        });
        let meta_hdr = URL_SAFE_NO_PAD.encode(meta.to_string().as_bytes());
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/pdf/stamp")
                    .header(TOKEN_HEADER, TOKEN)
                    .header("x-plant-stamp-meta", meta_hdr)
                    .body(Body::from(pdf))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.headers().get("x-plant-pdf-cached").unwrap(), "1");
        let new_sha = res
            .headers()
            .get("x-plant-pdf-sha256")
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        let stamped_bytes = res.into_body().collect().await.unwrap().to_bytes();
        assert!(stamped_bytes.starts_with(b"%PDF-"));

        // Immediate HEAD for the new sha256 succeeds (200) without PUT.
        let head_res = app
            .oneshot(
                Request::builder()
                    .method("HEAD")
                    .uri(format!("/internal/documents/{new_sha}"))
                    .header(TOKEN_HEADER, TOKEN)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(head_res.status(), StatusCode::OK);

        let _ = std::fs::remove_dir_all(dir);
    }

    struct SpyOriginStorage {
        inner: Arc<dyn OriginStorage>,
        reads: AtomicUsize,
        delay: Duration,
    }

    impl SpyOriginStorage {
        fn new(inner: Arc<dyn OriginStorage>, delay: Duration) -> Arc<Self> {
            Arc::new(Self {
                inner,
                reads: AtomicUsize::new(0),
                delay,
            })
        }
    }

    impl OriginStorage for SpyOriginStorage {
        fn get_stream<'a>(
            &'a self,
            key: &'a object_store::path::Path,
        ) -> BoxFuture<'a, Result<ByteStream, StorageError>> {
            self.reads.fetch_add(1, Ordering::SeqCst);
            let delay = self.delay;
            Box::pin(async move {
                if !delay.is_zero() {
                    tokio::time::sleep(delay).await;
                }
                self.inner.get_stream(key).await
            })
        }
    }

    #[tokio::test]
    async fn ensure_document_fetches_from_local_fs_updates_disk_bytes_and_caches() {
        let pdf = simple_pdf_bytes();
        let sha = crate::services::pdf_pipeline::sha256_hex(&pdf);
        let origin_dir =
            std::env::temp_dir().join(format!("renderer-origin-fs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&origin_dir);
        let key = "files/2026/01234567-89ab-cdef-0123-456789abcdef.pdf";
        let origin_file = origin_dir
            .join("files")
            .join("2026")
            .join("01234567-89ab-cdef-0123-456789abcdef.pdf");
        std::fs::create_dir_all(origin_file.parent().unwrap()).unwrap();
        std::fs::write(&origin_file, &pdf).unwrap();

        let store = Arc::new(
            ObjectStoreOrigin::from_config(&crate::config::StorageConfig::Fs {
                root: origin_dir.clone(),
            })
            .unwrap(),
        );
        let spy = SpyOriginStorage::new(store, Duration::ZERO);
        let (app, state, dir) = test_app_with_storage(
            "ensure-fs",
            Arc::new(FakePdfEngine::new()),
            Some(spy.clone()),
            &[],
        )
        .await;

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/internal/documents/{sha}/ensure"))
                    .header(TOKEN_HEADER, TOKEN)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(format!(r#"{{"storageKey":"{key}"}}"#)))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::CREATED);
        assert_eq!(state.cache.tracked_pdf_bytes(), pdf.len() as u64);
        assert_eq!(spy.reads.load(Ordering::SeqCst), 1);

        let head = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("HEAD")
                    .uri(format!("/internal/documents/{sha}"))
                    .header(TOKEN_HEADER, TOKEN)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(head.status(), StatusCode::OK);

        // Second request hits local cache without calling origin storage.
        let second = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/internal/documents/{sha}/ensure"))
                    .header(TOKEN_HEADER, TOKEN)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(format!(r#"{{"storageKey":"{key}"}}"#)))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(second.status(), StatusCode::OK);
        assert_eq!(spy.reads.load(Ordering::SeqCst), 1);

        let _ = std::fs::remove_dir_all(dir);
        let _ = std::fs::remove_dir_all(origin_dir);
    }

    #[tokio::test]
    async fn ensure_document_rejects_traversal_oversize_missing_and_sha_mismatch() {
        let small_pdf = simple_pdf_bytes();
        let small_sha = crate::services::pdf_pipeline::sha256_hex(&small_pdf);
        let wrong_sha = "f".repeat(64);
        let big_bytes = vec![b'%'; 4096];
        let big_sha = crate::services::pdf_pipeline::sha256_hex(&big_bytes);

        let origin_dir =
            std::env::temp_dir().join(format!("renderer-origin-err-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&origin_dir);
        std::fs::create_dir_all(origin_dir.join("files").join("2026")).unwrap();
        let small_key = "files/2026/11111111-1111-1111-1111-111111111111.pdf";
        let big_key = "files/2026/22222222-2222-2222-2222-222222222222.pdf";
        let missing_key = "files/2026/33333333-3333-3333-3333-333333333333.pdf";
        std::fs::write(origin_dir.join(small_key), &small_pdf).unwrap();
        std::fs::write(origin_dir.join(big_key), &big_bytes).unwrap();

        let store = Arc::new(
            ObjectStoreOrigin::from_config(&crate::config::StorageConfig::Fs {
                root: origin_dir.clone(),
            })
            .unwrap(),
        );
        let (app, state, dir) = test_app_with_storage(
            "ensure-err",
            Arc::new(FakePdfEngine::new()),
            Some(store),
            &[("MAX_PDF_BYTES", "2048")],
        )
        .await;

        // 1. Traversal / bad keys -> 400.
        for bad_key in [
            "../secret",
            "/etc/passwd",
            r"files\2026\11111111-1111-1111-1111-111111111111.pdf",
        ] {
            let body = serde_json::json!({ "storageKey": bad_key }).to_string();
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(format!("/internal/documents/{small_sha}/ensure"))
                        .header(TOKEN_HEADER, TOKEN)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::BAD_REQUEST, "key={bad_key}");
        }

        // 2. Missing key -> 404.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/internal/documents/{small_sha}/ensure"))
                    .header(TOKEN_HEADER, TOKEN)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(format!(r#"{{"storageKey":"{missing_key}"}}"#)))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::NOT_FOUND);

        // 3. Oversize > MAX_PDF_BYTES -> 413.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/internal/documents/{big_sha}/ensure"))
                    .header(TOKEN_HEADER, TOKEN)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(format!(r#"{{"storageKey":"{big_key}"}}"#)))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::PAYLOAD_TOO_LARGE);

        // 4. SHA-256 mismatch -> 422 FILE_INVALID and cache remains empty.
        let res = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/internal/documents/{wrong_sha}/ensure"))
                    .header(TOKEN_HEADER, TOKEN)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(format!(r#"{{"storageKey":"{small_key}"}}"#)))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(state.cache.tracked_pdf_bytes(), 0);

        let _ = std::fs::remove_dir_all(dir);
        let _ = std::fs::remove_dir_all(origin_dir);
    }

    #[tokio::test]
    async fn ensure_document_singleflight_deduplicates_concurrent_origin_reads() {
        let pdf = simple_pdf_bytes();
        let sha = crate::services::pdf_pipeline::sha256_hex(&pdf);
        let origin_dir =
            std::env::temp_dir().join(format!("renderer-origin-sf-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&origin_dir);
        let key = "files/2026/44444444-4444-4444-4444-444444444444.pdf";
        let origin_file = origin_dir.join(key);
        std::fs::create_dir_all(origin_file.parent().unwrap()).unwrap();
        std::fs::write(&origin_file, &pdf).unwrap();

        let store = Arc::new(
            ObjectStoreOrigin::from_config(&crate::config::StorageConfig::Fs {
                root: origin_dir.clone(),
            })
            .unwrap(),
        );
        let spy = SpyOriginStorage::new(store, Duration::from_millis(30));
        let (app, _state, dir) = test_app_with_storage(
            "ensure-sf",
            Arc::new(FakePdfEngine::new()),
            Some(spy.clone()),
            &[],
        )
        .await;

        let uri = format!("/internal/documents/{sha}/ensure");
        let payload = format!(r#"{{"storageKey":"{key}"}}"#);
        let handles: Vec<_> = (0..6)
            .map(|_| {
                let app = app.clone();
                let uri = uri.clone();
                let payload = payload.clone();
                tokio::spawn(async move {
                    app.oneshot(
                        Request::builder()
                            .method("POST")
                            .uri(uri)
                            .header(TOKEN_HEADER, TOKEN)
                            .header(header::CONTENT_TYPE, "application/json")
                            .body(Body::from(payload))
                            .unwrap(),
                    )
                    .await
                    .unwrap()
                    .status()
                })
            })
            .collect();

        let mut created = 0;
        let mut ok = 0;
        for h in handles {
            match h.await.unwrap() {
                StatusCode::CREATED => created += 1,
                StatusCode::OK => ok += 1,
                other => panic!("unexpected status: {other}"),
            }
        }
        assert_eq!(created, 1);
        assert_eq!(ok, 5);
        assert_eq!(spy.reads.load(Ordering::SeqCst), 1);

        let _ = std::fs::remove_dir_all(dir);
        let _ = std::fs::remove_dir_all(origin_dir);
    }

    #[tokio::test]
    async fn ensure_document_when_storage_disabled_returns_501_and_put_still_works() {
        let pdf = simple_pdf_bytes();
        let sha = crate::services::pdf_pipeline::sha256_hex(&pdf);
        let key = "files/2026/55555555-5555-5555-5555-555555555555.pdf";
        let (app, state, dir) =
            test_app_with_storage("ensure-none", Arc::new(FakePdfEngine::new()), None, &[]).await;

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/internal/documents/{sha}/ensure"))
                    .header(TOKEN_HEADER, TOKEN)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(format!(r#"{{"storageKey":"{key}"}}"#)))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::NOT_IMPLEMENTED);
        let err: ErrorResponse =
            serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(err.code, "DIRECT_STORAGE_DISABLED");

        let put_res = app
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/internal/documents/{sha}"))
                    .header(TOKEN_HEADER, TOKEN)
                    .header(header::CONTENT_TYPE, "application/pdf")
                    .body(Body::from(pdf.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(put_res.status(), StatusCode::CREATED);
        assert_eq!(state.cache.tracked_pdf_bytes(), pdf.len() as u64);

        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn heavy_media_semaphore_prevents_concurrent_image_and_pdf_pipeline_overlap() {
        use image::{ImageEncoder, RgbImage, codecs::png::PngEncoder};

        let (app, state, dir) = test_app_with(
            "heavy-sem",
            Arc::new(FakePdfEngine::new()),
            &[
                ("HEAVY_MEDIA_CONCURRENCY", "1"),
                ("IMAGE_CONCURRENCY", "2"),
                ("IMAGE_QUEUE_TIMEOUT_MS", "100"),
                ("PDF_PIPELINE_CONCURRENCY", "2"),
                ("PDF_PIPELINE_QUEUE_TIMEOUT_MS", "100"),
            ],
        )
        .await;

        let img = RgbImage::from_fn(8, 8, |_, _| image::Rgb([10, 20, 30]));
        let mut png = Vec::new();
        PngEncoder::new(&mut png)
            .write_image(&img, 8, 8, image::ExtendedColorType::Rgb8)
            .unwrap();
        let pdf = simple_pdf_bytes();

        let held = state
            .heavy_media_slots
            .clone()
            .acquire_owned()
            .await
            .unwrap();

        let img_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/images/optimize")
                    .header(TOKEN_HEADER, TOKEN)
                    .header(header::CONTENT_TYPE, "image/png")
                    .body(Body::from(png))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(img_res.status(), StatusCode::SERVICE_UNAVAILABLE);
        let img_err: ErrorResponse =
            serde_json::from_slice(&img_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(img_err.code, "IMAGE_BUSY");

        let pdf_res = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/internal/pdf/process")
                    .header(TOKEN_HEADER, TOKEN)
                    .body(Body::from(pdf))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(pdf_res.status(), StatusCode::SERVICE_UNAVAILABLE);
        let pdf_err: ErrorResponse =
            serde_json::from_slice(&pdf_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(pdf_err.code, "PDF_PIPELINE_BUSY");

        drop(held);
        let _ = std::fs::remove_dir_all(dir);
    }
}
