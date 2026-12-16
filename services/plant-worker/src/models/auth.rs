// Shared Identity & Grant DTOs matching apps/auth/app/internal/session + @plant/contracts.
use serde::Deserialize;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionEnvelope {
    pub identity: Identity,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub must_change_password: bool,
    #[serde(default)]
    pub grants: Vec<Grant>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(untagged)]
pub enum CasGrantAreas {
    All(String),
    List(Vec<String>),
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(tag = "appId")]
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
    #[serde(other)]
    Unknown,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deserializes_identity_with_all_grants_and_unknown_future_grant() {
        let raw = serde_json::json!({
            "identity": {
                "id": "u-1",
                "name": "Dev",
                "email": "dev@example.test",
                "position": "Engineer",
                "portalAdmin": true,
                "mustChangePassword": false,
                "yoloAdmin": true,
                "grants": [
                    { "appId": "bag-filter", "role": "admin", "equipment": ["561-BF1", "421-BF1"] },
                    { "appId": "consumables", "role": "storekeeper" },
                    { "appId": "drawings", "role": "leader" },
                    { "appId": "compressed-air", "role": "inspector", "areas": "all" },
                    { "appId": "compressed-air", "role": "viewer", "areas": ["rmk1-process"] },
                    { "appId": "future-module", "role": "admin", "extra": [1, 2] }
                ]
            }
        });
        let parsed: SessionEnvelope = serde_json::from_value(raw).unwrap();
        assert_eq!(parsed.identity.id, "u-1");
        assert_eq!(parsed.identity.name, "Dev");
        assert!(!parsed.identity.must_change_password);
        assert_eq!(parsed.identity.grants.len(), 6);
        assert_eq!(parsed.identity.grants[5], Grant::Unknown);
    }
}
