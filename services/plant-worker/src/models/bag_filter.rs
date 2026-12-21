use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BagSnapshotRequest {
    pub code: String,
    #[serde(default)]
    pub now_ms: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BagDashboardRequest {
    pub codes: Vec<String>,
    pub year: i32,
    #[serde(default)]
    pub now_ms: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BagPortalSummaryRequest {
    pub codes: Vec<String>,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub briefing: bool,
    #[serde(default)]
    pub now_ms: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BagEquipmentSideDto {
    pub name: String,
    pub labels: Vec<String>,
    pub descending_rows: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BagEquipmentConfigDto {
    pub code: String,
    pub per_side: u32,
    pub compartments: u32,
    pub rows: u32,
    pub columns: String,
    pub bags_per_compartment: u32,
    pub color_scale_days: u32,
    pub row_divider_after: Option<u32>,
    pub centered_labels: bool,
    pub sides: Vec<BagEquipmentSideDto>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotPositionDto {
    pub side: String,
    pub compartment: i32,
    pub column: i32,
    pub row: i32,
    pub id: String,
    pub batch_id: String,
    pub installed_at: String,
    pub brand: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YearlyReplacementsDto {
    pub year: i32,
    pub total: i64,
    pub previous_year: i32,
    pub previous_total: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BagSnapshotDto {
    pub equipment: BagEquipmentConfigDto,
    pub positions: Vec<SnapshotPositionDto>,
    pub recorded: usize,
    pub total: u32,
    pub server_time: String,
    pub updated_at: Option<String>,
    pub yearly_replacements: YearlyReplacementsDto,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardPerEquipmentDto {
    pub code: String,
    pub total: i64,
    pub installed: i64,
    pub older900: i64,
    pub older1260: i64,
    pub distribution: [i64; 7],
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardCompartmentLoadDto {
    pub equipment_code: String,
    pub side: String,
    pub compartment: i32,
    pub installed: i64,
    pub older1260: i64,
    pub warning: i64,
    pub oldest_installed_at: String,
    pub label: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WoComplianceDto {
    pub bags: i64,
    pub bags_with_wo: i64,
    pub batches: i64,
    pub batches_without_wo: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BagPriorityDto {
    pub level: &'static str,
    pub code: Option<String>,
    pub count: i64,
    pub installed: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuarterlySeriesDto {
    pub quarter: u8,
    pub label: String,
    pub total: i64,
    pub brands: BTreeMap<String, i64>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BagActivityItemDto {
    pub id: String,
    pub equipment_code: String,
    pub wo: String,
    pub reason: String,
    pub brand: Option<String>,
    pub position_count: i32,
    pub actor_name: String,
    pub installed_at: String,
    pub created_at: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BagDashboardDto {
    pub server_time: String,
    pub year: i32,
    pub current_year: i32,
    pub total: i64,
    pub installed: i64,
    pub never_installed: i64,
    pub older900: i64,
    pub older1260: i64,
    pub distribution: [i64; 7],
    pub per_equipment: Vec<DashboardPerEquipmentDto>,
    pub compartments: Vec<DashboardCompartmentLoadDto>,
    pub wo_compliance: WoComplianceDto,
    pub priority: BagPriorityDto,
    pub series: Vec<QuarterlySeriesDto>,
    pub period_total: i64,
    pub previous_total: i64,
    pub recent: Vec<BagActivityItemDto>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortalSummaryHeadlineDto {
    pub label: &'static str,
    pub value: i64,
    pub total: i64,
    pub unit: &'static str,
    pub caption: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub href: Option<&'static str>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortalSummaryMetricDto {
    pub key: &'static str,
    pub label: &'static str,
    pub value: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub href: Option<String>,
    pub tone: &'static str,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortalAttentionGroupDto {
    pub key: &'static str,
    pub label: &'static str,
    pub unit: &'static str,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortalAttentionItemDto {
    pub key: String,
    pub group: PortalAttentionGroupDto,
    pub label: String,
    pub value: i64,
    pub severity: &'static str,
    pub href: String,
    pub context: String,
    pub action_label: &'static str,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortalSummaryActivityWeekDto {
    pub start: String,
    pub count: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortalSummaryActivityDto {
    pub unit_singular: &'static str,
    pub weeks: Vec<PortalSummaryActivityWeekDto>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortalSummaryRecentDto {
    pub id: String,
    pub title: String,
    pub meta: String,
    pub at: String,
    pub href: String,
    pub value: i32,
    pub unit: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub anomaly: Option<&'static str>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortalSummaryActionDto {
    pub label: &'static str,
    pub href: String,
    pub icon: &'static str,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BagPortalSummaryDto {
    pub app_id: &'static str,
    pub updated_at: String,
    pub headline: PortalSummaryHeadlineDto,
    pub health: serde_json::Value,
    pub metrics: Vec<PortalSummaryMetricDto>,
    pub attention: Vec<PortalAttentionItemDto>,
    pub activity: PortalSummaryActivityDto,
    pub recent: Vec<PortalSummaryRecentDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<PortalSummaryActionDto>,
}
