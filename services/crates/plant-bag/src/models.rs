use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub const BAG_AGE_INTERVAL_DAYS: u32 = 210;
pub const BAG_AGE_SCALE_DAYS: u32 = 6 * BAG_AGE_INTERVAL_DAYS;

pub const EQUIPMENT_CODES: [&str; 6] = [
    "561-BF1", "562-BF1", "421-BF1", "422-BF1", "L61-BF1", "L62-BF1",
];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "bag/")]
pub struct BagEquipmentSide {
    pub name: String,
    pub labels: Vec<String>,
    pub descending_rows: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "bag/")]
pub struct BagEquipmentConfig {
    pub code: String,
    pub per_side: u32,
    pub compartments: u32,
    pub rows: u32,
    pub columns: String,
    pub bags_per_compartment: u32,
    pub color_scale_days: u32,
    pub row_divider_after: Option<u32>,
    pub centered_labels: bool,
    pub sides: Vec<BagEquipmentSide>,
}

pub fn build_equipment_config(code: &str) -> Option<BagEquipmentConfig> {
    if !EQUIPMENT_CODES.contains(&code) {
        return None;
    }
    let is_56 = matches!(code, "561-BF1" | "562-BF1");
    let is_l6 = matches!(code, "L61-BF1" | "L62-BF1");
    let per_side: u32 = if is_56 {
        12
    } else if is_l6 {
        8
    } else {
        15
    };
    let rows: u32 = if is_l6 { 16 } else { 17 };
    let columns = if is_56 { "HGFEDCBA" } else { "ABCDEFGH" }.to_string();
    let row_divider_after = Some(if is_l6 { 8 } else { 9 });

    let (top_name, bottom_name) = if is_56 {
        ("Utara", "Selatan")
    } else if is_l6 {
        ("Timur", "Barat")
    } else {
        ("A", "B")
    };
    let top_labels = (1..=per_side)
        .map(|n| {
            if is_56 || is_l6 {
                n.to_string()
            } else {
                format!("{n}A")
            }
        })
        .collect();
    let bottom_labels = (1..=per_side)
        .map(|n| {
            if is_56 || is_l6 {
                (per_side * 2 + 1 - n).to_string()
            } else {
                format!("{n}B")
            }
        })
        .collect();

    Some(BagEquipmentConfig {
        code: code.to_string(),
        per_side,
        compartments: per_side * 2,
        rows,
        columns,
        bags_per_compartment: rows * 8,
        color_scale_days: BAG_AGE_SCALE_DAYS,
        row_divider_after,
        centered_labels: true,
        sides: vec![
            BagEquipmentSide {
                name: top_name.to_string(),
                labels: top_labels,
                descending_rows: true,
            },
            BagEquipmentSide {
                name: bottom_name.to_string(),
                labels: bottom_labels,
                descending_rows: false,
            },
        ],
    })
}

pub fn catalog_for_codes(codes: &[String]) -> Vec<BagEquipmentConfig> {
    EQUIPMENT_CODES
        .iter()
        .filter(|c| codes.iter().any(|allowed| allowed == *c))
        .filter_map(|c| build_equipment_config(c))
        .collect()
}

pub fn valid_position(
    eq: &BagEquipmentConfig,
    side: &str,
    compartment: i32,
    column: i32,
    row: i32,
) -> bool {
    eq.sides.iter().any(|s| s.name == side)
        && compartment >= 1
        && compartment <= eq.per_side as i32
        && column >= 1
        && column <= eq.columns.len() as i32
        && row >= 1
        && row <= eq.rows as i32
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "bag/")]
pub struct BatchCancellationDto {
    pub reason: String,
    pub actor_id: String,
    pub actor_name: String,
    pub cancelled_at: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "bag/")]
pub struct BatchPositionDto {
    pub batch_id: String,
    pub side: String,
    pub compartment: i32,
    pub column: i32,
    pub row: i32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "bag/")]
pub struct BagBatchItemDto {
    pub id: String,
    pub equipment_code: String,
    pub installed_at: String,
    pub created_at: String,
    pub reason: String,
    pub wo: String,
    pub brand: Option<String>,
    pub actor_name: String,
    pub position_count: i32,
    pub status: String,
    pub cancellation: Option<BatchCancellationDto>,
    pub positions: Vec<BatchPositionDto>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "bag/")]
pub struct BagBatchPageDto {
    pub items: Vec<BagBatchItemDto>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "bag/")]
pub struct BagPositionHistoryItemDto {
    pub id: String,
    pub batch_id: String,
    pub installed_at: String,
    pub ended_at: Option<String>,
    pub reason: String,
    pub wo: String,
    pub brand: Option<String>,
    pub actor_name: String,
    pub created_at: String,
    pub status: String,
    pub cancellation: Option<BatchCancellationDto>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "bag/")]
pub struct BagPositionHistoryPageDto {
    pub items: Vec<BagPositionHistoryItemDto>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "bag/")]
pub struct BagActivityItem {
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

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "bag/")]
pub struct BagActivityPageDto {
    pub items: Vec<BagActivityItem>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "bag/")]
pub struct BagDiscoveryDto {
    pub equipment: Vec<BagEquipmentConfig>,
    pub items: Vec<BagActivityItem>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "bag/")]
pub struct BagAuditItemDto {
    pub id: String,
    pub batch_id: Option<String>,
    pub equipment_code: String,
    pub actor_id: String,
    pub actor_name: String,
    pub action: String,
    pub created_at: String,
    pub details: serde_json::Value,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "bag/")]
pub struct BagAuditPageDto {
    pub items: Vec<BagAuditItemDto>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "bag/")]
pub struct PortalTrendSeriesDto {
    pub key: String,
    pub label: String,
    pub values: Vec<Option<i64>>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "bag/")]
pub struct PortalTrendBagAgeDto {
    pub recorded: i64,
    pub critical: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "bag/")]
pub struct BagPortalTrendDto {
    pub dates: Vec<String>,
    pub unit: String,
    pub series: Vec<PortalTrendSeriesDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bag_age: Option<PortalTrendBagAgeDto>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "bag/")]
pub struct CreateReplacementResultDto {
    pub batch_id: String,
    pub count: i32,
    pub replayed: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "bag/")]
pub struct CancelReplacementResultDto {
    pub batch_id: String,
    pub status: String,
    pub cancellation: BatchCancellationDto,
    pub replayed: bool,
}
