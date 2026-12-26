// Auth session lookup via AUTH_INTERNAL_URL + pure RBAC helpers matching @plant/contracts.
use std::time::Duration;

use axum::http::{HeaderMap, header};
use plant_common::errors::AppError;
use plant_common::middleware::service_token::TOKEN_HEADER;
use serde::Deserialize;

use crate::models::auth::{CasGrantAreas, Grant, Identity};
use crate::state::AppState;

const AUTH_REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

pub use plant_auth::models::CAS_AREA_IDS;

#[derive(Deserialize)]
struct AuthErrorBody {
    error: Option<String>,
    code: Option<String>,
}

/// Resolves the caller's live Identity.
/// Delegates to `fetch_full_identity` (in-process DB when configured, or `AUTH_INTERNAL_URL`)
/// and projects the lightweight domain fields.
pub async fn fetch_identity(state: &AppState, headers: &HeaderMap) -> Result<Identity, AppError> {
    let full = fetch_full_identity(state, headers)
        .await
        .map_err(|err| match err {
            AppError::Forbidden {
                message,
                code: "PASSWORD_CHANGE_REQUIRED",
            } => AppError::unauthenticated(message, "PASSWORD_CHANGE_REQUIRED"),
            other => other,
        })?;
    Ok(Identity {
        id: full.id,
        name: full.name,
        must_change_password: full.must_change_password,
        grants: full
            .grants
            .into_iter()
            .map(|g| match g {
                plant_auth::models::Grant::BagFilter { role, equipment } => {
                    Grant::BagFilter { role, equipment }
                }
                plant_auth::models::Grant::Consumables { role } => Grant::Consumables { role },
                plant_auth::models::Grant::Drawings { role } => Grant::Drawings { role },
                plant_auth::models::Grant::CompressedAir { role, areas } => Grant::CompressedAir {
                    role,
                    areas: match areas {
                        plant_auth::models::CasGrantAreas::All(v) => CasGrantAreas::All(v),
                        plant_auth::models::CasGrantAreas::List(l) => CasGrantAreas::List(l),
                    },
                },
            })
            .collect(),
    })
}

#[derive(Deserialize)]
struct FullSessionEnvelope {
    identity: plant_auth::models::Identity,
}

/// Resolves the caller's full `plant_auth::models::Identity` (including `email`, `portal_admin`,
/// and `yolo_admin`) for fail-closed YOLO-MODE authorization.
pub async fn fetch_full_identity(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<plant_auth::models::Identity, AppError> {
    let cookie = headers
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");

    if let Some(auth_pool) = state.db.auth.as_ref() {
        return plant_auth::db::identity_for_cookie(
            auth_pool,
            &state.config.auth_config(),
            cookie,
            false,
        )
        .await;
    }

    let base = state.config.auth_internal_url.as_deref().ok_or_else(|| {
        AppError::unavailable(
            "Konfigurasi autentikasi belum tersedia.",
            "AUTH_UNAVAILABLE",
        )
    })?;

    let url = format!("{base}/auth/internal/session");
    let response = state
        .http
        .get(&url)
        .header(header::COOKIE, cookie)
        .header(TOKEN_HEADER, &state.config.service_token)
        .timeout(AUTH_REQUEST_TIMEOUT)
        .send()
        .await
        .map_err(|_| {
            AppError::unavailable("Layanan autentikasi tidak tersedia.", "AUTH_UNAVAILABLE")
        })?;

    let status = response.status();
    if !status.is_success() {
        let parsed = response.json::<AuthErrorBody>().await.ok();
        let message = parsed
            .as_ref()
            .and_then(|b| b.error.clone())
            .filter(|m| !m.trim().is_empty());
        let remote_code = parsed.as_ref().and_then(|b| b.code.as_deref());

        if status.as_u16() == 401 {
            let code = match remote_code {
                Some("PASSWORD_CHANGE_REQUIRED") => "PASSWORD_CHANGE_REQUIRED",
                _ => "UNAUTHENTICATED",
            };
            return Err(AppError::unauthenticated(
                message
                    .unwrap_or_else(|| "Silakan login atau ganti password sementara.".to_string()),
                code,
            ));
        }
        if status.as_u16() == 403 {
            let code = match remote_code {
                Some("PASSWORD_CHANGE_REQUIRED") => "PASSWORD_CHANGE_REQUIRED",
                _ => "FORBIDDEN",
            };
            return Err(AppError::forbidden(
                message.unwrap_or_else(|| "Akses aplikasi belum diberikan.".to_string()),
                code,
            ));
        }
        return Err(AppError::unavailable(
            "Autentikasi tidak tersedia.",
            "AUTH_UNAVAILABLE",
        ));
    }

    let envelope = response
        .json::<FullSessionEnvelope>()
        .await
        .map_err(|_| AppError::unavailable("Autentikasi tidak tersedia.", "AUTH_UNAVAILABLE"))?;
    Ok(envelope.identity)
}

/// Validates Bag Filter read access (`hasPermission(identity, 'read', code)`).
/// Returns `(allowed_equipment_codes, read_only)`.
pub fn bag_read_scope(
    identity: &Identity,
    code: Option<&str>,
) -> Result<(Vec<String>, bool), AppError> {
    if identity.must_change_password {
        return Err(AppError::forbidden(
            "Akses aplikasi atau equipment belum diberikan.",
            "FORBIDDEN",
        ));
    }
    let Some((role, equipment)) = identity.grants.iter().find_map(|g| match g {
        Grant::BagFilter { role, equipment } => Some((role.as_str(), equipment)),
        _ => None,
    }) else {
        return Err(AppError::forbidden(
            "Akses aplikasi atau equipment belum diberikan.",
            "FORBIDDEN",
        ));
    };

    if !matches!(role, "viewer" | "operator" | "admin") || equipment.is_empty() {
        return Err(AppError::forbidden(
            "Akses aplikasi atau equipment belum diberikan.",
            "FORBIDDEN",
        ));
    }
    if let Some(target) = code
        && !equipment.iter().any(|c| c == target)
    {
        return Err(AppError::forbidden(
            "Akses aplikasi atau equipment belum diberikan.",
            "FORBIDDEN",
        ));
    }
    Ok((equipment.clone(), role == "viewer"))
}

/// Validates Bag Filter write (`operator` | `admin`) or cancel (`admin`) access on an equipment code.
pub fn bag_mutation_scope(identity: &Identity, action: &str, code: &str) -> Result<(), AppError> {
    if identity.must_change_password {
        return Err(AppError::forbidden(
            "Akses aplikasi atau equipment belum diberikan.",
            "FORBIDDEN",
        ));
    }
    let Some((role, equipment)) = identity.grants.iter().find_map(|g| match g {
        Grant::BagFilter { role, equipment } => Some((role.as_str(), equipment)),
        _ => None,
    }) else {
        return Err(AppError::forbidden(
            "Akses aplikasi atau equipment belum diberikan.",
            "FORBIDDEN",
        ));
    };
    let allowed = match action {
        "write" => matches!(role, "operator" | "admin"),
        "cancel" => role == "admin",
        _ => false,
    };
    if !allowed || !equipment.iter().any(|c| c == code) {
        return Err(AppError::forbidden(
            "Akses aplikasi atau equipment belum diberikan.",
            "FORBIDDEN",
        ));
    }
    Ok(())
}

/// Validates Bag Filter audit access (`hasPermission(identity, 'audit')` -> admin only).
pub fn bag_audit_scope(identity: &Identity) -> Result<Vec<String>, AppError> {
    if identity.must_change_password {
        return Err(AppError::forbidden(
            "Akses aplikasi atau equipment belum diberikan.",
            "FORBIDDEN",
        ));
    }
    let Some((role, equipment)) = identity.grants.iter().find_map(|g| match g {
        Grant::BagFilter { role, equipment } => Some((role.as_str(), equipment)),
        _ => None,
    }) else {
        return Err(AppError::forbidden(
            "Akses aplikasi atau equipment belum diberikan.",
            "FORBIDDEN",
        ));
    };
    if role != "admin" || equipment.is_empty() {
        return Err(AppError::forbidden(
            "Akses aplikasi atau equipment belum diberikan.",
            "FORBIDDEN",
        ));
    }
    Ok(equipment.clone())
}

pub fn consumables_role(identity: &Identity) -> Result<String, AppError> {
    if identity.must_change_password {
        return Err(AppError::forbidden(
            "Akses Consumable Room belum diberikan.",
            "FORBIDDEN",
        ));
    }
    identity
        .grants
        .iter()
        .find_map(|g| match g {
            Grant::Consumables { role }
                if matches!(
                    role.as_str(),
                    "viewer" | "operator" | "storekeeper" | "admin"
                ) =>
            {
                Some(role.clone())
            }
            _ => None,
        })
        .ok_or_else(|| AppError::forbidden("Akses Consumable Room belum diberikan.", "FORBIDDEN"))
}

pub fn can_consume_read(identity: &Identity) -> bool {
    consumables_role(identity).is_ok()
}

pub fn can_consume_manage(identity: &Identity) -> bool {
    if identity.must_change_password {
        return false;
    }
    identity
        .grants
        .iter()
        .any(|g| matches!(g, Grant::Consumables { role } if role == "admin"))
}

pub fn drawings_role(identity: &Identity) -> Option<&str> {
    if identity.must_change_password {
        return None;
    }
    identity.grants.iter().find_map(|g| match g {
        Grant::Drawings { role }
            if matches!(
                role.as_str(),
                "viewer" | "drafter" | "leader" | "approver" | "head" | "admin"
            ) =>
        {
            Some(role.as_str())
        }
        _ => None,
    })
}

pub fn can_draw_read(identity: &Identity) -> bool {
    drawings_role(identity).is_some()
}

pub fn can_see_all_wip(identity: &Identity) -> bool {
    matches!(
        drawings_role(identity),
        Some("leader" | "approver" | "head" | "admin")
    )
}

pub fn can_see_own_wip(identity: &Identity) -> bool {
    matches!(drawings_role(identity), Some("drafter"))
}

pub fn request_scopes(identity: &Identity) -> Vec<&'static str> {
    let Some(role) = drawings_role(identity) else {
        return Vec::new();
    };
    let mut scopes = Vec::new();
    if matches!(role, "viewer" | "approver" | "head" | "admin") {
        scopes.push("mine");
    }
    if role == "drafter" {
        scopes.push("assigned");
    }
    if matches!(role, "leader" | "admin") {
        scopes.push("all");
    }
    scopes
}

pub fn cas_access(identity: &Identity) -> Result<(String, Vec<String>), AppError> {
    if identity.must_change_password {
        return Err(AppError::forbidden(
            "Akses Compressed Air Supply belum diberikan.",
            "FORBIDDEN",
        ));
    }
    let Some((role, areas)) = identity.grants.iter().find_map(|g| match g {
        Grant::CompressedAir { role, areas } => Some((role.as_str(), areas)),
        _ => None,
    }) else {
        return Err(AppError::forbidden(
            "Akses Compressed Air Supply belum diberikan.",
            "FORBIDDEN",
        ));
    };
    if !matches!(role, "viewer" | "inspector" | "admin") {
        return Err(AppError::forbidden(
            "Akses Compressed Air Supply belum diberikan.",
            "FORBIDDEN",
        ));
    }

    let scoped = match areas {
        CasGrantAreas::All(v) if v == "all" => CAS_AREA_IDS
            .iter()
            .map(|id| (*id).to_string())
            .collect::<Vec<_>>(),
        CasGrantAreas::All(_) => Vec::new(),
        CasGrantAreas::List(list) => CAS_AREA_IDS
            .iter()
            .filter(|id| list.iter().any(|item| item == *id))
            .map(|id| (*id).to_string())
            .collect::<Vec<_>>(),
    };
    Ok((role.to_string(), scoped))
}

pub fn cas_area_scope(identity: &Identity) -> Result<Vec<String>, AppError> {
    Ok(cas_access(identity)?.1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_identity(grants: Vec<Grant>) -> Identity {
        Identity {
            id: "user-1".into(),
            name: "Tester".into(),
            must_change_password: false,
            grants,
        }
    }

    #[test]
    fn must_change_password_blocks_all_app_permissions() {
        let mut actor = base_identity(vec![
            Grant::BagFilter {
                role: "admin".into(),
                equipment: vec!["561-BF1".into()],
            },
            Grant::Consumables {
                role: "admin".into(),
            },
            Grant::Drawings {
                role: "admin".into(),
            },
            Grant::CompressedAir {
                role: "admin".into(),
                areas: CasGrantAreas::All("all".into()),
            },
        ]);
        actor.must_change_password = true;

        assert!(bag_read_scope(&actor, Some("561-BF1")).is_err());
        assert!(!can_consume_read(&actor));
        assert!(!can_consume_manage(&actor));
        assert!(!can_draw_read(&actor));
        assert!(request_scopes(&actor).is_empty());
        assert!(cas_area_scope(&actor).is_err());

        actor.must_change_password = false;
        assert!(can_consume_manage(&actor));
        let op = base_identity(vec![Grant::Consumables {
            role: "operator".into(),
        }]);
        assert!(can_consume_read(&op));
        assert!(!can_consume_manage(&op));
        let sk = base_identity(vec![Grant::Consumables {
            role: "storekeeper".into(),
        }]);
        assert!(!can_consume_manage(&sk));
    }

    #[test]
    fn bag_read_scope_enforces_equipment_and_read_only() {
        let actor = base_identity(vec![Grant::BagFilter {
            role: "viewer".into(),
            equipment: vec!["561-BF1".into(), "L62-BF1".into()],
        }]);
        let (codes, ro) = bag_read_scope(&actor, Some("561-BF1")).unwrap();
        assert_eq!(codes, vec!["561-BF1", "L62-BF1"]);
        assert!(ro);
        assert!(bag_read_scope(&actor, Some("421-BF1")).is_err());
    }

    #[test]
    fn cas_area_scope_preserves_canonical_catalog_order() {
        let actor = base_identity(vec![Grant::CompressedAir {
            role: "viewer".into(),
            areas: CasGrantAreas::List(vec!["jetty-process".into(), "rmk1-process".into()]),
        }]);
        assert_eq!(
            cas_area_scope(&actor).unwrap(),
            vec!["rmk1-process", "jetty-process"]
        );

        let all_actor = base_identity(vec![Grant::CompressedAir {
            role: "admin".into(),
            areas: CasGrantAreas::All("all".into()),
        }]);
        assert_eq!(cas_area_scope(&all_actor).unwrap().len(), 10);
    }

    #[test]
    fn drawings_request_scopes_match_contracts() {
        let viewer = base_identity(vec![Grant::Drawings {
            role: "viewer".into(),
        }]);
        assert_eq!(request_scopes(&viewer), vec!["mine"]);
        assert!(!can_see_all_wip(&viewer));
        assert!(!can_see_own_wip(&viewer));

        let drafter = base_identity(vec![Grant::Drawings {
            role: "drafter".into(),
        }]);
        assert_eq!(request_scopes(&drafter), vec!["assigned"]);
        assert!(!can_see_all_wip(&drafter));
        assert!(can_see_own_wip(&drafter));

        let leader = base_identity(vec![Grant::Drawings {
            role: "leader".into(),
        }]);
        assert_eq!(request_scopes(&leader), vec!["all"]);
        assert!(can_see_all_wip(&leader));
    }
}
