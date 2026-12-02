// Preview size and tile pyramid geometry (PRD §5.6). Pure functions; sizes are in display
// orientation (after the page's intrinsic /Rotate), which is what PDFium's matrix path expects.
use serde::{Deserialize, Serialize};

pub const PREVIEW_MAX_SIDE: u32 = 1280;
pub const TILE_SIZE: u32 = 512;
pub const MAX_VIRTUAL_SIDE: u32 = 24_000;
pub const LEVEL_DPI: [u32; 4] = [72, 144, 216, 350];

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

fn side(value: f32) -> u32 {
    (value.round() as u32).max(1)
}

pub fn preview_size(width_pt: f32, height_pt: f32) -> (u32, u32) {
    let s = PREVIEW_MAX_SIDE as f32 / width_pt.max(height_pt);
    (
        side(width_pt * s).min(PREVIEW_MAX_SIDE),
        side(height_pt * s).min(PREVIEW_MAX_SIDE),
    )
}

pub fn level(width_pt: f32, height_pt: f32, z: u8) -> Level {
    let dpi = LEVEL_DPI[z as usize];
    let mut scale = dpi as f32 / 72.0;
    let long = width_pt.max(height_pt) * scale;
    if long > MAX_VIRTUAL_SIDE as f32 {
        scale *= MAX_VIRTUAL_SIDE as f32 / long;
    }
    let width_px = side(width_pt * scale).min(MAX_VIRTUAL_SIDE);
    let height_px = side(height_pt * scale).min(MAX_VIRTUAL_SIDE);
    Level {
        z,
        dpi,
        width_px,
        height_px,
        cols: width_px.div_ceil(TILE_SIZE),
        rows: height_px.div_ceil(TILE_SIZE),
    }
}

/// Matrix scale (pixels per point) for a level; uses the rounded width so tiles meet exactly.
pub fn level_scale(width_pt: f32, level: &Level) -> f32 {
    level.width_px as f32 / width_pt
}

pub fn page_info(page: u32, width_pt: f32, height_pt: f32) -> PageInfo {
    let (preview_width, preview_height) = preview_size(width_pt, height_pt);
    PageInfo {
        page,
        width_pt,
        height_pt,
        preview_width,
        preview_height,
        levels: (0..LEVEL_DPI.len() as u8)
            .map(|z| level(width_pt, height_pt, z))
            .collect(),
    }
}

/// Pixel rectangle of tile (x, y); edge tiles are cropped to the level size. None = out of range.
pub fn tile_rect(level: &Level, x: u32, y: u32) -> Option<TileRect> {
    if x >= level.cols || y >= level.rows {
        return None;
    }
    let x_offset = x * TILE_SIZE;
    let y_offset = y * TILE_SIZE;
    Some(TileRect {
        x_offset,
        y_offset,
        width: TILE_SIZE.min(level.width_px - x_offset),
        height: TILE_SIZE.min(level.height_px - y_offset),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    // A0 landscape in points, as in the PRD example.
    const A0: (f32, f32) = (2384.0, 1684.0);

    #[test]
    fn a0_levels_match_the_prd_example() {
        let info = page_info(1, A0.0, A0.1);
        assert_eq!((info.preview_width, info.preview_height), (1280, 904));
        let dims: Vec<_> = info
            .levels
            .iter()
            .map(|l| (l.dpi, l.width_px, l.height_px, l.cols, l.rows))
            .collect();
        assert_eq!(
            dims,
            vec![
                (72, 2384, 1684, 5, 4),
                (144, 4768, 3368, 10, 7),
                (216, 7152, 5052, 14, 10),
                (350, 11589, 8186, 23, 16),
            ]
        );
    }

    #[test]
    fn portrait_preview_keeps_aspect_ratio() {
        assert_eq!(preview_size(842.0, 1191.0), (905, 1280));
    }

    #[test]
    fn abnormal_pages_are_capped_at_the_virtual_side() {
        let l = level(14_400.0, 1_000.0, 3);
        assert_eq!(l.width_px, MAX_VIRTUAL_SIDE);
        assert!(l.height_px < MAX_VIRTUAL_SIDE);
        assert_eq!(l.cols, MAX_VIRTUAL_SIDE.div_ceil(TILE_SIZE));
    }

    #[test]
    fn edge_tiles_are_cropped_and_out_of_range_is_none() {
        let l = level(A0.0, A0.1, 3);
        let first = tile_rect(&l, 0, 0).unwrap();
        assert_eq!((first.width, first.height), (512, 512));
        let corner = tile_rect(&l, l.cols - 1, l.rows - 1).unwrap();
        assert_eq!(corner.x_offset + corner.width, l.width_px);
        assert_eq!(corner.y_offset + corner.height, l.height_px);
        assert_eq!(corner.width, 11589 - 22 * 512);
        assert_eq!(corner.height, 8186 - 15 * 512);
        assert!(tile_rect(&l, l.cols, 0).is_none());
        assert!(tile_rect(&l, 0, l.rows).is_none());
    }

    #[test]
    fn tiny_pages_still_have_one_tile() {
        let l = level(0.4, 0.4, 0);
        assert_eq!((l.width_px, l.height_px, l.cols, l.rows), (1, 1, 1, 1));
    }
}
