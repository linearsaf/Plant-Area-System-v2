// Bounded disk cache (PRD §5.8): pdfs/{sha}.pdf and tiles/{sha}/*. Writes are atomic (tmp +
// rename), hits refresh mtime, eviction removes the least recently used files over the limit, and
// one async lock per render key stops two requests from rendering the same image twice.
use std::collections::HashMap;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use tokio::sync::Mutex as AsyncMutex;

pub struct Cache {
    pub root: PathBuf,
    pdf_max: u64,
    tile_max: u64,
    seq: AtomicU64,
    flights: Mutex<HashMap<String, Arc<AsyncMutex<()>>>>,
    evicting: AtomicBool,
}

impl Cache {
    pub fn new(root: PathBuf, pdf_max: u64, tile_max: u64) -> std::io::Result<Self> {
        fs::create_dir_all(root.join("pdfs"))?;
        fs::create_dir_all(root.join("tiles"))?;
        Ok(Self {
            root,
            pdf_max,
            tile_max,
            seq: AtomicU64::new(0),
            flights: Mutex::new(HashMap::new()),
            evicting: AtomicBool::new(false),
        })
    }

    pub fn pdf_path(&self, sha: &str) -> PathBuf {
        self.root.join("pdfs").join(format!("{sha}.pdf"))
    }
    pub fn tile_dir(&self, sha: &str) -> PathBuf {
        self.root.join("tiles").join(sha)
    }

    /// Private temporary name in `dir`; ignored by eviction and never served.
    pub fn temporary(&self, dir: &Path) -> PathBuf {
        let seq = self.seq.fetch_add(1, Ordering::Relaxed);
        dir.join(format!(".tmp-{}-{seq}", std::process::id()))
    }

    /// Reads a cached file and marks it recently used.
    pub async fn read(&self, path: &Path) -> Option<Vec<u8>> {
        let bytes = tokio::fs::read(path).await.ok()?;
        touch(path);
        Some(bytes)
    }

    /// True when the file exists; refreshes its mtime like a read.
    pub fn exists(&self, path: &Path) -> bool {
        path.is_file() && {
            touch(path);
            true
        }
    }

    pub async fn write(&self, path: &Path, bytes: &[u8]) -> std::io::Result<()> {
        let dir = path.parent().expect("cache paths have a parent");
        tokio::fs::create_dir_all(dir).await?;
        let temporary = self.temporary(dir);
        let result = async {
            tokio::fs::write(&temporary, bytes).await?;
            tokio::fs::rename(&temporary, path).await
        }
        .await;
        if result.is_err() {
            let _ = tokio::fs::remove_file(&temporary).await;
        }
        result
    }

    /// Serializes work on one key (render key or document); the guard is held until dropped.
    pub async fn flight(self: &Arc<Self>, key: String) -> Flight {
        let lock = self
            .flights
            .lock()
            .expect("flight map")
            .entry(key.clone())
            .or_default()
            .clone();
        let guard = lock.clone().lock_owned().await;
        Flight { cache: self.clone(), key, lock, _guard: guard }
    }

    /// Starts one background eviction pass unless one is already running.
    pub fn schedule_eviction(self: &Arc<Self>) {
        if self.evicting.swap(true, Ordering::AcqRel) {
            return;
        }
        let cache = self.clone();
        tokio::task::spawn_blocking(move || {
            evict(&cache.root.join("pdfs"), cache.pdf_max);
            evict(&cache.root.join("tiles"), cache.tile_max);
            cache.evicting.store(false, Ordering::Release);
        });
    }

    /// Writable check for readiness.
    pub async fn writable(&self) -> bool {
        let probe = self.temporary(&self.root);
        let ok = tokio::fs::write(&probe, b"ok").await.is_ok();
        let _ = tokio::fs::remove_file(&probe).await;
        ok
    }
}

pub struct Flight {
    cache: Arc<Cache>,
    key: String,
    lock: Arc<AsyncMutex<()>>,
    _guard: tokio::sync::OwnedMutexGuard<()>,
}

impl Drop for Flight {
    fn drop(&mut self) {
        let mut flights = self.cache.flights.lock().expect("flight map");
        // Map + this flight (+ the guard's own Arc) hold references: nobody else is waiting.
        if Arc::strong_count(&self.lock) <= 3
            && flights.get(&self.key).is_some_and(|l| Arc::ptr_eq(l, &self.lock))
        {
            flights.remove(&self.key);
        }
    }
}

fn touch(path: &Path) {
    if let Ok(file) = File::options().write(true).open(path) {
        let _ = file.set_modified(SystemTime::now());
    }
}

/// Removes the oldest files under `dir` (two levels deep) until the total fits `max_bytes`.
/// shortcut: walks the whole tree each pass; fine for ~10k tiles, index sizes if the cache grows far beyond.
pub fn evict(dir: &Path, max_bytes: u64) {
    let mut files = Vec::new();
    collect(dir, 0, &mut files);
    let mut total: u64 = files.iter().map(|(_, size, _)| size).sum();
    if total <= max_bytes {
        return;
    }
    files.sort_by_key(|(_, _, modified)| *modified);
    for (path, size, _) in files {
        if total <= max_bytes {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            total -= size;
        }
    }
}

fn collect(dir: &Path, depth: u8, out: &mut Vec<(PathBuf, u64, SystemTime)>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() && depth == 0 {
            collect(&entry.path(), 1, out);
        } else if meta.is_file() && !entry.file_name().to_string_lossy().starts_with(".tmp-") {
            out.push((entry.path(), meta.len(), meta.modified().unwrap_or(SystemTime::UNIX_EPOCH)));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("renderer-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }
    fn file(path: &Path, size: usize, age_secs: u64) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, vec![0u8; size]).unwrap();
        File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(age_secs))
            .unwrap();
    }

    #[test]
    fn eviction_removes_least_recently_used_first() {
        let dir = scratch("lru");
        file(&dir.join("a/old.webp"), 100, 300);
        file(&dir.join("b/mid.webp"), 100, 200);
        file(&dir.join("a/new.webp"), 100, 10);
        file(&dir.join("a/.tmp-1-1"), 1000, 999);
        evict(&dir, 200);
        assert!(!dir.join("a/old.webp").exists());
        assert!(dir.join("b/mid.webp").exists());
        assert!(dir.join("a/new.webp").exists());
        // In-flight temporary files are never counted or removed.
        assert!(dir.join("a/.tmp-1-1").exists());
        evict(&dir, 100);
        assert!(!dir.join("b/mid.webp").exists());
        assert!(dir.join("a/new.webp").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_hit_refreshes_recency() {
        let dir = scratch("touch");
        file(&dir.join("x/a.webp"), 100, 300);
        file(&dir.join("x/b.webp"), 100, 200);
        touch(&dir.join("x/a.webp"));
        evict(&dir, 100);
        assert!(dir.join("x/a.webp").exists());
        assert!(!dir.join("x/b.webp").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn atomic_write_and_single_flight() {
        let dir = scratch("flight");
        let cache = Arc::new(Cache::new(dir.clone(), 1 << 20, 1 << 20).unwrap());
        let target = cache.tile_dir(&"a".repeat(64)).join("p1_preview.webp");
        cache.write(&target, b"RIFF").await.unwrap();
        assert_eq!(cache.read(&target).await.unwrap(), b"RIFF");
        assert!(fs::read_dir(target.parent().unwrap())
            .unwrap()
            .all(|e| !e.unwrap().file_name().to_string_lossy().starts_with(".tmp-")));

        let first = cache.flight("k".into()).await;
        let waiting = {
            let cache = cache.clone();
            tokio::spawn(async move { cache.flight("k".into()).await })
        };
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!waiting.is_finished(), "second flight waits for the first");
        drop(first);
        drop(waiting.await.unwrap());
        assert!(cache.flights.lock().unwrap().is_empty());
        fs::remove_dir_all(dir).unwrap();
    }
}
