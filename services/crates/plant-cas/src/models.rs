use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasNavItemDto {
    pub key: String,
    pub label: String,
    pub href: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasMeDto {
    pub id: String,
    pub name: String,
    pub role: String,
    pub areas: Vec<String>,
    pub navigation: Vec<CasNavItemDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasAvailabilityDto {
    pub available: usize,
    pub total: usize,
    pub percent: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasOverFieldDto {
    pub field: String,
    pub limit: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasFindingDto {
    pub equipment_id: String,
    pub sec: String,
    pub area_id: String,
    pub parameter: String,
    pub source: String,
    pub value: String,
    pub limit: Option<String>,
    pub unit: Option<String>,
    pub reading_id: String,
    pub measured_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub registered_id: Option<Option<String>>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasHeadroomDto {
    pub equipment_id: String,
    pub sec: String,
    pub area_id: String,
    pub parameter: String,
    pub value: f64,
    pub limit: f64,
    pub unit: String,
    pub margin: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct MeterIntervalDto {
    pub from: String,
    pub to: String,
    pub increment: f64,
    pub hours: f64,
    pub utilization: Option<f64>,
    pub per_day: Option<f64>,
    pub estimated: bool,
    pub flagged: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasEquipmentViewDto {
    pub id: String,
    pub area_id: String,
    pub area_label: String,
    pub sec: String,
    pub kind: String,
    pub name: Option<String>,
    pub manufacturer: Option<String>,
    pub model: Option<String>,
    pub serial: Option<String>,
    pub installed_on: Option<String>,
    pub commissioned_on: Option<String>,
    pub specs: Option<String>,
    pub host_asset_id: Option<String>,
    pub effective_from: String,
    pub retired_on: Option<String>,
    pub version: i32,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasEquipmentListDto {
    pub items: Vec<CasEquipmentViewDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasAreaCountsDto {
    pub compressor: usize,
    pub dryer: usize,
    pub vessel: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasOverviewSessionDto {
    pub id: String,
    pub status: String,
    pub owner_name: String,
    pub updated_at: String,
    pub submitted_at: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasOverviewPressureDto {
    pub value: String,
    pub measured_at: String,
    pub low: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasAreaOverviewItemDto {
    pub id: String,
    pub label: String,
    pub line: Option<i32>,
    pub counts: CasAreaCountsDto,
    pub session: Option<CasOverviewSessionDto>,
    pub pressure: Option<CasOverviewPressureDto>,
    pub minimum_bar: Option<String>,
    pub active_breakdowns: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasAreasOverviewDto {
    pub date: String,
    pub today: String,
    pub areas: Vec<CasAreaOverviewItemDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasSessionRevisionItemDto {
    pub revision: i32,
    pub submitted_at: String,
    pub submitted_by_name: String,
    pub measured_at: String,
    pub reason: Option<String>,
    pub current: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasSessionRevisionsDto {
    pub items: Vec<CasSessionRevisionItemDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasBreakdownUpdateDto {
    pub id: String,
    pub note: String,
    pub pic: Option<String>,
    pub actor_name: String,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasBreakdownItemDto {
    pub id: String,
    pub equipment_id: String,
    pub sec: String,
    pub kind: String,
    pub area_id: String,
    pub area_label: String,
    pub status: String,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub reason: String,
    pub pic: String,
    pub action: Option<String>,
    pub remarks: Option<String>,
    pub resolution_action: Option<String>,
    pub resolved_by: Option<String>,
    pub opened_by_name: String,
    pub closed_by_name: Option<String>,
    pub imported: bool,
    pub end_estimated: bool,
    pub version: i32,
    pub latest_update: Option<CasBreakdownUpdateDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasBreakdownListDto {
    pub items: Vec<CasBreakdownItemDto>,
    pub next_cursor: Option<String>,
    pub active_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasBreakdownDetailDto {
    #[serde(flatten)]
    pub item: CasBreakdownItemDto,
    pub updates: Vec<CasBreakdownUpdateDto>,
    pub can_update: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasThresholdItemDto {
    pub id: String,
    pub scope_type: String,
    pub scope_id: String,
    pub scope_label: String,
    pub area_id: String,
    pub parameter: String,
    pub value: String,
    pub unit: String,
    pub effective_from: String,
    pub approved_by: String,
    pub current: bool,
    pub scheduled: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasThresholdListDto {
    pub items: Vec<CasThresholdItemDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasHistoryReadingDto {
    pub id: String,
    pub date: String,
    pub measured_at: String,
    pub area_id: String,
    pub equipment_id: String,
    pub sec: String,
    pub kind: String,
    pub status: Option<String>,
    pub pressure_bar: Option<String>,
    pub element_outlet_c: Option<String>,
    pub output_c: Option<String>,
    pub running_hours: Option<String>,
    pub pdp_c: Option<String>,
    pub inlet_c: Option<String>,
    pub outlet_c: Option<String>,
    pub condensate: Option<String>,
    pub remarks: Option<String>,
    pub session_id: String,
    pub revision: i32,
    pub submitted_by_name: String,
    pub over: Vec<CasOverFieldDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasHistoryPageDto {
    pub from: String,
    pub to: String,
    pub total: usize,
    pub truncated: bool,
    pub items: Vec<CasHistoryReadingDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasWatchItemDto {
    pub id: String,
    pub equipment_id: String,
    pub sec: String,
    pub area_id: String,
    pub parameter: String,
    pub finding: String,
    pub started_at: String,
    pub pic: String,
    pub recommended_action: Option<String>,
    pub condition: Option<String>,
    pub status: String,
    pub closed_at: Option<String>,
    pub close_reason: Option<String>,
    pub closed_by_name: Option<String>,
    pub source_ref: Option<String>,
    pub created_by_name: String,
    pub version: i32,
    pub updated_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_update_at: Option<Option<String>>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasWatchUpdateDto {
    pub id: String,
    pub note: String,
    pub condition: Option<String>,
    pub actor_name: String,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasWatchBreakdownDto {
    pub id: String,
    pub equipment_id: String,
    pub sec: String,
    pub kind: String,
    pub area_id: String,
    pub started_at: String,
    pub reason: String,
    pub pic: String,
    pub age_days: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasWatchlistViewDto {
    pub date: String,
    pub today: String,
    pub status: String,
    pub breakdowns: Vec<CasWatchBreakdownDto>,
    pub findings: Vec<CasFindingDto>,
    pub items: Vec<CasWatchItemDto>,
    pub truncated: bool,
    pub can_watch: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasWatchDetailDto {
    pub item: CasWatchItemDto,
    pub updates: Vec<CasWatchUpdateDto>,
    pub can_watch: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasImportBatchDto {
    pub id: String,
    pub filename: String,
    pub sha256: String,
    pub status: String,
    pub summary: Value,
    pub reason: Option<String>,
    pub created_by_name: String,
    pub created_at: String,
    pub committed_at: Option<String>,
    pub closed_at: Option<String>,
    pub version: i32,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasImportListDto {
    pub batches: Vec<CasImportBatchDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasActivityItemDto {
    pub id: String,
    pub title: String,
    pub body: String,
    pub href: String,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasActivityPageDto {
    pub next_cursor: Option<String>,
    pub items: Vec<CasActivityItemDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasDiscoveryItemDto {
    pub id: String,
    pub sec: String,
    pub area_id: String,
    pub kind: String,
    pub area_label: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasDiscoveryDto {
    pub equipment: Vec<CasDiscoveryItemDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasAuditItemDto {
    pub id: String,
    pub action: String,
    pub actor_name: String,
    pub target_type: String,
    pub target_id: String,
    pub area_id: Option<String>,
    pub details: Value,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasAuditPageDto {
    pub items: Vec<CasAuditItemDto>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasPortalTrendSeriesDto {
    pub key: String,
    pub label: String,
    pub values: Vec<Option<usize>>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasPortalTrendDto {
    pub dates: Vec<String>,
    pub unit: String,
    pub capacity: usize,
    pub series: Vec<CasPortalTrendSeriesDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasReadingViewDto {
    pub id: String,
    pub date: String,
    pub measured_at: String,
    pub session_id: String,
    pub revision: i32,
    pub submitted_by_name: String,
    pub status: Option<String>,
    pub pressure_bar: Option<String>,
    pub element_outlet_c: Option<String>,
    pub output_c: Option<String>,
    pub running_hours: Option<String>,
    pub pdp_c: Option<String>,
    pub inlet_c: Option<String>,
    pub outlet_c: Option<String>,
    pub condensate: Option<String>,
    pub remarks: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub over: Option<Vec<CasOverFieldDto>>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasEventBriefDto {
    pub id: String,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub reason: String,
    pub pic: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasUnitSummaryDto {
    pub id: String,
    pub sec: String,
    pub kind: String,
    pub state: Option<String>,
    pub current: bool,
    pub last: Option<CasReadingViewDto>,
    pub breakdown: Option<CasEventBriefDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasPressurePreviousDto {
    pub value: String,
    pub date: String,
    pub delta: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasPressureReadingDto {
    pub value: String,
    pub date: String,
    pub measured_at: String,
    pub current: bool,
    pub margin: Option<f64>,
    pub low: Option<bool>,
    pub previous: Option<CasPressurePreviousDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasPressureSummaryDto {
    pub id: String,
    pub sec: String,
    pub minimum: Option<String>,
    pub reference: String,
    pub reading: Option<CasPressureReadingDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasAreaBreakdownsDto {
    pub compressor: usize,
    pub dryer: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasSessionBriefDto {
    pub status: String,
    pub owner_name: String,
    pub submitted_at: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasDashboardAreaDto {
    pub id: String,
    pub label: String,
    pub line: Option<i32>,
    pub availability: CasAvailabilityDto,
    pub compressors: Vec<CasUnitSummaryDto>,
    pub dryers: Vec<CasUnitSummaryDto>,
    pub pressure: Option<CasPressureSummaryDto>,
    pub breakdowns: CasAreaBreakdownsDto,
    pub session: Option<CasSessionBriefDto>,
    pub findings: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasDashboardCoverageDto {
    pub submitted: usize,
    pub total: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasDashboardWatchTotalsDto {
    pub manual: usize,
    pub findings: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasDashboardTotalsDto {
    pub availability: CasAvailabilityDto,
    pub units: CasAreaCountsDto,
    pub breakdowns: CasAreaBreakdownsDto,
    pub coverage: CasDashboardCoverageDto,
    pub low_pressure: usize,
    pub watchlist: CasDashboardWatchTotalsDto,
    pub last_submitted_at: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasDashboardWatchItemDto {
    pub id: String,
    pub equipment_id: String,
    pub sec: String,
    pub area_id: String,
    pub parameter: String,
    pub finding: String,
    pub started_at: String,
    pub pic: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasPlantDashboardDto {
    pub date: String,
    pub today: String,
    pub totals: CasDashboardTotalsDto,
    pub areas: Vec<CasDashboardAreaDto>,
    pub findings: Vec<CasFindingDto>,
    pub watch_items: Vec<CasDashboardWatchItemDto>,
    pub headroom: Vec<CasHeadroomDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasAreaContextPointDto {
    pub date: String,
    pub raw_mill: Option<String>,
    pub cooling_tower: Option<String>,
    pub flow: Option<String>,
    pub measured_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasAreaDetailDto {
    pub date: String,
    pub today: String,
    pub id: String,
    pub label: String,
    pub line: Option<i32>,
    pub availability: CasAvailabilityDto,
    pub compressors: Vec<CasUnitSummaryDto>,
    pub dryers: Vec<CasUnitSummaryDto>,
    pub pressure: Option<CasPressureSummaryDto>,
    pub breakdowns: CasAreaBreakdownsDto,
    pub vessel: String,
    pub session: Option<CasSessionBriefDto>,
    pub findings: Vec<CasFindingDto>,
    pub context: Option<Vec<CasAreaContextPointDto>>,
    pub context_from: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasEquipmentMeterSummaryDto {
    pub last: Option<MeterIntervalDto>,
    pub flagged: Vec<MeterIntervalDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasEquipmentBreakdownDto {
    pub id: String,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub reason: String,
    pub pic: String,
    pub active_on_date: bool,
    pub resolution_action: Option<String>,
    pub resolved_by: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasMeterEventViewDto {
    pub id: String,
    pub r#type: String,
    pub occurred_at: String,
    pub meter_before: Option<String>,
    pub meter_after: String,
    pub notes: String,
    pub created_by_name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasEquipmentWatchBriefDto {
    pub id: String,
    pub parameter: String,
    pub finding: String,
    pub status: String,
    pub started_at: String,
    pub closed_at: Option<String>,
    pub pic: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasRelatedUnitDto {
    pub relationship_id: String,
    #[serde(flatten)]
    pub summary: CasUnitSummaryDto,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasRelationshipViewDto {
    pub id: String,
    pub other_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub other_sec: Option<String>,
    pub effective_from: String,
    pub ended_on: Option<String>,
    pub created_by_name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "cas/")]
pub struct CasEquipmentDetailDto {
    pub date: String,
    pub today: String,
    pub unit: CasEquipmentViewDto,
    pub summary: CasUnitSummaryDto,
    pub pressure: Option<CasPressureSummaryDto>,
    pub limits: BTreeMap<String, String>,
    pub readings: Vec<CasReadingViewDto>,
    pub meter: CasEquipmentMeterSummaryDto,
    pub breakdowns: Vec<CasEquipmentBreakdownDto>,
    pub meter_events: Vec<CasMeterEventViewDto>,
    pub watchlist: Vec<CasEquipmentWatchBriefDto>,
    pub related: Vec<CasRelatedUnitDto>,
    pub relationships: Vec<CasRelationshipViewDto>,
    pub can_manage: bool,
    pub can_watch: bool,
}
