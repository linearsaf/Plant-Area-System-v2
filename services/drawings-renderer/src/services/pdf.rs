// PDFium worker. PDFium is not thread-safe: one OS thread owns the library and at most
// two open documents; requests arrive through a bounded queue and answer on a oneshot channel.
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use pdfium_render::prelude::*;
use tokio::sync::oneshot;

use crate::models::drawings::TileRect;

const QUEUE_CAPACITY: usize = 32;
const MAX_OPEN_DOCUMENTS: usize = 2;
const IDLE_CLOSE: Duration = Duration::from_secs(30);

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

#[derive(Debug)]
pub enum RenderError {
    /// Queue full or worker gone: the caller answers 503.
    Busy,
    /// PDFium could not open or render the document (corrupt, encrypted): 422.
    BadPdf,
}

pub struct Rgba {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

pub enum Spec {
    Preview { width: u32, height: u32 },
    Tile { scale: f32, rect: TileRect },
}

pub trait PdfEngine: Send + Sync {
    /// Non-blocking O(1) liveness check; never waits behind queued render jobs.
    fn is_alive(&self) -> bool;
    fn page_sizes(&self, path: PathBuf) -> BoxFuture<'_, Result<Vec<(f32, f32)>, RenderError>>;
    fn render(
        &self,
        path: PathBuf,
        page_index: u16,
        spec: Spec,
    ) -> BoxFuture<'_, Result<Rgba, RenderError>>;
    fn shutdown(&self);
}

enum Job {
    PageSizes(
        PathBuf,
        oneshot::Sender<Result<Vec<(f32, f32)>, RenderError>>,
    ),
    Render(
        PathBuf,
        u16,
        Spec,
        oneshot::Sender<Result<Rgba, RenderError>>,
    ),
}

struct AliveGuard(Arc<AtomicBool>);

impl Drop for AliveGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

pub struct PdfWorker {
    sender: Mutex<Option<SyncSender<Job>>>,
    alive: Arc<AtomicBool>,
    handle: Mutex<Option<JoinHandle<()>>>,
}

impl PdfWorker {
    /// Starts the `pdfium-worker` thread; fails when libpdfium cannot be bound.
    pub fn start(library: &Path) -> Result<Self, String> {
        let (queue, jobs) = mpsc::sync_channel(QUEUE_CAPACITY);
        let (ready, started) = mpsc::channel();
        let alive = Arc::new(AtomicBool::new(false));
        let worker_alive = alive.clone();
        let library = library.to_path_buf();
        let handle = std::thread::Builder::new()
            .name("pdfium-worker".into())
            .spawn(move || match Pdfium::bind_to_library(&library) {
                Ok(bindings) => {
                    worker_alive.store(true, Ordering::Release);
                    let _guard = AliveGuard(worker_alive);
                    let _ = ready.send(Ok(()));
                    // The worker lives for the whole process; leaking gives documents a 'static borrow.
                    let pdfium: &'static Pdfium = Box::leak(Box::new(Pdfium::new(bindings)));
                    run(pdfium, jobs);
                }
                Err(e) => {
                    let _ = ready.send(Err(format!("libpdfium tidak dapat dimuat: {e}")));
                }
            })
            .map_err(|e| e.to_string())?;
        started
            .recv()
            .map_err(|_| "pdfium-worker berhenti saat start.".to_string())??;
        Ok(Self {
            sender: Mutex::new(Some(queue)),
            alive,
            handle: Mutex::new(Some(handle)),
        })
    }

    fn submit<T>(
        &self,
        job: impl FnOnce(oneshot::Sender<T>) -> Job,
    ) -> Result<oneshot::Receiver<T>, RenderError> {
        let (reply, answer) = oneshot::channel();
        let guard = self.sender.lock().expect("pdf worker sender lock");
        let Some(queue) = guard.as_ref() else {
            return Err(RenderError::Busy);
        };
        match queue.try_send(job(reply)) {
            Ok(()) => Ok(answer),
            Err(TrySendError::Full(_)) | Err(TrySendError::Disconnected(_)) => {
                Err(RenderError::Busy)
            }
        }
    }
}

impl PdfEngine for PdfWorker {
    fn is_alive(&self) -> bool {
        let has_sender = self.sender.lock().map(|g| g.is_some()).unwrap_or(false);
        has_sender && self.alive.load(Ordering::Acquire)
    }

    fn page_sizes(&self, path: PathBuf) -> BoxFuture<'_, Result<Vec<(f32, f32)>, RenderError>> {
        Box::pin(async move {
            self.submit(|reply| Job::PageSizes(path, reply))?
                .await
                .map_err(|_| RenderError::Busy)?
        })
    }

    fn render(
        &self,
        path: PathBuf,
        page_index: u16,
        spec: Spec,
    ) -> BoxFuture<'_, Result<Rgba, RenderError>> {
        Box::pin(async move {
            self.submit(|reply| Job::Render(path, page_index, spec, reply))?
                .await
                .map_err(|_| RenderError::Busy)?
        })
    }

    fn shutdown(&self) {
        if let Ok(mut guard) = self.sender.lock() {
            // Closing the channel lets the worker drain/exit cleanly after any in-flight render.
            drop(guard.take());
        }
        if let Ok(mut guard) = self.handle.lock() {
            if let Some(handle) = guard.take() {
                let _ = handle.join();
            }
        }
    }
}

fn run(pdfium: &'static Pdfium, jobs: Receiver<Job>) {
    // Most recently used last.
    let mut open: Vec<(PathBuf, PdfDocument<'static>)> = Vec::new();
    loop {
        let job = match jobs.recv_timeout(IDLE_CLOSE) {
            Ok(job) => job,
            Err(RecvTimeoutError::Timeout) => {
                // Idle: release documents so the process returns to a small RSS.
                open.clear();
                continue;
            }
            Err(RecvTimeoutError::Disconnected) => return,
        };
        match job {
            Job::PageSizes(path, reply) => {
                if reply.is_closed() {
                    continue;
                }
                let result = document(pdfium, &mut open, &path).map(|doc| {
                    doc.pages()
                        .iter()
                        .map(|page| (page.width().value, page.height().value))
                        .collect()
                });
                let _ = reply.send(result);
            }
            Job::Render(path, page_index, spec, reply) => {
                if reply.is_closed() {
                    continue;
                }
                let result = document(pdfium, &mut open, &path)
                    .and_then(|doc| render(doc, page_index, &spec));
                let _ = reply.send(result);
            }
        }
    }
}

fn document<'d>(
    pdfium: &'static Pdfium,
    open: &'d mut Vec<(PathBuf, PdfDocument<'static>)>,
    path: &Path,
) -> Result<&'d PdfDocument<'static>, RenderError> {
    if let Some(index) = open.iter().position(|(p, _)| p == path) {
        let entry = open.remove(index);
        open.push(entry);
    } else {
        let doc = pdfium
            .load_pdf_from_file(path, None)
            .map_err(|_| RenderError::BadPdf)?;
        if open.len() >= MAX_OPEN_DOCUMENTS {
            open.remove(0);
        }
        open.push((path.to_path_buf(), doc));
    }
    Ok(&open.last().expect("document just pushed").1)
}

fn render(doc: &PdfDocument<'static>, page_index: u16, spec: &Spec) -> Result<Rgba, RenderError> {
    let page = doc
        .pages()
        .get(page_index.into())
        .map_err(|_| RenderError::BadPdf)?;
    let config = match spec {
        // set_target_size scales the page; set_fixed_size would only size the bitmap (1:1 crop).
        Spec::Preview { width, height } => PdfRenderConfig::new()
            .set_target_size(*width as Pixels, *height as Pixels)
            .render_form_data(false)
            .render_annotations(true),
        // Matrix + clip: PDFium allocates only the tile bitmap. The page's intrinsic /Rotate is
        // already applied by FPDF_RenderPageBitmapWithMatrix; never add a rotation here.
        Spec::Tile { scale, rect } => PdfRenderConfig::new()
            .set_fixed_size(rect.width as Pixels, rect.height as Pixels)
            .clip(0, 0, rect.width as Pixels, rect.height as Pixels)
            .render_form_data(false)
            .render_annotations(true)
            .reset_matrix(PdfMatrix::new(
                *scale,
                0.0,
                0.0,
                *scale,
                -(rect.x_offset as f32),
                -(rect.y_offset as f32),
            ))
            .map_err(|_| RenderError::BadPdf)?,
    };
    let bitmap = page
        .render_with_config(&config)
        .map_err(|_| RenderError::BadPdf)?;
    Ok(Rgba {
        width: bitmap.width() as u32,
        height: bitmap.height() as u32,
        data: bitmap.as_rgba_bytes(),
    })
}
