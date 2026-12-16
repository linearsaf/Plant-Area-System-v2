use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportWorkbookRequest {
    pub sheets: Vec<ExportSheet>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSheet {
    pub name: String,
    #[serde(default)]
    pub headers: Vec<String>,
    #[serde(default)]
    pub widths: Vec<f64>,
    #[serde(default)]
    pub sticky_rows: u32,
    pub rows: Vec<Vec<ExportCell>>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "t", content = "v", rename_all = "camelCase")]
pub enum ExportCell {
    Empty,
    String(String),
    BoldString(String),
    Number(f64),
    Date(String),
    #[serde(rename = "dateTimeWib")]
    DateTimeWib(String),
}

#[derive(Debug, Deserialize)]
pub struct ParseExcelQuery {
    pub sheet: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ParseExcelResponse {
    pub sheet_name: String,
    pub headers: Vec<String>,
    pub rows: Vec<Vec<String>>,
    pub row_count: usize,
}
