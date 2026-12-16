use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TrendsRequest {
    pub metric: String,
    pub scope: String,
    pub from: String,
    pub to: String,
    pub allowed_areas: Vec<String>,
    #[serde(default)]
    pub area_id: Option<String>,
    #[serde(default)]
    pub equipment_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PressureMarginsRequest {
    pub from: String,
    pub to: String,
    pub allowed_areas: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DirectExportRequest {
    pub kind: String,
    pub from: String,
    pub to: String,
    pub allowed_areas: Vec<String>,
    #[serde(default)]
    pub area_id: Option<String>,
    #[serde(default)]
    pub equipment_kind: Option<String>,
    #[serde(default)]
    pub equipment_id: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub metric: Option<String>,
    #[serde(default)]
    pub scope: Option<String>,
    pub actor_name: String,
    pub filter_summary: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoveragePoint {
    pub valid: usize,
    pub applicable: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CasMeanDto {
    pub value: Option<f64>,
    pub valid: usize,
    pub applicable: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrendSeriesDto {
    pub id: String,
    pub label: String,
    pub role: String,
    pub values: Vec<Option<f64>>,
    pub estimated: Vec<bool>,
    pub coverage: Option<Vec<CoveragePoint>>,
    pub period: CasMeanDto,
    pub utilization: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceLineDto {
    pub label: String,
    pub values: Vec<Option<f64>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlaggedIntervalDto {
    pub equipment_id: String,
    pub sec: String,
    pub from: String,
    pub to: String,
    pub increment: f64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnitRefDto {
    pub id: String,
    pub sec: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrendResultDto {
    pub metric: String,
    pub label: String,
    pub unit: String,
    pub scope: String,
    pub from: String,
    pub to: String,
    pub dates: Vec<String>,
    pub area_id: Option<String>,
    pub equipment_id: Option<String>,
    pub not_applicable: bool,
    pub series: Vec<TrendSeriesDto>,
    pub reference: Option<ReferenceLineDto>,
    pub flagged: Vec<FlaggedIntervalDto>,
    pub units: Vec<UnitRefDto>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PressureMarginRowDto {
    pub area_id: String,
    pub label: String,
    pub equipment_id: String,
    pub sec: String,
    pub values: Vec<Option<f64>>,
    pub minimum: Vec<Option<f64>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PressureMarginsDto {
    pub from: String,
    pub to: String,
    pub dates: Vec<String>,
    pub rows: Vec<PressureMarginRowDto>,
}
