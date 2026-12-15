use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Level {
    pub z: u8,
    pub dpi: u32,
    pub width_px: u32,
    pub height_px: u32,
    pub cols: u32,
    pub rows: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageInfo {
    pub page: u32,
    pub width_pt: f32,
    pub height_pt: f32,
    pub preview_width: u32,
    pub preview_height: u32,
    pub levels: Vec<Level>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pages {
    pub sha256: String,
    pub page_count: u32,
    pub tile_size: u32,
    pub pages: Vec<PageInfo>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TileRect {
    pub x_offset: u32,
    pub y_offset: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Deserialize)]
pub struct QrInput {
    pub data: String,
    pub ecc: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct QrMatrix {
    pub size: usize,
    pub rows: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct StampQuery {
    pub w: f32,
    pub h: f32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlotResult {
    pub x: f64,
    pub y: f64,
    pub clear: bool,
    pub page_width_pt: f32,
    pub page_height_pt: f32,
}

#[derive(Debug, Deserialize)]
pub struct TileQuery {
    pub z: u8,
    pub x: u32,
    pub y: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OptimizedImageVariant {
    pub width: u32,
    pub height: u32,
    pub size: usize,
    pub sha256: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data_base64: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageOptimizeResponse {
    pub converted: bool,
    pub mime: String,
    pub main: OptimizedImageVariant,
    pub thumb: OptimizedImageVariant,
}
