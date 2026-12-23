use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::{DateTime, Utc};
use plant_common::errors::AppError;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BagCursor {
    pub at: String,
    pub id: String,
}

pub fn encode_cursor(at: &str, id: &str) -> String {
    let raw = serde_json::json!({ "at": at, "id": id }).to_string();
    URL_SAFE_NO_PAD.encode(raw.as_bytes())
}

pub fn decode_cursor(value: Option<&str>) -> Result<Option<(DateTime<Utc>, String)>, AppError> {
    let Some(raw) = value.filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if raw.len() > 256 {
        return Err(AppError::bad_request("Cursor tidak valid."));
    }
    let bytes = URL_SAFE_NO_PAD
        .decode(raw)
        .map_err(|_| AppError::bad_request("Cursor tidak valid."))?;
    let parsed: BagCursor =
        serde_json::from_slice(&bytes).map_err(|_| AppError::bad_request("Cursor tidak valid."))?;
    let dt = DateTime::parse_from_rfc3339(&parsed.at)
        .map(|d| d.with_timezone(&Utc))
        .map_err(|_| AppError::bad_request("Cursor tidak valid."))?;
    if parsed.id.is_empty()
        || parsed.id.len() > 64
        || !parsed
            .id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err(AppError::bad_request("Cursor tidak valid."));
    }
    Ok(Some((dt, parsed.id)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bag_cursor_roundtrips_and_rejects_malformed() {
        let cur = encode_cursor("2026-12-01T10:00:00.000Z", "batch-123");
        let (dt, id) = decode_cursor(Some(&cur)).unwrap().unwrap();
        assert_eq!(
            dt.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            "2026-12-01T10:00:00.000Z"
        );
        assert_eq!(id, "batch-123");
        assert!(decode_cursor(None).unwrap().is_none());
        assert!(decode_cursor(Some("not-base64!")).is_err());
        assert!(decode_cursor(Some(&"a".repeat(260))).is_err());
    }
}
