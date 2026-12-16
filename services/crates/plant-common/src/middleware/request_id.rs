use axum::{extract::Request, http::HeaderValue, middleware::Next, response::Response};
use tracing::Instrument;
use uuid::Uuid;

pub const REQUEST_ID_HEADER: &str = "x-request-id";

tokio::task_local! {
    static CURRENT_REQUEST_ID: String;
}

pub fn current_request_id() -> String {
    CURRENT_REQUEST_ID
        .try_with(Clone::clone)
        .unwrap_or_else(|_| Uuid::new_v4().to_string())
}

fn sanitize_request_id(raw: Option<&str>) -> String {
    if let Some(value) = raw {
        let bytes = value.as_bytes();
        if !bytes.is_empty()
            && bytes.len() <= 128
            && bytes.iter().all(|b| (0x21..=0x7e).contains(b))
        {
            return value.to_string();
        }
    }
    Uuid::new_v4().to_string()
}

pub async fn request_id_middleware(request: Request, next: Next) -> Response {
    let incoming = request
        .headers()
        .get(REQUEST_ID_HEADER)
        .and_then(|v| v.to_str().ok());
    let id = sanitize_request_id(incoming);
    let span = tracing::info_span!(
        "http_request",
        request_id = %id,
        method = %request.method(),
        path = %request.uri().path(),
    );
    let mut response = CURRENT_REQUEST_ID
        .scope(id.clone(), next.run(request).instrument(span))
        .await;
    if let Ok(value) = HeaderValue::from_str(&id) {
        response.headers_mut().insert(REQUEST_ID_HEADER, value);
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_valid_request_ids_and_replaces_invalid_ones() {
        assert_eq!(sanitize_request_id(Some("req-123_abc")), "req-123_abc");
        let generated_empty = sanitize_request_id(Some(""));
        assert!(Uuid::parse_str(&generated_empty).is_ok());
        let generated_space = sanitize_request_id(Some("bad id with space"));
        assert!(Uuid::parse_str(&generated_space).is_ok());
        let generated_ctrl = sanitize_request_id(Some("bad\nid"));
        assert!(Uuid::parse_str(&generated_ctrl).is_ok());
        let too_long = "x".repeat(129);
        let generated_long = sanitize_request_id(Some(&too_long));
        assert!(Uuid::parse_str(&generated_long).is_ok());
    }
}
