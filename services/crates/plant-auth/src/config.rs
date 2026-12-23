/// Auth runtime configuration passed from `plant-worker` into `plant-auth` handlers.
#[derive(Clone, Debug, Default)]
pub struct AuthConfig {
    pub public_origin: Option<String>,
    pub yolo_admin_emails: String,
    pub allow_portal_admin_app_status: bool,
    pub secure_cookies: bool,
}

impl AuthConfig {
    pub fn from_values(
        public_origin: Option<String>,
        yolo_admin_emails: String,
        allow_portal_admin_app_status: bool,
    ) -> Self {
        let secure_cookies = public_origin
            .as_deref()
            .is_some_and(|o| o.starts_with("https://"));
        Self {
            public_origin,
            yolo_admin_emails,
            allow_portal_admin_app_status,
            secure_cookies,
        }
    }
}
