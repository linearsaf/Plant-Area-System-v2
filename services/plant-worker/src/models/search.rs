// Global search response DTOs matching apps/portal/app/api/search/route.ts.
use serde::Serialize;
use serde_json::Value;

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalSearchTotals {
    pub materials: usize,
    pub master_materials: usize,
    pub documents: usize,
    pub drawings: usize,
    pub requests: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(untagged)]
pub enum GlobalSearchResponse {
    Meilisearch {
        engine: &'static str,
        materials: Vec<Value>,
        #[serde(rename = "masterMaterials")]
        master_materials: Vec<Value>,
        documents: Vec<Value>,
        drawings: Vec<Value>,
        requests: Vec<Value>,
        #[serde(
            rename = "drawingsUnavailable",
            skip_serializing_if = "std::ops::Not::not"
        )]
        drawings_unavailable: bool,
        totals: GlobalSearchTotals,
    },
    Fallback {
        engine: &'static str,
    },
}

impl GlobalSearchResponse {
    pub fn empty_meilisearch() -> Self {
        Self::Meilisearch {
            engine: "meilisearch",
            materials: Vec::new(),
            master_materials: Vec::new(),
            documents: Vec::new(),
            drawings: Vec::new(),
            requests: Vec::new(),
            drawings_unavailable: false,
            totals: GlobalSearchTotals::default(),
        }
    }

    pub fn fallback() -> Self {
        Self::Fallback { engine: "fallback" }
    }
}
