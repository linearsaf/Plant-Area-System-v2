// PDFium worker (PRD §5.7). PDFium is not thread-safe: one OS thread owns the library and at most
// two open documents; requests arrive through a bounded queue and answer on a oneshot channel.
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender, TrySendError};
use std::time::Duration;

use pdfium_render::prelude::*;
use tokio::sync::oneshot;

use crate::pyramid::TileRect;

const QUEUE_CAPACITY: usize = 32;
const MAX_OPEN_DOCUMENTS: usize = 2;
const IDLE_CLOSE: Duration = Duration::from_secs(30);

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

enum Job {
    Ping(oneshot::Sender<()>),
    PageSizes(PathBuf, oneshot::Sender<Result<Vec<(f32, f32)>, RenderError>>),
    Render(PathBuf, u16, Spec, oneshot::Sender<Result<Rgba, RenderError>>),
}

#[derive(Clone)]
pub struct PdfWorker {
    queue: SyncSender<Job>,
}

impl PdfWorker {
    /// Starts the `pdfium-worker` thread; fails when libpdfium cannot be bound.
    pub fn start(library: &Path) -> Result<Self, String> {
        let (queue, jobs) = mpsc::sync_channel(QUEUE_CAPACITY);
        let (ready, started) = mpsc::channel();
        let library = library.to_path_buf();
        std::thread::Builder::new()
            .name("pdfium-worker".into())
            .spawn(move || match Pdfium::bind_to_library(&library) {
                Ok(bindings) => {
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
        Ok(Self { queue })
    }

    fn submit<T>(&self, job: impl FnOnce(oneshot::Sender<T>) -> Job) -> Result<oneshot::Receiver<T>, RenderError> {
        let (reply, answer) = oneshot::channel();
        match self.queue.try_send(job(reply)) {
            Ok(()) => Ok(answer),
            Err(TrySendError::Full(_)) | Err(TrySendError::Disconnected(_)) => Err(RenderError::Busy),
        }
    }

    pub async fn ping(&self) -> bool {
        match self.submit(Job::Ping) {
            Ok(answer) => tokio::time::timeout(Duration::from_secs(2), answer)
                .await
                .is_ok_and(|r| r.is_ok()),
            Err(_) => false,
        }
    }

    pub async fn page_sizes(&self, path: PathBuf) -> Result<Vec<(f32, f32)>, RenderError> {
        self.submit(|reply| Job::PageSizes(path, reply))?
            .await
            .map_err(|_| RenderError::Busy)?
    }

    /// `page_index` is zero-based.
    pub async fn render(&self, path: PathBuf, page_index: u16, spec: Spec) -> Result<Rgba, RenderError> {
        self.submit(|reply| Job::Render(path, page_index, spec, reply))?
            .await
            .map_err(|_| RenderError::Busy)?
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
            Job::Ping(reply) => {
                let _ = reply.send(());
            }
            Job::PageSizes(path, reply) => {
                if reply.is_closed() {
                    continue;
                }
                let result = document(pdfium, &mut open, &path).and_then(|doc| {
                    Ok(doc
                        .pages()
                        .iter()
                        .map(|page| (page.width().value, page.height().value))
                        .collect())
                });
                let _ = reply.send(result);
            }
            Job::Render(path, page_index, spec, reply) => {
                if reply.is_closed() {
                    continue;
                }
                let result = document(pdfium, &mut open, &path).and_then(|doc| render(doc, page_index, &spec));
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
    let page = doc.pages().get(page_index.into()).map_err(|_| RenderError::BadPdf)?;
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
    let bitmap = page.render_with_config(&config).map_err(|_| RenderError::BadPdf)?;
    Ok(Rgba {
        width: bitmap.width() as u32,
        height: bitmap.height() as u32,
        data: bitmap.as_rgba_bytes(),
    })
}
