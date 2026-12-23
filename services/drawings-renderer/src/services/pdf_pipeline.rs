// Consolidated PDF validation, selective raster recompression, vector QR stamping, and qpdf linearization.
// Mirrors packages/drawings-core/src/{pdf,pdf-compress}.ts while keeping memory bounded for 384 MB containers.
use std::collections::HashSet;
use std::fmt::Write as _;
use std::io::{Cursor, Read};
use std::time::Duration;

use chrono::{DateTime, Datelike, FixedOffset, Timelike};
use fast_image_resize as fr;
use flate2::read::ZlibDecoder;
use image::{ImageDecoder, ImageFormat, ImageReader, Limits, codecs::jpeg::JpegEncoder};
use lopdf::{Dictionary, Document, Object, ObjectId, Stream, dictionary};
use sha2::{Digest, Sha256};

use crate::errors::{self, AppError};
use crate::models::drawings::{StampPdfMeta, StampPlacement, StampScale};
use crate::services::{pdf_qpdf, qr};

pub const PDF_IMAGE_MIN_BYTES: usize = 32 * 1024;
pub const PDF_IMAGE_MIN_SIDE: u32 = 300;
pub const PDF_IMAGE_MAX_PIXELS: u64 = 60_000_000;
pub const PDF_IMAGE_MAX_RAW_BYTES: u64 = 96 * 1024 * 1024;
pub const PDF_IMAGE_TARGET_DPI: f64 = 220.0;
pub const PDF_IMAGE_MIN_MAX_SIDE: u32 = 2560;
pub const PDF_IMAGE_MAX_MAX_SIDE: u32 = 7000;
pub const PDF_COMPRESS_MIN_SAVING_BYTES: usize = 1024;
pub const PDF_COMPRESS_MIN_SAVING_RATIO: f64 = 0.02;

const STAMP_ASPECT_RATIO: f64 = 2.75;
const STAMP_BASE_A3_HEIGHT_PT: f64 = 64.0;
const WIB_OFFSET_SECS: i32 = 7 * 3600;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PageBox {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PlacedStamp {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub rotate: u16,
    pub placement: StampPlacement,
}

#[derive(Debug)]
pub struct ProcessPdfResult {
    pub page_count: u32,
    pub compressed: bool,
    pub sha256: String,
    pub page1_width_pt: f64,
    pub page1_height_pt: f64,
    pub bytes: Option<Vec<u8>>,
}

#[derive(Debug)]
pub struct StampPdfResult {
    pub page_count: u32,
    pub bytes: Vec<u8>,
    pub sha256: String,
    pub placement: StampPlacement,
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

pub fn should_keep_compressed(original_size: usize, candidate_size: usize) -> bool {
    if original_size == 0 || candidate_size == 0 || candidate_size >= original_size {
        return false;
    }
    let min_saving = PDF_COMPRESS_MIN_SAVING_BYTES
        .max(((original_size as f64) * PDF_COMPRESS_MIN_SAVING_RATIO).floor() as usize);
    original_size - candidate_size >= min_saving
}

pub fn max_raster_side_for_pages(page_sizes_pt: &[(f64, f64)]) -> u32 {
    let max_pt = page_sizes_pt
        .iter()
        .fold(0.0_f64, |acc, (w, h)| acc.max(*w).max(*h));
    if max_pt <= 0.0 {
        return PDF_IMAGE_MIN_MAX_SIDE;
    }
    let target = ((max_pt / 72.0) * PDF_IMAGE_TARGET_DPI).ceil() as u32;
    target.clamp(PDF_IMAGE_MIN_MAX_SIDE, PDF_IMAGE_MAX_MAX_SIDE)
}

pub fn normalize_rotation(angle: i64) -> u16 {
    let rounded = ((angle as f64 / 90.0).round() as i64) * 90;
    (((rounded % 360) + 360) % 360) as u16
}

fn pdf_number_f64(obj: &Object) -> Option<f64> {
    match obj {
        Object::Integer(i) => Some(*i as f64),
        Object::Real(r) => Some(f64::from(*r)),
        _ => None,
    }
}

fn pdf_number_i64(obj: &Object) -> Option<i64> {
    match obj {
        Object::Integer(i) => Some(*i),
        Object::Real(r) => Some(f64::from(*r).round() as i64),
        _ => None,
    }
}

fn deref_object<'a>(doc: &'a Document, mut obj: &'a Object) -> Option<&'a Object> {
    for _ in 0..8 {
        match obj {
            Object::Reference(id) => obj = doc.get_object(*id).ok()?,
            other => return Some(other),
        }
    }
    None
}

fn resolve_inherited_attr<'a>(
    doc: &'a Document,
    page_id: ObjectId,
    key: &[u8],
) -> Option<&'a Object> {
    let mut current_id = page_id;
    for _ in 0..32 {
        let dict = doc.get_dictionary(current_id).ok()?;
        if let Ok(val) = dict.get(key) {
            return deref_object(doc, val);
        }
        let parent_id = match dict.get(b"Parent").ok()? {
            Object::Reference(id) => *id,
            _ => return None,
        };
        current_id = parent_id;
    }
    None
}

fn parse_box(obj: &Object, doc: &Document) -> Option<PageBox> {
    let Object::Array(arr) = deref_object(doc, obj)? else {
        return None;
    };
    if arr.len() < 4 {
        return None;
    }
    let x0 = pdf_number_f64(deref_object(doc, &arr[0])?)?;
    let y0 = pdf_number_f64(deref_object(doc, &arr[1])?)?;
    let x1 = pdf_number_f64(deref_object(doc, &arr[2])?)?;
    let y1 = pdf_number_f64(deref_object(doc, &arr[3])?)?;
    if ![x0, y0, x1, y1].iter().all(|v| v.is_finite()) {
        return None;
    }
    let x = x0.min(x1);
    let y = y0.min(y1);
    let width = (x1 - x0).abs();
    let height = (y1 - y0).abs();
    if width <= 0.0 || height <= 0.0 {
        return None;
    }
    Some(PageBox {
        x,
        y,
        width,
        height,
    })
}

pub fn visible_page_box(doc: &Document, page_id: ObjectId) -> Result<PageBox, AppError> {
    let media = resolve_inherited_attr(doc, page_id, b"MediaBox")
        .and_then(|o| parse_box(o, doc))
        .ok_or_else(|| AppError::file_invalid("PDF rusak atau tidak mempunyai MediaBox."))?;
    let Some(crop) =
        resolve_inherited_attr(doc, page_id, b"CropBox").and_then(|o| parse_box(o, doc))
    else {
        return Ok(media);
    };
    let x = media.x.max(crop.x);
    let y = media.y.max(crop.y);
    let width = (media.x + media.width).min(crop.x + crop.width) - x;
    let height = (media.y + media.height).min(crop.y + crop.height) - y;
    if width > 0.0 && height > 0.0 {
        Ok(PageBox {
            x,
            y,
            width,
            height,
        })
    } else {
        Ok(media)
    }
}

pub fn page_rotation(doc: &Document, page_id: ObjectId) -> u16 {
    resolve_inherited_attr(doc, page_id, b"Rotate")
        .and_then(pdf_number_i64)
        .map(normalize_rotation)
        .unwrap_or(0)
}

pub fn visual_size(page_box: PageBox, rotation: u16) -> (f64, f64, u16) {
    let sideways = rotation == 90 || rotation == 270;
    if sideways {
        (page_box.height, page_box.width, rotation)
    } else {
        (page_box.width, page_box.height, rotation)
    }
}

pub fn parse_and_validate_pdf(bytes: &[u8]) -> Result<Document, AppError> {
    let head = &bytes[..bytes.len().min(1024)];
    if !head.windows(5).any(|w| w == b"%PDF-") {
        return Err(AppError::file_invalid("File bukan PDF."));
    }
    let doc = match Document::load_mem(bytes) {
        Ok(doc) => doc,
        Err(lopdf::Error::Decryption(_)) => {
            return Err(AppError::file_invalid(
                "PDF terenkripsi atau berpassword tidak dapat diterima.",
            ));
        }
        Err(_) => {
            return Err(AppError::file_invalid("PDF rusak atau tidak dapat dibaca."));
        }
    };
    if doc.is_encrypted() {
        return Err(AppError::file_invalid(
            "PDF terenkripsi atau berpassword tidak dapat diterima.",
        ));
    }
    let pages = doc.get_pages();
    let Some((&page_num, &first_id)) = pages.iter().next() else {
        return Err(AppError::file_invalid("PDF tidak mempunyai halaman."));
    };
    if page_num == 0 {
        return Err(AppError::file_invalid(
            "PDF rusak atau tidak mempunyai halaman.",
        ));
    }
    let _ = visible_page_box(&doc, first_id)?;
    Ok(doc)
}

pub fn compute_stamp_dimensions(
    visual_w: f64,
    visual_h: f64,
    scale: StampScale,
) -> (f64, f64, f64) {
    let area_factor = ((visual_w * visual_h) / (1191.0 * 842.0)).sqrt();
    let paper_factor = area_factor.clamp(0.78, 1.55);
    let height_pt = (STAMP_BASE_A3_HEIGHT_PT * paper_factor * scale.multiplier())
        .min(0.45 * visual_h)
        .min((0.45 * visual_w) / STAMP_ASPECT_RATIO);
    let shortest = visual_w.min(visual_h);
    let margin_pt = (0.02 * shortest).max(12.0).min(0.25 * shortest);
    (height_pt, height_pt * STAMP_ASPECT_RATIO, margin_pt)
}

pub fn clamp_stamp_placement(
    placement: StampPlacement,
    visual_w: f64,
    visual_h: f64,
) -> StampPlacement {
    let (height_pt, width_pt, margin_pt) =
        compute_stamp_dimensions(visual_w, visual_h, placement.scale);
    let min_x = margin_pt / visual_w;
    let max_x = 1.0 - (width_pt + margin_pt) / visual_w;
    let min_y = margin_pt / visual_h;
    let max_y = 1.0 - (height_pt + margin_pt) / visual_h;
    StampPlacement {
        x: min_x.max(placement.x.min(max_x)),
        y: min_y.max(placement.y.min(max_y)),
        scale: placement.scale,
    }
}

pub fn default_stamp_placement(visual_w: f64, visual_h: f64, scale: StampScale) -> StampPlacement {
    clamp_stamp_placement(
        StampPlacement {
            x: 0.0,
            y: 1.0,
            scale,
        },
        visual_w,
        visual_h,
    )
}

pub fn stamp_placement_to_pdf(
    page_box: PageBox,
    angle: u16,
    placement: Option<StampPlacement>,
) -> PlacedStamp {
    let (visual_w, visual_h, rotation) =
        visual_size(page_box, normalize_rotation(i64::from(angle)));
    let bounded = match placement {
        Some(p) => clamp_stamp_placement(p, visual_w, visual_h),
        None => default_stamp_placement(visual_w, visual_h, StampScale::Md),
    };
    let (height, width, _) = compute_stamp_dimensions(visual_w, visual_h, bounded.scale);
    let vx = bounded.x * visual_w;
    let vy = (1.0 - bounded.y) * visual_h - height;
    let (x, y) = match rotation {
        90 => (page_box.x + page_box.width - vy, page_box.y + vx),
        180 => (
            page_box.x + page_box.width - vx,
            page_box.y + page_box.height - vy,
        ),
        270 => (page_box.x + vy, page_box.y + page_box.height - vx),
        _ => (page_box.x + vx, page_box.y + vy),
    };
    PlacedStamp {
        x,
        y,
        width,
        height,
        rotate: rotation,
        placement: bounded,
    }
}

pub fn format_stamp_time_wib(iso_or_epoch: &str) -> Result<String, AppError> {
    let dt = DateTime::parse_from_rfc3339(iso_or_epoch.trim())
        .map_err(|_| AppError::bad_request("Timestamp approval tidak valid."))?;
    let wib = FixedOffset::east_opt(WIB_OFFSET_SECS).expect("valid WIB offset");
    let local = dt.with_timezone(&wib);
    Ok(format!(
        "{:02}/{:02}/{:04} {:02}:{:02}",
        local.day(),
        local.month(),
        local.year(),
        local.hour(),
        local.minute()
    ))
}

fn fold_to_winansi_char(ch: char) -> u8 {
    let cp = ch as u32;
    if (0x20..=0x7E).contains(&cp) {
        return cp as u8;
    }
    if (0xA0..=0xFF).contains(&cp) {
        return cp as u8;
    }
    match ch {
        '€' => 0x80,
        '‚' => 0x82,
        'ƒ' => 0x83,
        '„' => 0x84,
        '…' => 0x85,
        '†' => 0x86,
        '‡' => 0x87,
        'ˆ' => 0x88,
        '‰' => 0x89,
        'Š' => 0x8A,
        '‹' => 0x8B,
        'Œ' => 0x8C,
        'Ž' => 0x8E,
        '‘' => 0x91,
        '’' => 0x92,
        '“' => 0x93,
        '”' => 0x94,
        '•' => 0x95,
        '–' => 0x96,
        '—' => 0x97,
        '˜' => 0x98,
        '™' => 0x99,
        'š' => 0x9A,
        '›' => 0x9B,
        'œ' => 0x9C,
        'ž' => 0x9E,
        'Ÿ' => 0x9F,
        c if c.is_control() => b' ',
        _ => b'?',
    }
}

fn to_winansi_bytes(input: &str) -> Vec<u8> {
    input.chars().map(fold_to_winansi_char).collect()
}

fn helvetica_char_width_em(byte: u8) -> f64 {
    let units: f64 = match byte {
        b' ' => 278.0,
        b'!' | b'i' | b'j' | b'l' | b'|' => 278.0,
        b'"' => 355.0,
        b'#' | b'$' | b'0'..=b'9' => 556.0,
        b'%' => 889.0,
        b'&' => 667.0,
        b'\'' => 191.0,
        b'(' | b')' | b'-' | b'[' | b']' => 333.0,
        b'*' => 389.0,
        b'+' | b'<' | b'=' | b'>' | b'~' => 584.0,
        b',' | b'.' | b':' | b';' => 278.0,
        b'/' | b'\\' => 278.0,
        b'?'
        | b'J'
        | b'a'..=b'e'
        | b'g'
        | b'h'
        | b'k'
        | b'n'..=b'q'
        | b'u'
        | b'v'
        | b'x'..=b'z' => 556.0,
        b'@' => 1015.0,
        b'A' | b'B' | b'E' | b'K' | b'P' | b'R' | b'S' | b'V' | b'X' | b'Y' => 667.0,
        b'C' | b'D' | b'H' | b'N' | b'U' => 722.0,
        b'F' | b'T' | b'Z' => 611.0,
        b'G' | b'O' | b'Q' => 778.0,
        b'I' | b'f' | b't' => 278.0,
        b'L' | b'_' => 556.0,
        b'M' => 833.0,
        b'W' => 944.0,
        b'^' => 469.0,
        b'm' => 833.0,
        b'r' => 333.0,
        b's' => 500.0,
        b'w' => 722.0,
        0xB7 => 278.0, // middle dot `·`
        _ => 556.0,
    };
    units / 1000.0
}

fn measure_winansi_width(bytes: &[u8], font_size: f64) -> f64 {
    bytes
        .iter()
        .map(|&b| helvetica_char_width_em(b) * font_size * 1.03)
        .sum()
}

fn fit_winansi_text(value: &str, font_size: f64, max_width: f64) -> Vec<u8> {
    let mut bytes = to_winansi_bytes(value);
    if max_width <= 0.0 {
        return Vec::new();
    }
    if measure_winansi_width(&bytes, font_size) <= max_width {
        return bytes;
    }
    while !bytes.is_empty() {
        let mut with_dots = bytes.clone();
        with_dots.extend_from_slice(b"...");
        if measure_winansi_width(&with_dots, font_size) <= max_width {
            return with_dots;
        }
        bytes.pop();
    }
    b"...".to_vec()
}

fn write_pdf_literal_string(buf: &mut String, bytes: &[u8]) {
    buf.push('(');
    for &b in bytes {
        match b {
            b'\\' => buf.push_str("\\\\"),
            b'(' => buf.push_str("\\("),
            b')' => buf.push_str("\\)"),
            0x20..=0x7E => buf.push(b as char),
            _ => {
                let _ = write!(buf, "\\{b:03o}");
            }
        }
    }
    buf.push(')');
}

fn build_stamp_form_stream(
    doc: &mut Document,
    placed: PlacedStamp,
    meta: &StampPdfMeta,
    qr_rows: &[String],
) -> Result<ObjectId, AppError> {
    let width = placed.width;
    let height = placed.height;
    let border = 0.6_f64.min(height * 0.06);
    let formatted_time = format_stamp_time_wib(&meta.approved_at)?;

    let mut content = String::with_capacity(4096);
    // White card with crisp light-slate border.
    let _ = writeln!(
        content,
        "q\n1 1 1 rg\n0.8 0.83 0.87 RG\n{border:.4} w\n{:.4} {:.4} {:.4} {:.4} re\nB",
        border / 2.0,
        border / 2.0,
        width - border,
        height - border,
    );

    // Run-length merged vector QR modules on left square.
    let quiet = 4.0_f64;
    let inset = height * 0.08;
    let module = (height - 2.0 * inset) / (qr_rows.len() as f64 + 2.0 * quiet);
    let _ = writeln!(content, "0.06 0.08 0.1 rg");
    for (row_idx, row) in qr_rows.iter().enumerate() {
        let bytes = row.as_bytes();
        let mut x = 0_usize;
        while x < bytes.len() {
            if bytes[x] != b'1' {
                x += 1;
                continue;
            }
            let start = x;
            while x < bytes.len() && bytes[x] == b'1' {
                x += 1;
            }
            let rx = inset + (quiet + start as f64) * module;
            let ry = height - inset - (quiet + row_idx as f64 + 1.0) * module;
            let rw = (x - start) as f64 * module;
            let _ = writeln!(content, "{rx:.4} {ry:.4} {rw:.4} {module:.4} re\nf");
        }
    }

    // Label/value text lines on the right side of the QR badge.
    let tx = height * 1.02;
    let max_width = (width - tx - inset).max(1.0);
    let status_val = format!("Released \u{00b7} Rev {}", meta.revision_no.trim());
    let pairs = [
        ("Released by", meta.approved_by.as_str()),
        ("Released", formatted_time.as_str()),
        ("Status", status_val.as_str()),
    ];
    let label_size = height * 0.098;
    let value_size = height * 0.12;
    for (idx, (label, value)) in pairs.iter().enumerate() {
        let y = height * (0.84 - idx as f64 * 0.285);
        let vy = y - height * 0.13;
        let _ = writeln!(
            content,
            "BT\n/F1 {label_size:.4} Tf\n1 0 0 1 {tx:.4} {y:.4} Tm"
        );
        write_pdf_literal_string(&mut content, &to_winansi_bytes(label));
        let _ = writeln!(content, " Tj\nET");

        let fitted = fit_winansi_text(value, value_size, max_width);
        let _ = writeln!(
            content,
            "BT\n/F2 {value_size:.4} Tf\n1 0 0 1 {tx:.4} {vy:.4} Tm"
        );
        write_pdf_literal_string(&mut content, &fitted);
        let _ = writeln!(content, " Tj\nET");
    }
    content.push_str("Q\n");

    let f1_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica-Bold",
        "Encoding" => "WinAnsiEncoding",
    });
    let f2_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica",
        "Encoding" => "WinAnsiEncoding",
    });

    let form_dict = dictionary! {
        "Type" => "XObject",
        "Subtype" => "Form",
        "FormType" => 1,
        "BBox" => vec![0.into(), 0.into(), Object::Real(width as f32), Object::Real(height as f32)],
        "Resources" => dictionary! {
            "Font" => dictionary! {
                "F1" => f1_id,
                "F2" => f2_id,
            }
        },
    };
    let form_stream = Stream::new(form_dict, content.into_bytes());
    Ok(doc.add_object(form_stream))
}

fn ensure_page_resources_xobject(
    doc: &mut Document,
    page_id: ObjectId,
    form_id: ObjectId,
) -> Result<String, AppError> {
    let inherited_res = resolve_inherited_attr(doc, page_id, b"Resources").cloned();
    let page_has_res = doc
        .get_dictionary(page_id)
        .map(|d| d.has(b"Resources"))
        .unwrap_or(false);

    if !page_has_res {
        let res_dict = match inherited_res {
            Some(Object::Dictionary(d)) => d,
            Some(_) => {
                return Err(errors::pdf_pipeline_fallback(
                    "Struktur Resources PDF memerlukan jalur Node.",
                ));
            }
            None => Dictionary::new(),
        };
        if let Ok(Object::Dictionary(page_dict)) = doc.get_object_mut(page_id) {
            page_dict.set("Resources", Object::Dictionary(res_dict));
        }
    }

    let res_ref_or_inline = doc
        .get_dictionary(page_id)
        .ok()
        .and_then(|d| d.get(b"Resources").ok().cloned());
    let res_target_id = match res_ref_or_inline {
        Some(Object::Reference(id)) => id,
        Some(Object::Dictionary(_)) => page_id,
        _ => {
            return Err(errors::pdf_pipeline_fallback(
                "Struktur Resources halaman tidak dapat dimodifikasi.",
            ));
        }
    };

    let xobj_ref_id = {
        let res_dict = if res_target_id == page_id {
            doc.get_dictionary(page_id)
                .ok()
                .and_then(|d| d.get(b"Resources").ok())
                .and_then(|o| o.as_dict().ok())
        } else {
            doc.get_dictionary(res_target_id).ok()
        };
        let Some(rd) = res_dict else {
            return Err(errors::pdf_pipeline_fallback(
                "Dictionary Resources PDF tidak ditemukan.",
            ));
        };
        match rd.get(b"XObject") {
            Ok(Object::Reference(id)) => Some(*id),
            Ok(Object::Dictionary(_)) => None,
            Err(_) => None,
            Ok(_) => {
                return Err(errors::pdf_pipeline_fallback(
                    "Dictionary XObject PDF bukan tipe objek standar.",
                ));
            }
        }
    };

    let mut idx = 1_u32;
    let pick_name = |dict: &Dictionary, idx: &mut u32| loop {
        let candidate = format!("PlantQrStamp{}", *idx);
        *idx += 1;
        if !dict.has(candidate.as_bytes()) {
            return candidate;
        }
    };

    if let Some(xid) = xobj_ref_id {
        let Ok(Object::Dictionary(xdict)) = doc.get_object_mut(xid) else {
            return Err(errors::pdf_pipeline_fallback(
                "Referensi XObject PDF tidak valid.",
            ));
        };
        let name = pick_name(xdict, &mut idx);
        xdict.set(name.as_bytes(), Object::Reference(form_id));
        return Ok(name);
    }

    let res_mut = if res_target_id == page_id {
        doc.get_object_mut(page_id)
            .ok()
            .and_then(|o| o.as_dict_mut().ok())
            .and_then(|p| p.get_mut(b"Resources").ok())
            .and_then(|o| o.as_dict_mut().ok())
    } else {
        doc.get_object_mut(res_target_id)
            .ok()
            .and_then(|o| o.as_dict_mut().ok())
    };
    let Some(res_dict) = res_mut else {
        return Err(errors::pdf_pipeline_fallback(
            "Dictionary Resources tidak dapat ditulis.",
        ));
    };
    if !res_dict.has(b"XObject") {
        res_dict.set("XObject", dictionary! {});
    }
    let Ok(xdict) = res_dict.get_mut(b"XObject").and_then(|o| o.as_dict_mut()) else {
        return Err(errors::pdf_pipeline_fallback(
            "Dictionary XObject tidak dapat ditulis.",
        ));
    };
    let name = pick_name(xdict, &mut idx);
    xdict.set(name.as_bytes(), Object::Reference(form_id));
    Ok(name)
}

fn prepend_and_append_contents(
    doc: &mut Document,
    page_id: ObjectId,
    prefix: &[u8],
    suffix: &[u8],
) -> Result<(), AppError> {
    let prefix_id = doc.add_object(Stream::new(dictionary! {}, prefix.to_vec()));
    let suffix_id = doc.add_object(Stream::new(dictionary! {}, suffix.to_vec()));

    let existing = doc
        .get_dictionary(page_id)
        .ok()
        .and_then(|d| d.get(b"Contents").ok());
    let mut arr = Vec::new();
    arr.push(Object::Reference(prefix_id));
    if let Some(content) = existing {
        match deref_object(doc, content) {
            Some(Object::Null) => {}
            Some(Object::Array(items)) => arr.extend(items.iter().cloned()),
            Some(Object::Stream(_)) if matches!(content, Object::Reference(_)) => {
                arr.push(content.clone());
            }
            _ => {
                return Err(errors::pdf_pipeline_fallback(
                    "Konten halaman PDF tidak berformat standar.",
                ));
            }
        }
    }
    arr.push(Object::Reference(suffix_id));

    if let Ok(Object::Dictionary(page_dict)) = doc.get_object_mut(page_id) {
        page_dict.set("Contents", Object::Array(arr));
        Ok(())
    } else {
        Err(errors::pdf_pipeline_fallback(
            "Halaman PDF tidak dapat diperbarui.",
        ))
    }
}

/// Inserts one vector QR stamp onto Page 1 in memory; returns modified PDF bytes + clamped placement.
pub fn stamp_pdf_document(source: &[u8], meta: &StampPdfMeta) -> Result<StampPdfResult, AppError> {
    if meta.approved_by.trim().is_empty() || meta.revision_no.trim().is_empty() {
        return Err(AppError::bad_request(
            "Data approval (approvedBy dan revisionNo) wajib diisi.",
        ));
    }
    let qr_matrix = qr::make_matrix(&meta.verify_url, Some("M")).map_err(AppError::bad_request)?;
    let mut doc = parse_and_validate_pdf(source)?;
    let pages = doc.get_pages();
    let page_count = pages.len() as u32;
    let (&_pnum, &page1_id) = pages
        .iter()
        .next()
        .ok_or_else(|| AppError::file_invalid("PDF tidak mempunyai halaman."))?;

    let page_box = visible_page_box(&doc, page1_id)?;
    let angle = page_rotation(&doc, page1_id);
    let placed = stamp_placement_to_pdf(page_box, angle, meta.placement);
    let form_id = build_stamp_form_stream(&mut doc, placed, meta, &qr_matrix.rows)?;
    let xobj_name = ensure_page_resources_xobject(&mut doc, page1_id, form_id)?;

    let (a, b, c, d) = match placed.rotate {
        90 => (0.0, 1.0, -1.0, 0.0),
        180 => (-1.0, 0.0, 0.0, -1.0),
        270 => (0.0, -1.0, 1.0, 0.0),
        _ => (1.0, 0.0, 0.0, 1.0),
    };
    let suffix = format!(
        "\nQ\nq\n{a} {b} {c} {d} {:.4} {:.4} cm\n/{xobj_name} Do\nQ\n",
        placed.x, placed.y
    );
    prepend_and_append_contents(&mut doc, page1_id, b"q\n", suffix.as_bytes())?;

    let mut out = Vec::new();
    doc.save_to(&mut out)
        .map_err(|_| errors::pdf_pipeline_fallback("PDF gagal disimpan ulang di Rust."))?;
    let sha256 = sha256_hex(&out);

    Ok(StampPdfResult {
        page_count,
        bytes: out,
        sha256,
        placement: placed.placement,
    })
}

#[derive(Clone, Copy)]
enum RasterFilter {
    None,
    Flate,
    Dct,
}

struct ImageCandidate {
    id: ObjectId,
    width: u32,
    height: u32,
    channels: u8,
    filter: RasterFilter,
    interpolate: Option<Object>,
}

fn resolve_color_channels(doc: &Document, dict: &Dictionary) -> Option<u8> {
    let cs = dict
        .get(b"ColorSpace")
        .ok()
        .and_then(|o| deref_object(doc, o))?;
    match cs {
        Object::Name(name) if name.as_slice() == b"DeviceRGB" => Some(3),
        Object::Name(name) if name.as_slice() == b"DeviceGray" => Some(1),
        Object::Array(arr) if arr.len() >= 2 => {
            let tag = deref_object(doc, &arr[0])?;
            if let Object::Name(n) = tag
                && n.as_slice() == b"ICCBased"
            {
                let profile = deref_object(doc, &arr[1])?;
                if let Object::Stream(stream) = profile
                    && let Ok(n_obj) = stream.dict.get(b"N")
                    && let Some(n) = deref_object(doc, n_obj).and_then(pdf_number_i64)
                    && (n == 1 || n == 3)
                {
                    return Some(n as u8);
                }
            }
            None
        }
        _ => None,
    }
}

fn resolve_raster_filter(doc: &Document, dict: &Dictionary) -> Option<RasterFilter> {
    let raw_filter = match dict.get(b"Filter") {
        Ok(o) => Some(deref_object(doc, o)?),
        Err(_) => return Some(RasterFilter::None),
    };
    let single = match raw_filter {
        None | Some(Object::Null) => return Some(RasterFilter::None),
        Some(Object::Array(arr)) => {
            if arr.len() != 1 {
                return None;
            }
            deref_object(doc, &arr[0])?
        }
        Some(other) => other,
    };
    let Object::Name(name) = single else {
        return None;
    };
    if name.as_slice() == b"DCTDecode" {
        return Some(RasterFilter::Dct);
    }
    if name.as_slice() == b"FlateDecode" {
        if let Ok(raw_parms) = dict.get(b"DecodeParms") {
            let mut parms = deref_object(doc, raw_parms)?;
            if let Object::Array(arr) = parms {
                if arr.len() != 1 {
                    return None;
                }
                parms = deref_object(doc, &arr[0])?;
            }
            match parms {
                Object::Null => {}
                Object::Dictionary(d) => {
                    if let Ok(pred_obj) = d.get(b"Predictor") {
                        let pred = deref_object(doc, pred_obj)?;
                        if !matches!(pred, Object::Null) && pdf_number_i64(pred) != Some(1) {
                            return None;
                        }
                    }
                }
                _ => return None,
            }
        }
        return Some(RasterFilter::Flate);
    }
    None
}

fn inspect_image_candidate(
    doc: &Document,
    id: ObjectId,
    stream: &Stream,
) -> Option<ImageCandidate> {
    let dict = &stream.dict;
    let subtype = dict
        .get(b"Subtype")
        .ok()
        .and_then(|o| deref_object(doc, o))?;
    if !matches!(subtype, Object::Name(n) if n.as_slice() == b"Image") {
        return None;
    }
    if let Ok(im) = dict.get(b"ImageMask")
        && matches!(deref_object(doc, im), Some(Object::Boolean(true)))
    {
        return None;
    }
    if dict.has(b"Mask") || dict.has(b"SMask") || dict.has(b"Decode") {
        return None;
    }
    let width_i = dict
        .get(b"Width")
        .ok()
        .and_then(|o| deref_object(doc, o))
        .and_then(pdf_number_i64)?;
    let height_i = dict
        .get(b"Height")
        .ok()
        .and_then(|o| deref_object(doc, o))
        .and_then(pdf_number_i64)?;
    let width = u32::try_from(width_i).ok().filter(|&w| w > 0)?;
    let height = u32::try_from(height_i).ok().filter(|&h| h > 0)?;

    if width.max(height) < PDF_IMAGE_MIN_SIDE || stream.content.len() < PDF_IMAGE_MIN_BYTES {
        return None;
    }
    let pixels = u64::from(width).saturating_mul(u64::from(height));
    if pixels > PDF_IMAGE_MAX_PIXELS {
        return None;
    }
    let bpc = dict
        .get(b"BitsPerComponent")
        .ok()
        .and_then(|o| deref_object(doc, o))
        .and_then(pdf_number_i64)?;
    if bpc != 8 {
        return None;
    }
    let channels = resolve_color_channels(doc, dict)?;
    let filter = resolve_raster_filter(doc, dict)?;
    if !matches!(filter, RasterFilter::Dct)
        && pixels.saturating_mul(u64::from(channels)) > PDF_IMAGE_MAX_RAW_BYTES
    {
        return None;
    }

    let interpolate = dict.get(b"Interpolate").ok().cloned();
    Some(ImageCandidate {
        id,
        width,
        height,
        channels,
        filter,
        interpolate,
    })
}

fn fit_inside(w: u32, h: u32, max_side: u32) -> (u32, u32) {
    let longest = w.max(h);
    if longest <= max_side {
        return (w, h);
    }
    let scale = f64::from(max_side) / f64::from(longest);
    let nw = (f64::from(w) * scale)
        .round()
        .clamp(1.0, f64::from(max_side)) as u32;
    let nh = (f64::from(h) * scale)
        .round()
        .clamp(1.0, f64::from(max_side)) as u32;
    (nw, nh)
}

fn recompress_single_image(
    candidate: &ImageCandidate,
    content: &[u8],
    max_side: u32,
) -> Option<(u32, u32, Vec<u8>)> {
    let expected_len = usize::try_from(
        u64::from(candidate.width)
            .checked_mul(u64::from(candidate.height))?
            .checked_mul(u64::from(candidate.channels))?,
    )
    .ok()?;
    if expected_len as u64 > PDF_IMAGE_MAX_RAW_BYTES {
        return None;
    }

    let (src_w, src_h, raw_pixels): (u32, u32, Vec<u8>) = match candidate.filter {
        RasterFilter::Dct => {
            let mut decoder = ImageReader::with_format(Cursor::new(content), ImageFormat::Jpeg)
                .into_decoder()
                .ok()?;
            let (w, h) = decoder.dimensions();
            if w == 0 || h == 0 || u64::from(w).saturating_mul(u64::from(h)) > PDF_IMAGE_MAX_PIXELS
            {
                return None;
            }
            let mut limits = Limits::default();
            limits.max_image_width = Some(w);
            limits.max_image_height = Some(h);
            limits.max_alloc = Some(PDF_IMAGE_MAX_RAW_BYTES);
            decoder.set_limits(limits).ok()?;
            let dyn_img = image::DynamicImage::from_decoder(decoder).ok()?;
            let pixels = if candidate.channels == 1 {
                dyn_img.into_luma8().into_raw()
            } else {
                dyn_img.into_rgb8().into_raw()
            };
            (w, h, pixels)
        }
        RasterFilter::Flate => {
            let mut decoded = Vec::with_capacity(expected_len.min(4 * 1024 * 1024));
            let decoder = ZlibDecoder::new(content);
            decoder
                .take((expected_len as u64).saturating_add(1))
                .read_to_end(&mut decoded)
                .ok()?;
            if decoded.len() != expected_len {
                return None;
            }
            (candidate.width, candidate.height, decoded)
        }
        RasterFilter::None => {
            if content.len() != expected_len {
                return None;
            }
            (candidate.width, candidate.height, content.to_vec())
        }
    };

    let (dst_w, dst_h) = fit_inside(src_w, src_h, max_side);
    let pixel_type = if candidate.channels == 1 {
        fr::PixelType::U8
    } else {
        fr::PixelType::U8x3
    };
    let resized_pixels = if dst_w == src_w && dst_h == src_h {
        raw_pixels
    } else {
        let src = fr::images::Image::from_vec_u8(src_w, src_h, raw_pixels, pixel_type).ok()?;
        let mut dst = fr::images::Image::new(dst_w, dst_h, pixel_type);
        let mut resizer = fr::Resizer::new();
        let opts = fr::ResizeOptions::new()
            .resize_alg(fr::ResizeAlg::Convolution(fr::FilterType::Lanczos3));
        resizer.resize(&src, &mut dst, &opts).ok()?;
        dst.into_vec()
    };

    let color_type = if candidate.channels == 1 {
        image::ExtendedColorType::L8
    } else {
        image::ExtendedColorType::Rgb8
    };
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, 82)
        .encode(&resized_pixels, dst_w, dst_h, color_type)
        .ok()?;
    drop(resized_pixels);

    if jpeg.is_empty() || jpeg.len() >= (content.len() * 9) / 10 {
        return None;
    }
    Some((dst_w, dst_h, jpeg))
}

/// Selective raster image recompression on a parsed PDF document; vector paths and fonts stay intact.
pub fn recompress_pdf_images(doc: &mut Document, max_side: u32) -> usize {
    let mut mask_ids = HashSet::new();
    for obj in doc.objects.values() {
        let dict = match obj {
            Object::Dictionary(d) => Some(d),
            Object::Stream(s) => Some(&s.dict),
            _ => None,
        };
        if let Some(d) = dict {
            for key in [b"SMask".as_slice(), b"Mask".as_slice()] {
                if let Ok(Object::Reference(ref_id)) = d.get(key) {
                    mask_ids.insert(*ref_id);
                }
            }
        }
    }

    let mut candidates = Vec::new();
    for (&id, obj) in &doc.objects {
        if mask_ids.contains(&id) {
            continue;
        }
        if let Object::Stream(stream) = obj
            && let Some(candidate) = inspect_image_candidate(doc, id, stream)
        {
            candidates.push(candidate);
        }
    }

    let mut replaced = 0_usize;
    for candidate in candidates {
        let Some(Object::Stream(stream)) = doc.objects.get(&candidate.id) else {
            continue;
        };
        let Some((w, h, jpeg)) = recompress_single_image(&candidate, &stream.content, max_side)
        else {
            continue;
        };

        let mut new_dict = dictionary! {
            "Type" => "XObject",
            "Subtype" => "Image",
            "Width" => i64::from(w),
            "Height" => i64::from(h),
            "ColorSpace" => if candidate.channels == 1 { "DeviceGray" } else { "DeviceRGB" },
            "BitsPerComponent" => 8,
            "Filter" => "DCTDecode",
            "Length" => jpeg.len() as i64,
        };
        if let Some(interp) = candidate.interpolate {
            new_dict.set("Interpolate", interp);
        }
        let mut new_stream = Stream::new(new_dict, jpeg);
        new_stream.allows_compression = false;
        doc.objects.insert(candidate.id, Object::Stream(new_stream));
        replaced += 1;
    }

    replaced
}

fn collect_page_sizes(doc: &Document) -> Result<Vec<(f64, f64)>, AppError> {
    let mut out = Vec::new();
    for &page_id in doc.get_pages().values() {
        let b = visible_page_box(doc, page_id)?;
        let (vw, vh, _) = visual_size(b, page_rotation(doc, page_id));
        out.push((vw, vh));
    }
    Ok(out)
}

fn assert_stampable_bytes(bytes: &[u8]) -> Result<(), AppError> {
    let dummy_meta = StampPdfMeta {
        approved_by: "Uji stamp".to_string(),
        approved_at: "1970-01-01T00:00:00Z".to_string(),
        revision_no: "0".to_string(),
        verify_url: "https://tq-cmms.invalid/drawings/verify/0123456789abcdef012345".to_string(),
        placement: None,
        auto_slot: false,
        compress: false,
    };
    match stamp_pdf_document(bytes, &dummy_meta) {
        Ok(_) => Ok(()),
        Err(AppError::ServiceUnavailable { .. }) => Ok(()),
        Err(_) => Err(AppError::file_invalid(
            "PDF tidak dapat diberi stamp approval. Simpan ulang PDF lalu unggah lagi.",
        )),
    }
}

/// Validates PDF, optionally recompresses large raster XObjects and runs qpdf linearization with
/// never-worse guarantee and stamp dry-run verification.
pub async fn process_pdf(
    original: &[u8],
    compress: bool,
    qpdf_bin: &str,
    qpdf_timeout: Duration,
) -> Result<ProcessPdfResult, AppError> {
    let orig_len = original.len();
    let orig_sha256 = sha256_hex(original);
    let owned_for_stage1 = original.to_vec();

    let (page_count, p1_w, p1_h, stage1_bytes) = tokio::task::spawn_blocking(move || {
        let mut doc = parse_and_validate_pdf(&owned_for_stage1)?;
        let sizes = collect_page_sizes(&doc)?;
        let page_count = sizes.len() as u32;
        let (p1_w, p1_h) = sizes[0];
        if !compress {
            return Ok::<_, AppError>((page_count, p1_w, p1_h, None));
        }

        let max_side = max_raster_side_for_pages(&sizes);
        let replaced = recompress_pdf_images(&mut doc, max_side);
        let mut stage1: Option<Vec<u8>> = None;
        if replaced > 0 {
            let mut buf = Vec::new();
            if doc.save_to(&mut buf).is_ok() && buf.len() < owned_for_stage1.len() {
                stage1 = Some(buf);
            }
        }
        Ok((page_count, p1_w, p1_h, stage1))
    })
    .await
    .map_err(|_| errors::internal())??;

    if !compress {
        let copy = original.to_vec();
        tokio::task::spawn_blocking(move || assert_stampable_bytes(&copy))
            .await
            .map_err(|_| errors::internal())??;
        return Ok(ProcessPdfResult {
            page_count,
            compressed: false,
            sha256: orig_sha256,
            page1_width_pt: p1_w,
            page1_height_pt: p1_h,
            bytes: None,
        });
    }

    let qpdf_input = stage1_bytes.as_deref().unwrap_or(original);
    let qpdf_bytes = pdf_qpdf::linearize_pdf(qpdf_input, qpdf_bin, qpdf_timeout).await;

    let best = match (stage1_bytes, qpdf_bytes) {
        (Some(s1), Some(qb)) => {
            if qb.len() <= s1.len() {
                Some(qb)
            } else {
                Some(s1)
            }
        }
        (None, Some(qb)) if qb.len() < orig_len => Some(qb),
        (Some(s1), None) => Some(s1),
        (None, Some(_)) | (None, None) => None,
    };

    if let Some(candidate) = best
        && should_keep_compressed(orig_len, candidate.len())
    {
        let candidate_sha = sha256_hex(&candidate);
        let verified = tokio::task::spawn_blocking(move || {
            let check = parse_and_validate_pdf(&candidate)?;
            if check.get_pages().len() as u32 != page_count {
                return Err(AppError::file_invalid("Jumlah halaman berubah."));
            }
            assert_stampable_bytes(&candidate)?;
            Ok::<Vec<u8>, AppError>(candidate)
        })
        .await
        .map_err(|_| errors::internal())?;

        if let Ok(valid_bytes) = verified {
            return Ok(ProcessPdfResult {
                page_count,
                compressed: true,
                sha256: candidate_sha,
                page1_width_pt: p1_w,
                page1_height_pt: p1_h,
                bytes: Some(valid_bytes),
            });
        }
    }

    let orig_copy = original.to_vec();
    tokio::task::spawn_blocking(move || assert_stampable_bytes(&orig_copy))
        .await
        .map_err(|_| errors::internal())??;

    Ok(ProcessPdfResult {
        page_count,
        compressed: false,
        sha256: orig_sha256,
        page1_width_pt: p1_w,
        page1_height_pt: p1_h,
        bytes: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn minimal_pdf_with_rotation_and_crop(rotate: Option<i64>, crop: Option<[f32; 4]>) -> Vec<u8> {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let content_id = doc.add_object(Stream::new(dictionary! {}, b"q Q".to_vec()));
        let mut page_dict = dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), Object::Real(695.0), Object::Real(1002.0)],
            "Contents" => content_id,
            "Resources" => dictionary! {},
        };
        if let Some(c) = crop {
            page_dict.set(
                "CropBox",
                vec![
                    Object::Real(c[0]),
                    Object::Real(c[1]),
                    Object::Real(c[2]),
                    Object::Real(c[3]),
                ],
            );
        }
        if let Some(r) = rotate {
            page_dict.set("Rotate", r);
        }
        let page_id = doc.add_object(page_dict);
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![page_id.into()],
                "Count" => 1,
            }),
        );
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    fn pdf_with_vector_and_large_raster() -> (Vec<u8>, ObjectId, ObjectId, ObjectId) {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        // Large 400x400 uncompressed RGB image (480,000 bytes >= 32 KiB) of smooth gradients.
        let mut rgb = Vec::with_capacity(400 * 400 * 3);
        for y in 0..400_u32 {
            for x in 0..400_u32 {
                rgb.push((x / 2) as u8);
                rgb.push((y / 2) as u8);
                rgb.push(120);
            }
        }
        let raster_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 400,
                "Height" => 400,
                "ColorSpace" => "DeviceRGB",
                "BitsPerComponent" => 8,
            },
            rgb,
        ));
        let mask_data = vec![255_u8; 400 * 400];
        let smask_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 400,
                "Height" => 400,
                "ColorSpace" => "DeviceGray",
                "BitsPerComponent" => 8,
            },
            mask_data,
        ));
        let masked_img_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 400,
                "Height" => 400,
                "ColorSpace" => "DeviceRGB",
                "BitsPerComponent" => 8,
                "SMask" => smask_id,
            },
            vec![80_u8; 400 * 400 * 3],
        ));
        let content_stream = b"q 0 0 0 RG 1 w 10 10 m 500 500 l S /Im1 Do Q".to_vec();
        let content_id = doc.add_object(Stream::new(dictionary! {}, content_stream));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 842.into(), 595.into()],
            "Contents" => content_id,
            "Resources" => dictionary! {
                "XObject" => dictionary! {
                    "Im1" => raster_id,
                    "ImMasked" => masked_img_id,
                }
            },
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![page_id.into()],
                "Count" => 1,
            }),
        );
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        (out, raster_id, smask_id, content_id)
    }

    #[test]
    fn golden_rotations_and_cropbox_stamp_within_visible_page_and_emit_vector_qr() {
        let crop = Some([50.0_f32, 80.0, 645.0, 922.0]); // 595 x 842 visible box offset at (50, 80)
        for angle in [0_i64, 90, 180, 270] {
            let src = minimal_pdf_with_rotation_and_crop(Some(angle), crop);
            let meta = StampPdfMeta {
                approved_by: "Engineer Budi".to_string(),
                approved_at: "2026-12-16T00:30:00Z".to_string(),
                revision_no: "2".to_string(),
                verify_url: "https://tq-cmms.test/drawings/verify/0123456789abcdef012345"
                    .to_string(),
                placement: None,
                auto_slot: false,
                compress: false,
            };
            let res = stamp_pdf_document(&src, &meta).unwrap();
            assert_eq!(res.page_count, 1);

            let parsed = Document::load_mem(&res.bytes).unwrap();
            let (&_, &page1_id) = parsed.get_pages().iter().next().unwrap();
            let box_v = visible_page_box(&parsed, page1_id).unwrap();
            assert_eq!(box_v.x, 50.0);
            assert_eq!(box_v.y, 80.0);
            assert_eq!(box_v.width, 595.0);
            assert_eq!(box_v.height, 842.0);

            // Inspect XObject PlantQrStamp1 form stream and verify rotation CTM & WinAnsi text.
            let xobj_id = parsed
                .get_dictionary(page1_id)
                .unwrap()
                .get(b"Resources")
                .unwrap()
                .as_dict()
                .unwrap()
                .get(b"XObject")
                .unwrap()
                .as_dict()
                .unwrap()
                .get(b"PlantQrStamp1")
                .unwrap()
                .as_reference()
                .unwrap();
            let Object::Stream(form) = parsed.get_object(xobj_id).unwrap() else {
                panic!("stamp must be a Form XObject stream");
            };
            let form_text = String::from_utf8_lossy(&form.content);
            assert!(form_text.contains("(Released by) Tj"));
            assert!(form_text.contains("(Engineer Budi) Tj"));
            assert!(form_text.contains("(16/12/2026 07:30) Tj"));
            assert!(form_text.contains("Released \\267 Rev 2"));

            // Verify suffix cm matrix maps badge strictly inside visible CropBox [50..645, 80..922].
            let placed = stamp_placement_to_pdf(box_v, angle as u16, Some(res.placement));
            assert_eq!(placed.rotate as i64, angle);
            let contents = parsed
                .get_dictionary(page1_id)
                .unwrap()
                .get(b"Contents")
                .unwrap()
                .as_array()
                .unwrap();
            let suffix_id = contents.last().unwrap().as_reference().unwrap();
            let Object::Stream(suffix_stream) = parsed.get_object(suffix_id).unwrap() else {
                panic!("suffix must be stream");
            };
            let suffix_str = String::from_utf8_lossy(&suffix_stream.content);
            assert!(suffix_str.contains("/PlantQrStamp1 Do"));

            let corners = match angle {
                0 => [
                    (placed.x, placed.y),
                    (placed.x + placed.width, placed.y + placed.height),
                ],
                90 => [
                    (placed.x, placed.y),
                    (placed.x - placed.height, placed.y + placed.width),
                ],
                180 => [
                    (placed.x, placed.y),
                    (placed.x - placed.width, placed.y - placed.height),
                ],
                270 => [
                    (placed.x, placed.y),
                    (placed.x + placed.height, placed.y - placed.width),
                ],
                _ => unreachable!(),
            };
            for (cx, cy) in corners {
                assert!(
                    (49.9..=645.1).contains(&cx) && (79.9..=922.1).contains(&cy),
                    "angle={angle} corner=({cx}, {cy}) escaped CropBox"
                );
            }
        }
    }

    #[tokio::test]
    async fn stamp_preserves_inherited_images_and_indirect_content_stream_arrays() {
        let (source, image_id, _, first_stream) = pdf_with_vector_and_large_raster();
        let mut doc = Document::load_mem(&source).unwrap();
        doc.get_object_mut(first_stream)
            .unwrap()
            .as_stream_mut()
            .unwrap()
            .set_content(b"q 400 0 0 200 100 300 cm /Im1 Do Q".to_vec());
        let page_id = doc.get_pages()[&1];
        let page = doc.get_object_mut(page_id).unwrap().as_dict_mut().unwrap();
        let parent = page.get(b"Parent").unwrap().as_reference().unwrap();
        let resources = page.remove(b"Resources").unwrap();
        let resources_id = doc.add_object(resources);
        doc.get_object_mut(parent)
            .unwrap()
            .as_dict_mut()
            .unwrap()
            .set("Resources", resources_id);

        let second_stream = doc.add_object(Stream::new(
            dictionary! {},
            b"q 0 g 50 250 60 25 re f Q".to_vec(),
        ));
        let originals = [
            Object::Reference(first_stream),
            Object::Reference(second_stream),
        ];
        let contents_id = doc.add_object(Object::Array(originals.to_vec()));
        doc.get_object_mut(page_id)
            .unwrap()
            .as_dict_mut()
            .unwrap()
            .set("Contents", contents_id);
        let mut source = Vec::new();
        doc.save_to(&mut source).unwrap();

        let result = stamp_pdf_document(
            &source,
            &StampPdfMeta {
                approved_by: "Engineer Budi".into(),
                approved_at: "2026-12-16T00:30:00Z".into(),
                revision_no: "2".into(),
                verify_url: "https://example.test/drawings/verify/token".into(),
                placement: None,
                auto_slot: false,
                compress: false,
            },
        )
        .unwrap();
        let stamped = Document::load_mem(&result.bytes).unwrap();
        let page = stamped.get_dictionary(page_id).unwrap();
        let xobjects = page
            .get(b"Resources")
            .unwrap()
            .as_dict()
            .unwrap()
            .get(b"XObject")
            .unwrap()
            .as_dict()
            .unwrap();
        assert_eq!(
            xobjects.get(b"Im1").unwrap().as_reference().unwrap(),
            image_id
        );
        assert!(xobjects.has(b"ImMasked"));
        assert!(xobjects.has(b"PlantQrStamp1"));
        let contents = page.get(b"Contents").unwrap().as_array().unwrap();
        assert_eq!(contents.len(), 4);
        assert_eq!(&contents[1..3], originals.as_slice());
        for stream in contents {
            assert!(matches!(
                stamped.get_object(stream.as_reference().unwrap()),
                Ok(Object::Stream(_))
            ));
        }

        // The Docker builder sets PDFIUM_LIB_PATH. Bare cargo can run the structure checks alone.
        if let Some(library) = std::env::var_os("PDFIUM_LIB_PATH") {
            use crate::services::pdf::{PdfEngine, PdfWorker, Spec};
            use std::path::Path;

            let directory =
                std::env::temp_dir().join(format!("stamp-render-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir(&directory).unwrap();
            let before_path = directory.join("original.pdf");
            let after_path = directory.join("released.pdf");
            std::fs::write(&before_path, source).unwrap();
            std::fs::write(&after_path, result.bytes).unwrap();

            let worker = PdfWorker::start(Path::new(&library)).unwrap();
            let spec = || Spec::Preview {
                width: 842,
                height: 595,
            };
            let before = worker.render(before_path, 0, spec()).await;
            let after = worker.render(after_path, 0, spec()).await;
            worker.shutdown();
            std::fs::remove_dir_all(directory).unwrap();
            let (before, after) = (before.unwrap(), after.unwrap());
            assert_eq!((before.width, before.height), (842, 595));
            assert_eq!((after.width, after.height), (842, 595));
            let pixel = |x: usize, y: usize| (y * before.width as usize + x) * 4;
            for (x, y) in [(300, 195), (80, 330)] {
                let offset = pixel(x, y);
                assert_ne!(&before.data[offset..offset + 3], &[255, 255, 255]);
            }

            let bounds = visible_page_box(&stamped, page_id).unwrap();
            let stamp = stamp_placement_to_pdf(bounds, 0, Some(result.placement));
            let mut changed = 0;
            for (i, (before_pixel, after_pixel)) in before
                .data
                .as_chunks::<4>()
                .0
                .iter()
                .zip(after.data.as_chunks::<4>().0.iter())
                .enumerate()
            {
                if before_pixel != after_pixel {
                    let x = (i % before.width as usize) as f64;
                    let y = f64::from(before.height) - (i / before.width as usize) as f64;
                    assert!(
                        (stamp.x - 1.0..=stamp.x + stamp.width + 1.0).contains(&x)
                            && (stamp.y - 1.0..=stamp.y + stamp.height + 1.0).contains(&y),
                        "pixel changed outside stamp at ({x}, {y})",
                    );
                    changed += 1;
                }
            }
            assert!(changed > 0, "stamp is visible");
        }
    }

    #[tokio::test]
    async fn recompresses_large_raster_without_touching_vectors_or_smask_and_rejects_corrupt() {
        let (src, raster_id, smask_id, content_id) = pdf_with_vector_and_large_raster();
        let orig_stream_content = {
            let doc = Document::load_mem(&src).unwrap();
            doc.get_object(content_id)
                .unwrap()
                .as_stream()
                .unwrap()
                .content
                .clone()
        };

        let result = process_pdf(&src, true, "nonexistent-qpdf", Duration::from_secs(5))
            .await
            .unwrap();
        assert_eq!(result.page_count, 1);
        assert!(result.compressed);
        let compressed_bytes = result.bytes.unwrap();
        assert!(compressed_bytes.len() < src.len());

        let parsed = Document::load_mem(&compressed_bytes).unwrap();
        // Vector line stream and SMask object remain untouched.
        assert_eq!(
            parsed
                .get_object(content_id)
                .unwrap()
                .as_stream()
                .unwrap()
                .content,
            orig_stream_content
        );
        let raster_stream = parsed.get_object(raster_id).unwrap().as_stream().unwrap();
        assert_eq!(
            raster_stream
                .dict
                .get(b"Filter")
                .unwrap()
                .as_name()
                .unwrap(),
            b"DCTDecode"
        );
        let smask_stream = parsed.get_object(smask_id).unwrap().as_stream().unwrap();
        assert!(smask_stream.dict.get(b"Filter").is_err());

        // Corrupt bytes -> 422 FILE_INVALID.
        let err = process_pdf(b"not-a-pdf", true, "qpdf", Duration::from_secs(5))
            .await
            .unwrap_err();
        assert_eq!(err.status_and_code().1, "FILE_INVALID");

        let err2 = process_pdf(b"%PDF-1.7\nbad-xref", true, "qpdf", Duration::from_secs(5))
            .await
            .unwrap_err();
        assert_eq!(err2.status_and_code().1, "FILE_INVALID");
    }
}
