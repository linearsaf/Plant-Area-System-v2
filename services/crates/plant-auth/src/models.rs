use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub const EQUIPMENT_CODES: [&str; 6] = [
    "561-BF1", "562-BF1", "421-BF1", "422-BF1", "L61-BF1", "L62-BF1",
];

pub const BAG_ROLES: [&str; 3] = ["viewer", "operator", "admin"];
pub const CONSUMABLES_ROLES: [&str; 4] = ["viewer", "operator", "storekeeper", "admin"];
pub const DRAWINGS_ROLES: [&str; 6] = ["viewer", "drafter", "leader", "approver", "head", "admin"];
pub const CAS_ROLES: [&str; 3] = ["viewer", "inspector", "admin"];

pub const CAS_AREA_IDS: [&str; 10] = [
    "rmk1-process",
    "rmk1-non-process",
    "rmk2-process",
    "rmk2-non-process",
    "fmd1-process",
    "fmd2-process",
    "rmp-process",
    "jetty-process",
    "raw-silo-talavera",
    "cement-silo-talavera",
];

pub const RELEASED_APP_IDS: [&str; 4] = ["bag-filter", "consumables", "drawings", "compressed-air"];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(untagged)]
#[ts(export, export_to = "auth/")]
pub enum CasGrantAreas {
    All(String),
    List(Vec<String>),
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(tag = "appId")]
#[ts(export, export_to = "auth/")]
pub enum Grant {
    #[serde(rename = "bag-filter")]
    BagFilter {
        role: String,
        #[serde(default)]
        equipment: Vec<String>,
    },
    #[serde(rename = "consumables")]
    Consumables { role: String },
    #[serde(rename = "drawings")]
    Drawings { role: String },
    #[serde(rename = "compressed-air")]
    CompressedAir { role: String, areas: CasGrantAreas },
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "auth/")]
pub struct Identity {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub session_expires_at: Option<String>,
    pub name: String,
    pub email: String,
    pub position: String,
    pub portal_admin: bool,
    pub must_change_password: bool,
    pub grants: Vec<Grant>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub yolo_admin: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub yolo_bypassed_apps: Option<Vec<String>>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "auth/")]
pub struct AuthUserSummary {
    pub id: String,
    pub name: String,
    pub email: String,
    pub position: String,
    pub active: bool,
    pub portal_admin: bool,
    pub must_change_password: bool,
    pub grants: Vec<Grant>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "auth/")]
pub struct ApplicationRecord {
    pub id: String,
    pub name: String,
    pub status: String,
    pub path: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "auth/")]
pub struct DirectoryEntry {
    pub id: String,
    pub name: String,
    pub position: String,
    pub role: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "auth/")]
pub struct AuthAuditRow {
    pub id: String,
    pub actor_id: String,
    pub actor_name: String,
    pub action: String,
    pub target_id: String,
    pub details: String,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "auth/")]
pub struct AuthAuditPage {
    pub items: Vec<AuthAuditRow>,
    pub has_more: bool,
    pub next_before: Option<String>,
    pub next_before_id: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "auth/")]
pub struct YoloImpactPreview {
    pub target_count: usize,
    pub summary: String,
    pub impacts: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub warnings: Option<Vec<String>>,
    pub heavy_cascade: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "auth/")]
pub struct YoloUtilityMeta {
    pub id: String,
    pub label: String,
    pub description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub destructive: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "auth/")]
pub struct YoloUtilityResult {
    pub ok: bool,
    pub summary: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "auth/")]
pub struct YoloColumnMeta {
    pub name: String,
    #[serde(rename = "type")]
    pub col_type: String,
    pub nullable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub primary_key: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub read_only: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub masked: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub max_length: Option<usize>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "auth/")]
pub struct YoloTableMeta {
    pub name: String,
    pub label: String,
    pub primary_key: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub read_only: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub is_audit: Option<bool>,
    pub row_count: i64,
    pub columns: Vec<YoloColumnMeta>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "auth/")]
pub struct YoloTablePage {
    pub table: YoloTableMeta,
    pub rows: Vec<serde_json::Map<String, serde_json::Value>>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
}

/// Validates email syntax matching `/^[^\s@]+@[^\s@]+\.[^\s@]+$/`.
pub fn is_valid_email(raw: &str) -> bool {
    if raw.is_empty() || raw.len() > 254 || raw.chars().any(char::is_whitespace) {
        return false;
    }
    let Some((local, domain)) = raw.split_once('@') else {
        return false;
    };
    if local.is_empty() || domain.is_empty() || domain.contains('@') {
        return false;
    }
    let Some((d_left, d_right)) = domain.split_once('.') else {
        return false;
    };
    !d_left.is_empty() && !d_right.is_empty()
}

/// Mirrors `packages/contracts/src/yolo.ts:parseYoloAdmins` (fail-closed, no wildcards).
pub fn parse_yolo_admins(raw: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for part in raw.split(',') {
        let entry = part.trim().to_ascii_lowercase();
        if entry.is_empty() || entry == "*" || entry == "all" || !is_valid_email(&entry) {
            continue;
        }
        if seen.insert(entry.clone()) {
            out.push(entry);
        }
    }
    out
}

pub fn is_yolo_email(email: &str, raw_allowlist: &str) -> bool {
    let normalized = email.trim().to_ascii_lowercase();
    if normalized.is_empty() {
        return false;
    }
    parse_yolo_admins(raw_allowlist).contains(&normalized)
}

pub fn is_yolo_admin_flags(
    email: &str,
    portal_admin: bool,
    must_change_password: bool,
    raw_allowlist: &str,
) -> bool {
    if !portal_admin || must_change_password {
        return false;
    }
    is_yolo_email(email, raw_allowlist)
}

pub fn is_yolo_admin(actor: &Identity, raw_allowlist: &str) -> bool {
    is_yolo_admin_flags(
        &actor.email,
        actor.portal_admin,
        actor.must_change_password,
        raw_allowlist,
    )
}

pub fn can_manage_yolo_target(actor: &Identity, target_email: &str, raw_allowlist: &str) -> bool {
    if !is_yolo_email(target_email, raw_allowlist) {
        return true;
    }
    is_yolo_admin(actor, raw_allowlist)
}

pub fn can_manage_application_status(
    actor: &Identity,
    yolo_admin_emails: &str,
    allow_portal_admin: bool,
) -> bool {
    if !actor.portal_admin || actor.must_change_password {
        return false;
    }
    if allow_portal_admin {
        return true;
    }
    is_yolo_admin(actor, yolo_admin_emails)
}

pub fn valid_cas_grant_areas(areas: &CasGrantAreas) -> bool {
    match areas {
        CasGrantAreas::All(v) => v == "all",
        CasGrantAreas::List(list) => {
            if list.is_empty() {
                return false;
            }
            let mut seen = HashSet::new();
            list.iter()
                .all(|a| CAS_AREA_IDS.contains(&a.as_str()) && seen.insert(a.as_str()))
        }
    }
}

pub fn decode_grant(
    app_id: &str,
    role: &str,
    equipment_json: &str,
    scope_json: Option<&str>,
) -> Option<Grant> {
    match app_id {
        "bag-filter" => {
            if !BAG_ROLES.contains(&role) {
                return None;
            }
            let eq: Vec<String> = serde_json::from_str(equipment_json).ok()?;
            if eq.is_empty() {
                return None;
            }
            let mut seen = HashSet::new();
            if !eq
                .iter()
                .all(|c| EQUIPMENT_CODES.contains(&c.as_str()) && seen.insert(c.as_str()))
            {
                return None;
            }
            Some(Grant::BagFilter {
                role: role.to_string(),
                equipment: eq,
            })
        }
        "consumables" => {
            if !CONSUMABLES_ROLES.contains(&role) {
                return None;
            }
            Some(Grant::Consumables {
                role: role.to_string(),
            })
        }
        "drawings" => {
            if !DRAWINGS_ROLES.contains(&role) {
                return None;
            }
            Some(Grant::Drawings {
                role: role.to_string(),
            })
        }
        "compressed-air" => {
            if !CAS_ROLES.contains(&role) {
                return None;
            }
            let raw = scope_json?;
            let areas: CasGrantAreas = serde_json::from_str(raw).ok()?;
            if !valid_cas_grant_areas(&areas) {
                return None;
            }
            Some(Grant::CompressedAir {
                role: role.to_string(),
                areas,
            })
        }
        _ => None,
    }
}

pub fn can_access_app(identity: &Identity, app: &str) -> bool {
    if identity.must_change_password {
        return false;
    }
    match app {
        "portal" => true,
        "bag-filter" => identity.grants.iter().any(|g| {
            matches!(g, Grant::BagFilter { role, equipment } if BAG_ROLES.contains(&role.as_str()) && !equipment.is_empty())
        }),
        "consumables" => identity.grants.iter().any(|g| {
            matches!(g, Grant::Consumables { role } if CONSUMABLES_ROLES.contains(&role.as_str()))
        }),
        "drawings" => identity.grants.iter().any(|g| {
            matches!(g, Grant::Drawings { role } if DRAWINGS_ROLES.contains(&role.as_str()))
        }),
        "compressed-air" => identity.grants.iter().any(|g| {
            matches!(g, Grant::CompressedAir { role, areas } if CAS_ROLES.contains(&role.as_str()) && valid_cas_grant_areas(areas))
        }),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn yolo_allowlist_is_fail_closed() {
        assert_eq!(
            parse_yolo_admins("*, all, invalid, Dev@Example.TEST, dev@example.test"),
            vec!["dev@example.test"]
        );
        assert!(parse_yolo_admins("*").is_empty());
        assert!(is_yolo_email("DEV@example.test", "dev@example.test"));
        assert!(!is_yolo_email("dev@example.test", "*"));
    }

    #[test]
    fn decode_grant_matches_all_four_apps_and_rejects_malformed() {
        assert!(decode_grant("bag-filter", "admin", r#"["561-BF1"]"#, None).is_some());
        assert!(decode_grant("bag-filter", "admin", r#"["561-BF1","561-BF1"]"#, None).is_none());
        assert!(decode_grant("consumables", "storekeeper", "[]", None).is_some());
        assert!(decode_grant("drawings", "head", "[]", None).is_some());
        assert!(decode_grant("compressed-air", "inspector", "[]", Some(r#""all""#)).is_some());
        assert!(
            decode_grant(
                "compressed-air",
                "viewer",
                "[]",
                Some(r#"["rmk1-process"]"#)
            )
            .is_some()
        );
        assert!(decode_grant("compressed-air", "viewer", "[]", Some(r#"[]"#)).is_none());
    }
}
