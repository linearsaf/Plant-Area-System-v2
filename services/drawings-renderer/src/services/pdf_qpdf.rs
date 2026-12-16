use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use tokio::process::Command;
use uuid::Uuid;

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    async fn create() -> std::io::Result<Self> {
        let dir = std::env::temp_dir().join(format!("renderer-qpdf-{}", Uuid::new_v4()));
        tokio::fs::create_dir_all(&dir).await?;
        Ok(Self { path: dir })
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

/// Runs `qpdf --stream-data=compress --recompress-flate --compression-level=9 --object-streams=generate --linearize`
/// in an isolated directory with cleared env. Returns `None` if qpdf is missing, times out, or fails.
pub async fn linearize_pdf(input: &[u8], qpdf_bin: &str, timeout: Duration) -> Option<Vec<u8>> {
    let guard = TempDirGuard::create().await.ok()?;
    let in_path = guard.path.join("in.pdf");
    let out_path = guard.path.join("out.pdf");
    tokio::fs::write(&in_path, input).await.ok()?;

    let mut cmd = Command::new(qpdf_bin);
    cmd.env_clear();
    if let Ok(path_env) = std::env::var("PATH") {
        cmd.env("PATH", path_env);
    }
    if let Ok(tmpdir_env) = std::env::var("TMPDIR") {
        cmd.env("TMPDIR", tmpdir_env);
    }
    cmd.args([
        "--stream-data=compress",
        "--recompress-flate",
        "--compression-level=9",
        "--object-streams=generate",
        "--linearize",
        "--",
    ])
    .arg(&in_path)
    .arg(&out_path)
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .kill_on_drop(true);

    let child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            if e.kind() == std::io::ErrorKind::NotFound {
                tracing::warn!(qpdf_bin, "qpdf binary not found");
            } else {
                tracing::warn!(error = %e, "failed to spawn qpdf");
            }
            return None;
        }
    };

    let output = match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(Ok(out)) => out,
        Ok(Err(e)) => {
            tracing::warn!(error = %e, "qpdf process failed");
            return None;
        }
        Err(_) => {
            tracing::warn!("qpdf timed out");
            return None;
        }
    };

    // qpdf returns 0 on clean success and 3 on success with minor non-fatal warnings.
    if !matches!(output.status.code(), Some(0) | Some(3)) {
        let stderr = String::from_utf8_lossy(&output.stderr);
        tracing::warn!(
            code = ?output.status.code(),
            stderr = %stderr.chars().take(300).collect::<String>(),
            "qpdf exited with error"
        );
        return None;
    }

    let bytes = tokio::fs::read(&out_path).await.ok()?;
    if bytes.is_empty() || !bytes.starts_with(b"%PDF-") {
        return None;
    }
    drop(guard);
    Some(bytes)
}
