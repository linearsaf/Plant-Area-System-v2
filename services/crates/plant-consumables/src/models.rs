use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct MaterialDto {
    pub id: String,
    pub mmid: String,
    pub description: String,
    pub common_name: String,
    pub unit: String,
    pub sap_unit: String,
    pub aliases: String,
    pub decimal_allowed: bool,
    pub conversion_reviewed: bool,
    pub unit_locked: bool,
    pub in_stock: bool,
    pub category: String,
    pub mrp_type: String,
    pub critical: bool,
    pub pack_size: Option<String>,
    pub active: bool,
    pub version: i32,
    pub source_batch: Option<String>,
    pub source_date: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct InventoryItemDto {
    #[serde(flatten)]
    pub material: MaterialDto,
    pub inventory_id: String,
    pub rack: String,
    pub quantity: String,
    pub initialized: bool,
    pub inventory_active: bool,
    pub inventory_version: i32,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct MaterialSearchResultDto {
    #[serde(flatten)]
    pub material: MaterialDto,
    pub inventory_id: Option<String>,
    pub rack: String,
    pub quantity: String,
    pub initialized: bool,
    pub inventory_active: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct MaterialSearchResponseDto {
    pub items: Vec<MaterialSearchResultDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct MaterialPageDto {
    pub items: Vec<MaterialDto>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct InventoryCountsDto {
    pub all: usize,
    pub available: usize,
    pub empty: usize,
    pub uncounted: usize,
    pub critical: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct InventoryPageDto {
    pub items: Vec<InventoryItemDto>,
    pub next_cursor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub counts: Option<InventoryCountsDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct MaterialDetailDto {
    pub material: MaterialDto,
    pub stock: Option<InventoryItemDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct StockDocumentDto {
    pub id: String,
    pub number: String,
    pub r#type: String,
    pub hec: String,
    pub wo: String,
    pub note: String,
    pub channel: String,
    pub requester_name: String,
    pub requester_nik: String,
    pub source_ref: String,
    pub reservation_no: String,
    pub equipment_no: String,
    pub functional_location: String,
    pub cost_center: String,
    pub required_date: Option<String>,
    pub line_count: i32,
    pub actor_id: String,
    pub actor_name: String,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct StockDocumentPageDto {
    pub items: Vec<StockDocumentDto>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct MovementDto {
    pub id: String,
    pub material_id: String,
    pub document_id: Option<String>,
    pub line_no: Option<i32>,
    pub common_name: Option<String>,
    pub sap_unit: Option<String>,
    pub sap_quantity: Option<String>,
    pub mmid: String,
    pub description: String,
    pub unit: String,
    pub r#type: String,
    pub quantity: String,
    pub balance_after: String,
    pub packs: Option<i32>,
    pub pack_size: Option<String>,
    pub reference: String,
    pub wo: String,
    pub job: String,
    pub reason: String,
    pub actor_id: String,
    pub actor_name: String,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct DocumentDetailDto {
    pub document: StockDocumentDto,
    pub lines: Vec<MovementDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct MovementPageDto {
    pub items: Vec<MovementDto>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct MovementDetailDto {
    pub movement: MovementDto,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct StringListDto {
    pub items: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct NextLocalMmidDto {
    pub mmid: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct ConsumablesAuditItemDto {
    pub id: String,
    pub action: String,
    pub actor_name: String,
    pub target_id: String,
    pub details: String,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct ConsumablesAuditPageDto {
    pub items: Vec<ConsumablesAuditItemDto>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct ReconciliationDiffDto {
    pub id: String,
    pub quantity: String,
    pub ledger: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct ReconciliationResponseDto {
    pub items: Vec<ReconciliationDiffDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct StockDashboardQuarterDto {
    pub quarter: i32,
    pub opening: usize,
    pub consume: usize,
    pub r#return: usize,
    pub picklist: usize,
    pub adjustment: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct StockDashboardDto {
    pub operational: usize,
    pub available: usize,
    pub empty: usize,
    pub critical_empty: usize,
    pub uncounted: usize,
    pub year: i32,
    pub current_year: i32,
    pub series: Vec<StockDashboardQuarterDto>,
    pub legacy_movement_count: usize,
    pub recent: Vec<StockDocumentDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct ConsumablesTrendSeriesDto {
    pub key: String,
    pub label: String,
    pub values: Vec<usize>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct ConsumablesPortalTrendDto {
    pub dates: Vec<String>,
    pub unit: String,
    pub series: Vec<ConsumablesTrendSeriesDto>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct SavedIdDto {
    pub id: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct MovementWriteResultDto {
    pub movement: MovementDto,
    pub replayed: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct StockLineConflictDto {
    pub line_no: usize,
    pub material_id: String,
    pub mmid: String,
    pub available: String,
    pub requested: String,
    pub error: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "consumables/")]
pub struct DocumentWriteResultDto {
    pub document: StockDocumentDto,
    pub lines: Vec<MovementDto>,
    pub replayed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_documents: Option<Vec<StockDocumentDto>>,
}
