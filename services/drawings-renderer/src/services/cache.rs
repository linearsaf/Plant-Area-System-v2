// Tiered cache: byte-bounded moka L1 memory cache + bounded LRU disk cache (`pdfs/{sha}.pdf` and
// `tiles/{sha}/*`). Disk reads/writes/metadata checks are async or offloaded via `spawn_blocking`,
// hits refresh mtime with debouncing, and tracked byte counters avoid full-tree scans on writes.
use std::collections::HashMap;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use bytes::Bytes;
use moka::future::Cache as MokaCache;
use tokio::sync::Mutex as AsyncMutex;

use crate::models::drawings::{Pages, SlotResult};

const TOUCH_DEBOUNCE: Duration = Duration::from_secs(60);
const MAX_SINGLE_WEBP_MEM_BYTES: usize = 2 * 1024 * 1024;
const EVICT_HYSTERESIS_NUM: u64 = 85;
const EVICT_HYSTERESIS_DEN: u64 = 100;

#[derive(Clone)]
pub enum MemEntry {
    Pages { pages: Arc<Pages>, json: Bytes },
    Webp(Bytes),
    Slot(SlotResult),
}

impl MemEntry {
    pub fn weight_bytes(&self, key: &str) -> u32 {
        let payload = match self {
            MemEntry::Pages { pages, json } => {
                json.len()
                    + pages.pages.len() * std::mem::size_of::<crate::models::drawings::PageInfo>()
                    + 128
            }
            MemEntry::Webp(bytes) => bytes.len() + 32,
            MemEntry::Slot(_) => std::mem::size_of::<SlotResult>() + 32,
        };
        let total = key.len().saturating_add(payload).max(1);
        total.min(u32::MAX as usize) as u32
    }
}

struct EvictGuard<'a>(&'a AtomicBool);

impl Drop for EvictGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

pub struct Cache {
    pub root: PathBuf,
    pdf_max: u64,
    tile_max: u64,
    memory_max: u64,
    eviction_min_interval: Duration,
    pdf_disk_bytes: AtomicU64,
    tile_disk_bytes: AtomicU64,
    last_evict: Mutex<Option<Instant>>,
    seq: AtomicU64,
    flights: Mutex<HashMap<String, Arc<AsyncMutex<()>>>>,
    evicting: AtomicBool,
    memory: MokaCache<String, MemEntry>,
}

impl Cache {
    pub async fn open(
        root: PathBuf,
        pdf_max: u64,
        tile_max: u64,
        memory_max: u64,
        eviction_min_interval: Duration,
    ) -> std::io::Result<Self> {
        let init_root = root.clone();
        let (pdf_bytes, tile_bytes) =
            tokio::task::spawn_blocking(move || -> std::io::Result<(u64, u64)> {
                fs::create_dir_all(init_root.join("pdfs"))?;
                fs::create_dir_all(init_root.join("tiles"))?;
                Ok((
                    dir_total_bytes(&init_root.join("pdfs")),
                    dir_total_bytes(&init_root.join("tiles")),
                ))
            })
            .await
            .map_err(std::io::Error::other)??;

        let memory = MokaCache::builder()
            .max_capacity(memory_max)
            .weigher(|k: &String, v: &MemEntry| v.weight_bytes(k))
            .build();

        Ok(Self {
            root,
            pdf_max,
            tile_max,
            memory_max,
            eviction_min_interval,
            pdf_disk_bytes: AtomicU64::new(pdf_bytes),
            tile_disk_bytes: AtomicU64::new(tile_bytes),
            last_evict: Mutex::new(None),
            seq: AtomicU64::new(0),
            flights: Mutex::new(HashMap::new()),
            evicting: AtomicBool::new(false),
            memory,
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

    pub async fn get_pages(&self, sha: &str) -> Option<(Arc<Pages>, Bytes)> {
        let key = format!("meta:{sha}");
        match self.memory.get(&key).await {
            Some(MemEntry::Pages { pages, json }) => Some((pages, json)),
            _ => None,
        }
    }

    pub async fn put_pages(&self, sha: &str, pages: Arc<Pages>, json: Bytes) {
        let key = format!("meta:{sha}");
        let entry = MemEntry::Pages { pages, json };
        if u64::from(entry.weight_bytes(&key)) <= self.memory_max / 4 {
            self.memory.insert(key, entry).await;
        }
    }

    pub async fn get_webp(&self, key: &str) -> Option<Bytes> {
        match self.memory.get(key).await {
            Some(MemEntry::Webp(bytes)) => Some(bytes),
            _ => None,
        }
    }

    pub async fn put_webp(&self, key: String, bytes: Bytes) {
        if bytes.len() <= MAX_SINGLE_WEBP_MEM_BYTES && (bytes.len() as u64) <= self.memory_max / 4 {
            self.memory.insert(key, MemEntry::Webp(bytes)).await;
        }
    }

    pub async fn get_slot(&self, key: &str) -> Option<SlotResult> {
        match self.memory.get(key).await {
            Some(MemEntry::Slot(slot)) => Some(slot),
            _ => None,
        }
    }

    pub async fn put_slot(&self, key: String, slot: SlotResult) {
        let entry = MemEntry::Slot(slot);
        if u64::from(entry.weight_bytes(&key)) <= self.memory_max / 4 {
            self.memory.insert(key, entry).await;
        }
    }

    /// Reads a cached file asynchronously and refreshes mtime off the async worker when stale.
    pub async fn read(&self, path: &Path) -> Option<Bytes> {
        let meta = tokio::fs::metadata(path).await.ok()?;
        if !meta.is_file() {
            return None;
        }
        let bytes = tokio::fs::read(path).await.ok()?;
        touch_if_stale(path, meta.modified().ok()).await;
        Some(Bytes::from(bytes))
    }

    /// True when the file exists; refreshes mtime asynchronously when stale.
    pub async fn exists(&self, path: &Path) -> bool {
        let Ok(meta) = tokio::fs::metadata(path).await else {
            return false;
        };
        if !meta.is_file() {
            return false;
        }
        touch_if_stale(path, meta.modified().ok()).await;
        true
    }

    pub async fn write_tile(&self, path: &Path, bytes: &[u8]) -> std::io::Result<()> {
        let dir = path.parent().expect("cache paths have a parent");
        tokio::fs::create_dir_all(dir).await?;
        let old_size = tokio::fs::metadata(path)
            .await
            .ok()
            .filter(|m| m.is_file())
            .map(|m| m.len())
            .unwrap_or(0);
        let temporary = self.temporary(dir);
        let result = async {
            tokio::fs::write(&temporary, bytes).await?;
            tokio::fs::rename(&temporary, path).await
        }
        .await;
        if result.is_err() {
            let _ = tokio::fs::remove_file(&temporary).await;
        } else {
            self.record_tile_size_delta(old_size, bytes.len() as u64);
        }
        result
    }

    pub async fn commit_pdf_temp(
        self: &Arc<Self>,
        sha: &str,
        temporary: &Path,
        new_size: u64,
    ) -> std::io::Result<bool> {
        let target = self.pdf_path(sha);
        if let Some(dir) = target.parent() {
            tokio::fs::create_dir_all(dir).await?;
        }
        let existing_meta = tokio::fs::metadata(&target)
            .await
            .ok()
            .filter(|m| m.is_file());
        let old_size = existing_meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let existed = existing_meta.is_some();
        tokio::fs::rename(temporary, &target).await?;
        self.record_pdf_size_delta(old_size, new_size);
        self.schedule_eviction();
        Ok(existed)
    }

    pub async fn write_pdf(self: &Arc<Self>, sha: &str, bytes: &[u8]) -> std::io::Result<bool> {
        let target = self.pdf_path(sha);
        let dir = target.parent().expect("pdfs dir");
        tokio::fs::create_dir_all(dir).await?;
        let temporary = self.temporary(dir);
        if let Err(err) = tokio::fs::write(&temporary, bytes).await {
            let _ = tokio::fs::remove_file(&temporary).await;
            return Err(err);
        }
        match self
            .commit_pdf_temp(sha, &temporary, bytes.len() as u64)
            .await
        {
            Ok(existed) => Ok(existed),
            Err(err) => {
                let _ = tokio::fs::remove_file(&temporary).await;
                Err(err)
            }
        }
    }

    pub fn record_pdf_size_delta(&self, old_size: u64, new_size: u64) {
        update_byte_counter(&self.pdf_disk_bytes, old_size, new_size);
    }

    pub fn record_tile_size_delta(&self, old_size: u64, new_size: u64) {
        update_byte_counter(&self.tile_disk_bytes, old_size, new_size);
    }

    #[cfg(test)]
    pub fn tracked_pdf_bytes(&self) -> u64 {
        self.pdf_disk_bytes.load(Ordering::Acquire)
    }

    #[cfg(test)]
    pub fn tracked_tile_bytes(&self) -> u64 {
        self.tile_disk_bytes.load(Ordering::Acquire)
    }

    #[cfg(test)]
    pub fn memory_weighted_size(&self) -> u64 {
        self.memory.weighted_size()
    }

    #[cfg(test)]
    pub async fn run_pending_tasks(&self) {
        self.memory.run_pending_tasks().await;
    }

    /// Serializes work on one key (render key, slot key, or document); held until dropped.
    pub async fn flight(self: &Arc<Self>, key: String) -> Flight {
        let lock = self
            .flights
            .lock()
            .expect("flight map")
            .entry(key.clone())
            .or_default()
            .clone();
        let guard = lock.clone().lock_owned().await;
        Flight {
            cache: self.clone(),
            key,
            lock,
            _guard: guard,
        }
    }

    /// Schedules background eviction only when tracked disk counters exceed limits (with throttle).
    pub fn schedule_eviction(self: &Arc<Self>) {
        let pdf_bytes = self.pdf_disk_bytes.load(Ordering::Acquire);
        let tile_bytes = self.tile_disk_bytes.load(Ordering::Acquire);
        let pdf_over = pdf_bytes > self.pdf_max;
        let tile_over = tile_bytes > self.tile_max;
        if !pdf_over && !tile_over {
            return;
        }
        let severe = pdf_bytes > self.pdf_max.saturating_mul(11) / 10
            || tile_bytes > self.tile_max.saturating_mul(11) / 10;
        if !severe {
            let recent = self
                .last_evict
                .lock()
                .expect("last_evict")
                .is_some_and(|t| t.elapsed() < self.eviction_min_interval);
            if recent {
                return;
            }
        }
        if self.evicting.swap(true, Ordering::AcqRel) {
            return;
        }
        let cache = self.clone();
        tokio::task::spawn_blocking(move || {
            let _guard = EvictGuard(&cache.evicting);
            let pdf_target = ((cache.pdf_max * EVICT_HYSTERESIS_NUM) / EVICT_HYSTERESIS_DEN).max(1);
            let tile_target =
                ((cache.tile_max * EVICT_HYSTERESIS_NUM) / EVICT_HYSTERESIS_DEN).max(1);
            if cache.pdf_disk_bytes.load(Ordering::Acquire) > cache.pdf_max {
                let remaining = evict_to(&cache.root.join("pdfs"), cache.pdf_max, pdf_target);
                cache.pdf_disk_bytes.store(remaining, Ordering::Release);
            }
            if cache.tile_disk_bytes.load(Ordering::Acquire) > cache.tile_max {
                let remaining = evict_to(&cache.root.join("tiles"), cache.tile_max, tile_target);
                cache.tile_disk_bytes.store(remaining, Ordering::Release);
            }
            if let Ok(mut last) = cache.last_evict.lock() {
                *last = Some(Instant::now());
            }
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
            && flights
                .get(&self.key)
                .is_some_and(|l| Arc::ptr_eq(l, &self.lock))
        {
            flights.remove(&self.key);
        }
    }
}

fn update_byte_counter(counter: &AtomicU64, old_size: u64, new_size: u64) {
    let _ = counter.fetch_update(Ordering::AcqRel, Ordering::Acquire, |current| {
        Some(current.saturating_sub(old_size).saturating_add(new_size))
    });
}

async fn touch_if_stale(path: &Path, modified: Option<SystemTime>) {
    let stale = match modified {
        Some(ts) => SystemTime::now()
            .duration_since(ts)
            .map(|d| d >= TOUCH_DEBOUNCE)
            .unwrap_or(true),
        None => true,
    };
    if stale {
        let path = path.to_path_buf();
        let _ = tokio::task::spawn_blocking(move || touch(&path)).await;
    }
}

fn touch(path: &Path) {
    if let Ok(file) = File::options().write(true).open(path) {
        let _ = file.set_modified(SystemTime::now());
    }
}

fn dir_total_bytes(dir: &Path) -> u64 {
    let mut files = Vec::new();
    collect(dir, 0, &mut files);
    files.iter().map(|(_, size, _)| *size).sum()
}

/// Removes the oldest files under `dir` until total <= `target_bytes` whenever total > `trigger_bytes`.
pub fn evict_to(dir: &Path, trigger_bytes: u64, target_bytes: u64) -> u64 {
    let mut files = Vec::new();
    collect(dir, 0, &mut files);
    let mut total: u64 = files.iter().map(|(_, size, _)| size).sum();
    if total <= trigger_bytes {
        return total;
    }
    let target = target_bytes.min(trigger_bytes);
    files.sort_by_key(|(_, _, modified)| *modified);
    for (path, size, _) in files {
        if total <= target {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
    total
}

/// Removes the oldest files under `dir` (two levels deep) until the total fits `max_bytes`.
#[cfg(test)]
pub fn evict(dir: &Path, max_bytes: u64) -> u64 {
    evict_to(dir, max_bytes, max_bytes)
}

fn collect(dir: &Path, depth: u8, out: &mut Vec<(PathBuf, u64, SystemTime)>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() && depth == 0 {
            collect(&entry.path(), 1, out);
        } else if meta.is_file() && !entry.file_name().to_string_lossy().starts_with(".tmp-") {
            out.push((
                entry.path(),
                meta.len(),
                meta.modified().unwrap_or(SystemTime::UNIX_EPOCH),
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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

    #[tokio::test]
    async fn a_hit_refreshes_recency() {
        let dir = scratch("touch");
        let cache = Arc::new(
            Cache::open(
                dir.clone(),
                1 << 20,
                1 << 20,
                1 << 20,
                Duration::from_secs(1),
            )
            .await
            .unwrap(),
        );
        let a = cache.tile_dir("x").join("a.webp");
        let b = cache.tile_dir("x").join("b.webp");
        file(&a, 100, 300);
        file(&b, 100, 200);
        assert!(cache.read(&a).await.is_some());
        evict(&cache.root.join("tiles"), 100);
        assert!(a.exists());
        assert!(!b.exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn atomic_write_and_single_flight() {
        let dir = scratch("flight");
        let cache = Arc::new(
            Cache::open(
                dir.clone(),
                1 << 20,
                1 << 20,
                1 << 20,
                Duration::from_secs(1),
            )
            .await
            .unwrap(),
        );
        let target = cache.tile_dir(&"a".repeat(64)).join("p1_preview.webp");
        cache.write_tile(&target, b"RIFF").await.unwrap();
        assert_eq!(cache.tracked_tile_bytes(), 4);
        cache.record_pdf_size_delta(0, 512);
        assert_eq!(cache.tracked_pdf_bytes(), 512);
        assert_eq!(cache.read(&target).await.unwrap().as_ref(), b"RIFF");
        assert!(fs::read_dir(target.parent().unwrap()).unwrap().all(|e| {
            !e.unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with(".tmp-")
        }));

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

    #[tokio::test]
    async fn moka_memory_cache_is_byte_bounded() {
        let dir = scratch("moka-bound");
        let max_mem = 2048_u64;
        let cache = Arc::new(
            Cache::open(
                dir.clone(),
                1 << 20,
                1 << 20,
                max_mem,
                Duration::from_secs(1),
            )
            .await
            .unwrap(),
        );
        // 4 entries of 500 bytes (> 2048 total once keys + struct overhead are weighted), each <= max_mem / 4?
        // 2048 / 4 = 512 bytes max single entry. Use 400-byte entries inserted 8 times.
        let payload = Bytes::from(vec![7u8; 400]);
        for i in 0..8 {
            cache.put_webp(format!("tile-{i}"), payload.clone()).await;
        }
        cache.run_pending_tasks().await;
        assert!(
            cache.memory_weighted_size() <= max_mem,
            "weighted size {} exceeded {}",
            cache.memory_weighted_size(),
            max_mem
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn tracked_eviction_skips_when_under_limit_and_evicts_to_hysteresis_when_over() {
        let dir = scratch("tracked-evict");
        // Set tile_max = 1000 bytes.
        let cache = Arc::new(
            Cache::open(dir.clone(), 10_000, 1000, 1 << 20, Duration::from_secs(15))
                .await
                .unwrap(),
        );
        // Write an untracked stale file directly? No, tracked counter is 0, so schedule_eviction should NOT scan/remove it!
        let untracked = cache.tile_dir("untracked").join("ghost.webp");
        file(&untracked, 2000, 500);
        cache.schedule_eviction();
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(
            untracked.exists(),
            "fast-path should not scan disk when tracked bytes <= limit"
        );

        // Remove the untracked file and test real tracked writes exceeding 1000 bytes (target 85% = 850).
        fs::remove_file(&untracked).unwrap();
        let t1 = cache.tile_dir("s").join("1.webp");
        let t2 = cache.tile_dir("s").join("2.webp");
        let t3 = cache.tile_dir("s").join("3.webp");
        cache.write_tile(&t1, &vec![1u8; 450]).await.unwrap();
        File::options()
            .write(true)
            .open(&t1)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(300))
            .unwrap();
        cache.write_tile(&t2, &vec![2u8; 450]).await.unwrap();
        File::options()
            .write(true)
            .open(&t2)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(200))
            .unwrap();
        cache.write_tile(&t3, &vec![3u8; 450]).await.unwrap();
        assert_eq!(cache.tracked_tile_bytes(), 1350);

        cache.schedule_eviction();
        for _ in 0..40 {
            if !cache.evicting.load(Ordering::Acquire) && cache.tracked_tile_bytes() <= 850 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(cache.tracked_tile_bytes() <= 850);
        assert!(!t1.exists());
        assert!(!t2.exists());
        assert!(t3.exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
