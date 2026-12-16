use serde::Deserialize;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ConsumablesDocumentType {
    Consume,
    Return,
    Picklist,
}

impl ConsumablesDocumentType {
    pub fn title(self) -> &'static str {
        match self {
            Self::Consume => "R22 Consume Receipt",
            Self::Return => "R22 Return Receipt",
            Self::Picklist => "Bukti Penerimaan Picklist",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ConsumablesChannel {
    #[serde(rename = "self")]
    SelfService,
    Cashier,
}

impl ConsumablesChannel {
    pub fn label(self) -> &'static str {
        match self {
            Self::SelfService => "Mandiri",
            Self::Cashier => "R22 Cashier",
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConsumablesDocumentPdfRequest {
    pub document: ConsumablesPdfDocument,
    pub lines: Vec<ConsumablesPdfLine>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConsumablesPdfDocument {
    pub number: String,
    #[serde(rename = "type")]
    pub doc_type: ConsumablesDocumentType,
    pub created_at: String,
    #[serde(default)]
    pub hec_or_location: String,
    #[serde(default)]
    pub wo: String,
    #[serde(default)]
    pub note: String,
    pub requester_name: String,
    #[serde(default)]
    pub requester_nik: String,
    pub actor_name: String,
    pub channel: ConsumablesChannel,
    #[serde(default)]
    pub source_ref: String,
    #[serde(default)]
    pub reservation_no: String,
    #[serde(default)]
    pub equipment_no: String,
    #[serde(default)]
    pub cost_center_label: String,
    #[serde(default)]
    pub functional_location: String,
    #[serde(default)]
    pub required_date: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConsumablesPdfLine {
    pub line_no: u32,
    pub mmid: String,
    pub primary_name: String,
    #[serde(default)]
    pub description: String,
    pub quantity_display: String,
    pub unit: String,
    #[serde(default)]
    pub sap_quantity_display: Option<String>,
    #[serde(default)]
    pub sap_unit: Option<String>,
    #[serde(default)]
    pub pack_size_display: Option<String>,
}
