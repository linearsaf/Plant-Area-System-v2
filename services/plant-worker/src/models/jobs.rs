use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EnqueuePreviewWarmRequest {
    pub sha256: String,
    pub storage_key: String,
}

#[derive(Debug, Serialize)]
pub struct EnqueuePreviewWarmResponse {
    pub ok: bool,
    pub queued: bool,
}
