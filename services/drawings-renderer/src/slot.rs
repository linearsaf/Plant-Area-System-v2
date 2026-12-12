use serde::Serialize;

const HALO: usize = 4;
const STRIDE: usize = 4;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlotResult {
    x: f64,
    y: f64,
    clear: bool,
    page_width_pt: f32,
    page_height_pt: f32,
}

pub fn find_stamp_slot(
    rgba: &[u8],
    img_w: u32,
    img_h: u32,
    page_w_pt: f32,
    page_h_pt: f32,
    badge_w_pt: f32,
    badge_h_pt: f32,
) -> SlotResult {
    let (w, h) = (img_w as usize, img_h as usize);
    let margin = 12.0_f32
        .max(0.02 * page_w_pt.min(page_h_pt))
        .min(0.25 * page_w_pt.min(page_h_pt));
    let fallback = SlotResult {
        x: (margin / page_w_pt).clamp(0.0, 1.0) as f64,
        y: (1.0 - (margin + badge_h_pt) / page_h_pt).clamp(0.0, 1.0) as f64,
        clear: false,
        page_width_pt: page_w_pt,
        page_height_pt: page_h_pt,
    };
    let (sx, sy) = (img_w as f32 / page_w_pt, img_h as f32 / page_h_pt);
    let (bw, bh) = (
        (badge_w_pt * sx).ceil() as usize,
        (badge_h_pt * sy).ceil() as usize,
    );
    let (mx, my) = (
        ((0.02 * page_w_pt).max(margin) * sx).ceil() as usize,
        ((0.02 * page_h_pt).max(margin) * sy).ceil() as usize,
    );
    let (mx, my) = (mx.max(HALO), my.max(HALO));
    if bw == 0
        || bh == 0
        || bw > w
        || bh > h
        || w - bw < 2 * mx
        || h - bh < 2 * my
        || rgba.len() != w * h * 4
    {
        return fallback;
    }

    let pitch = w + 1;
    let mut integral = vec![0_u32; pitch * (h + 1)];
    for y in 0..h {
        let mut row_ink = 0;
        for x in 0..w {
            let pixel = &rgba[(y * w + x) * 4..][..4];
            row_ink += u32::from(pixel[3] >= 16 && pixel[..3].iter().any(|&channel| channel < 245));
            integral[(y + 1) * pitch + x + 1] = row_ink + integral[y * pitch + x + 1];
        }
    }
    let ink = |x1: usize, y1: usize, x2: usize, y2: usize| {
        integral[y2 * pitch + x2] + integral[y1 * pitch + x1]
            - integral[y1 * pitch + x2]
            - integral[y2 * pitch + x1]
    };
    let (right, bottom) = (w - bw - mx, h - bh - my);
    let mut best = (u32::MAX, u32::MAX, mx, bottom);
    for y in (my..=bottom).step_by(STRIDE).chain(std::iter::once(bottom)) {
        for x in (mx..=right).step_by(STRIDE).chain(std::iter::once(right)) {
            let badge_ink = ink(x, y, x + bw, y + bh);
            let halo_ink = ink(x - HALO, y - HALO, x + bw + HALO, y + bh + HALO) - badge_ink;
            let strategic = (x - mx + bottom - y)
                .min(x - mx + y - my + 8)
                .min(right - x + y - my + 16)
                .min(right - x + y.abs_diff(bottom.saturating_sub(bh)) + 24);
            let candidate = (badge_ink, halo_ink * 4 + strategic as u32, x, y);
            best = best.min(candidate);
        }
    }
    let (badge_ink, _, x, y) = best;
    if badge_ink as f64 / (bw * bh) as f64 > 0.05 {
        return fallback;
    }
    SlotResult {
        x: x as f64 / w as f64,
        y: y as f64 / h as f64,
        clear: badge_ink == 0,
        ..fallback
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn find(pixels: &[u8]) -> SlotResult {
        find_stamp_slot(pixels, 300, 220, 300.0, 220.0, 80.0, 30.0)
    }

    #[test]
    fn prefers_bottom_left_on_blank_page() {
        let result = find(&vec![255; 300 * 220 * 4]);
        assert!(result.clear && result.x < 0.10 && result.y > 0.70);
    }

    #[test]
    fn moves_away_from_ink() {
        let mut pixels = vec![255; 300 * 220 * 4];
        for y in 130..220 {
            for x in 0..125 {
                pixels[(y * 300 + x) * 4] = 0;
            }
        }
        let result = find(&pixels);
        assert!(result.clear && (result.x >= 125.0 / 300.0 || result.y <= 100.0 / 220.0));
    }

    #[test]
    fn full_ink_falls_back_within_page() {
        let result = find(&[0, 0, 0, 255].repeat(300 * 220));
        assert!(!result.clear && (0.0..=1.0 - 80.0 / 300.0).contains(&result.x));
        assert!((0.0..=1.0 - 30.0 / 220.0).contains(&result.y));
    }
}
