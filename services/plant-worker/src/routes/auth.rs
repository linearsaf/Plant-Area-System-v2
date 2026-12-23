use axum::routing::{get, patch, post};
use axum::{Router, middleware};
use tower_http::limit::RequestBodyLimitLayer;

use plant_common::middleware::service_token::require_token_forbidden;

use crate::handlers::auth;
use crate::state::AppState;

pub fn router(state: AppState) -> Router<AppState> {
    let internal = Router::new()
        .route("/auth/internal/verify", get(auth::internal_verify))
        .route("/auth/internal/session", get(auth::internal_session))
        .route("/auth/internal/directory", get(auth::internal_directory))
        .route(
            "/auth/internal/search-settings",
            get(auth::internal_get_search_settings)
                .put(auth::internal_put_search_settings)
                .post(auth::internal_post_search_settings),
        )
        .layer(RequestBodyLimitLayer::new(256 * 1024))
        .layer(middleware::from_fn_with_state(
            state,
            require_token_forbidden::<AppState>,
        ));

    let public_api = Router::new()
        .route("/auth/api/sign-in/email", post(auth::sign_in_email))
        .route("/auth/api/sign-out", post(auth::sign_out))
        .route(
            "/auth/api/{*rest}",
            get(auth::auth_api_not_found).post(auth::auth_api_not_found),
        )
        .layer(RequestBodyLimitLayer::new(4 * 1024));

    let manage_standard = Router::new()
        .route("/auth/manage/me", get(auth::manage_me))
        .route("/auth/manage/profile", post(auth::manage_profile))
        .route("/api/profile", post(auth::manage_profile))
        .route("/auth/manage/password", post(auth::manage_change_password))
        .route(
            "/auth/manage/admin/users",
            get(auth::manage_list_users).post(auth::manage_create_user),
        )
        .route(
            "/api/admin/users",
            get(auth::manage_list_users).post(auth::manage_create_user),
        )
        .route(
            "/auth/manage/admin/users/{id}/access",
            post(auth::manage_user_access),
        )
        .route(
            "/api/admin/users/{id}/access",
            post(auth::manage_user_access),
        )
        .route(
            "/auth/manage/admin/users/{id}/grant",
            post(auth::manage_user_bag_grant),
        )
        .route(
            "/api/admin/users/{id}/grant",
            post(auth::manage_user_bag_grant),
        )
        .route(
            "/auth/manage/admin/users/{id}/grants/{app_id}",
            post(auth::manage_user_app_grant),
        )
        .route(
            "/api/admin/users/{id}/grants/{app_id}",
            post(auth::manage_user_app_grant),
        )
        .route(
            "/auth/manage/admin/users/{id}/password",
            post(auth::manage_user_reset_password),
        )
        .route(
            "/api/admin/users/{id}/password",
            post(auth::manage_user_reset_password),
        )
        .route(
            "/auth/manage/admin/users/{id}/profile",
            post(auth::manage_user_profile),
        )
        .route(
            "/api/admin/users/{id}/profile",
            post(auth::manage_user_profile),
        )
        .route(
            "/auth/manage/admin/applications",
            get(auth::manage_list_applications),
        )
        .route(
            "/api/admin/applications",
            get(auth::manage_list_applications),
        )
        .route(
            "/auth/manage/admin/applications/{id}",
            post(auth::manage_set_application_status),
        )
        .route(
            "/api/admin/applications/{id}",
            post(auth::manage_set_application_status),
        )
        .route("/auth/manage/admin/audit", get(auth::manage_audit))
        .route("/api/admin/audit", get(auth::manage_audit))
        .layer(RequestBodyLimitLayer::new(8 * 1024));

    let manage_yolo = Router::new()
        .route(
            "/auth/manage/admin/yolo/tables",
            get(auth::manage_yolo_tables),
        )
        .route("/api/admin/yolo/tables", get(auth::manage_yolo_tables))
        .route(
            "/auth/manage/admin/yolo/utilities",
            get(auth::manage_yolo_utilities),
        )
        .route(
            "/api/admin/yolo/utilities",
            get(auth::manage_yolo_utilities),
        )
        .route(
            "/auth/manage/admin/yolo/tables/{table}/rows",
            get(auth::manage_yolo_browse_table),
        )
        .route(
            "/api/admin/yolo/tables/{table}/rows",
            get(auth::manage_yolo_browse_table),
        )
        .route(
            "/auth/manage/admin/yolo/tables/{table}/update",
            post(auth::manage_yolo_update_table),
        )
        .route(
            "/api/admin/yolo/tables/{table}/update",
            post(auth::manage_yolo_update_table),
        )
        .route(
            "/auth/manage/admin/yolo/tables/{table}/delete",
            post(auth::manage_yolo_delete_table),
        )
        .route(
            "/api/admin/yolo/tables/{table}/delete",
            post(auth::manage_yolo_delete_table),
        )
        .route(
            "/auth/manage/admin/yolo/utilities/{id}",
            post(auth::manage_yolo_run_utility),
        )
        .route(
            "/api/admin/yolo/utilities/{id}",
            post(auth::manage_yolo_run_utility),
        )
        .route(
            "/auth/manage/admin/yolo/users/preview-delete",
            post(auth::manage_yolo_preview_delete_users),
        )
        .route(
            "/api/admin/yolo/users/preview-delete",
            post(auth::manage_yolo_preview_delete_users),
        )
        .route(
            "/auth/manage/admin/yolo/users/delete",
            post(auth::manage_yolo_delete_users),
        )
        .route(
            "/api/admin/yolo/users/delete",
            post(auth::manage_yolo_delete_users),
        )
        .route(
            "/auth/manage/admin/yolo/users/revoke-sessions",
            post(auth::manage_yolo_revoke_sessions),
        )
        .route(
            "/api/admin/yolo/users/revoke-sessions",
            post(auth::manage_yolo_revoke_sessions),
        )
        .route(
            "/auth/manage/admin/yolo/users/{id}",
            patch(auth::manage_yolo_update_user),
        )
        .route(
            "/api/admin/yolo/users/{id}",
            patch(auth::manage_yolo_update_user),
        )
        .route(
            "/auth/manage/admin/yolo/login-attempts/clear",
            post(auth::manage_yolo_clear_login_attempts),
        )
        .route(
            "/api/admin/yolo/login-attempts/clear",
            post(auth::manage_yolo_clear_login_attempts),
        )
        .layer(RequestBodyLimitLayer::new(64 * 1024));

    Router::new()
        .merge(internal)
        .merge(public_api)
        .merge(manage_standard)
        .merge(manage_yolo)
}
