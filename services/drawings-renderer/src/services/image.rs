// Image validation, EXIF auto-orientation, SIMD Lanczos3 resize, and clean WebP encoding.
// Mirrors packages/drawings-core/src/images.ts while bounding uncompressed decode RAM.
use std::io::Cursor;

use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use bytes::Bytes;
use fast_image_resize as fr;
use image::{
    DynamicImage, GenericImageView, ImageDecoder, ImageFormat, ImageReader, Limits,
    metadata::Orientation,
};
use sha2::{Digest, Sha256};

use crate::errors::{self, AppError};
use crate::models::drawings::{ImageOptimizeResponse, OptimizedImageVariant};

pub const IMAGE_MAX_SIDE: u32 = 2560;
pub const THUMB_MAX_SIDE: u32 = 480;
pub const IMAGE_PASSTHROUGH_MAX_BYTES: usize = 1_572_864;
pub const MAIN_WEBP_QUALITY: f32 = 80.0;
pub const THUMB_WEBP_QUALITY: f32 = 70.0;

const ALLOWED_WEBP_CHUNKS: [[u8; 4]; 5] = [*b"VP8 ", *b"VP8L", *b"VP8X", *b"ALPH", *b"ICCP"];
const VP8X_METADATA_FLAGS: u8 = 0x02 | 0x04 | 0x08; // animation, XMP, EXIF

#[derive(Clone, Copy, Debug)]
pub struct ImageLimits {
    pub max_pixels: u64,
    pub max_decoded_bytes: u64,
}

fn invalid_image() -> AppError {
    AppError::file_invalid("Gambar harus JPEG, PNG atau WebP yang valid.")
}

/// Magic-byte validation: allows only JPEG, PNG, and WebP (SVG and other formats rejected).
pub fn detect_allowed_format(bytes: &[u8]) -> Option<ImageFormat> {
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some(ImageFormat::Jpeg);
    }
    if bytes.starts_with(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) {
        return Some(ImageFormat::Png);
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(ImageFormat::WebP);
    }
    None
}

/// RIFF/WebP byte inspection: exact file length, image-only chunks, no EXIF/XMP/animation flags.
pub fn is_clean_webp(bytes: &[u8]) -> bool {
    if bytes.len() < 20 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
        return false;
    }
    let riff_size = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) as usize;
    if riff_size.checked_add(8) != Some(bytes.len()) {
        return false;
    }
    let mut offset = 12_usize;
    while offset < bytes.len() {
        let Some(header_end) = offset.checked_add(8) else {
            return false;
        };
        if header_end > bytes.len() {
            return false;
        }
        let fourcc = &bytes[offset..offset + 4];
        if !ALLOWED_WEBP_CHUNKS.iter().any(|c| c == fourcc) {
            return false;
        }
        let size = u32::from_le_bytes([
            bytes[offset + 4],
            bytes[offset + 5],
            bytes[offset + 6],
            bytes[offset + 7],
        ]) as usize;
        if fourcc == b"VP8X" && (size < 1 || (bytes[header_end] & VP8X_METADATA_FLAGS) != 0) {
            return false;
        }
        let padded = size.checked_add(size % 2);
        let Some(next) = padded.and_then(|p| header_end.checked_add(p)) else {
            return false;
        };
        if next > bytes.len() {
            return false;
        }
        offset = next;
    }
    true
}

/// Proportional `fit: 'inside'` without upscaling.
pub fn fit_inside(width: u32, height: u32, max_side: u32) -> (u32, u32) {
    let longest = width.max(height);
    if longest <= max_side {
        return (width, height);
    }
    let scale = f64::from(max_side) / f64::from(longest);
    let new_w = (f64::from(width) * scale)
        .round()
        .clamp(1.0, f64::from(max_side)) as u32;
    let new_h = (f64::from(height) * scale)
        .round()
        .clamp(1.0, f64::from(max_side)) as u32;
    (new_w, new_h)
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn resize_buffer(
    buf: Vec<u8>,
    src_w: u32,
    src_h: u32,
    dst_w: u32,
    dst_h: u32,
    has_alpha: bool,
) -> Result<Vec<u8>, AppError> {
    if src_w == dst_w && src_h == dst_h {
        return Ok(buf);
    }
    let pixel_type = if has_alpha {
        fr::PixelType::U8x4
    } else {
        fr::PixelType::U8x3
    };
    let mut src = fr::images::Image::from_vec_u8(src_w, src_h, buf, pixel_type)
        .map_err(|_| errors::internal())?;
    let mut dst = fr::images::Image::new(dst_w, dst_h, pixel_type);
    let mut resizer = fr::Resizer::new();
    let options =
        fr::ResizeOptions::new().resize_alg(fr::ResizeAlg::Convolution(fr::FilterType::Lanczos3));
    if has_alpha {
        let mul_div = fr::MulDiv::default();
        mul_div
            .multiply_alpha_inplace(&mut src)
            .map_err(|_| errors::internal())?;
        resizer
            .resize(&src, &mut dst, &options)
            .map_err(|_| errors::internal())?;
        mul_div
            .divide_alpha_inplace(&mut dst)
            .map_err(|_| errors::internal())?;
    } else {
        resizer
            .resize(&src, &mut dst, &options)
            .map_err(|_| errors::internal())?;
    }
    Ok(dst.into_vec())
}

fn encode_webp(
    buf: &[u8],
    w: u32,
    h: u32,
    has_alpha: bool,
    quality: f32,
) -> Result<Vec<u8>, AppError> {
    let encoded = if has_alpha {
        webp::Encoder::from_rgba(buf, w, h).encode(quality).to_vec()
    } else {
        webp::Encoder::from_rgb(buf, w, h).encode(quality).to_vec()
    };
    if !is_clean_webp(&encoded) {
        return Err(errors::internal());
    }
    Ok(encoded)
}

pub fn optimize_image(
    input: Bytes,
    limits: &ImageLimits,
) -> Result<ImageOptimizeResponse, AppError> {
    let format = detect_allowed_format(&input).ok_or_else(invalid_image)?;
    let mut decoder = ImageReader::with_format(Cursor::new(input.as_ref()), format)
        .into_decoder()
        .map_err(|_| invalid_image())?;

    let (orig_w, orig_h) = decoder.dimensions();
    if orig_w == 0 || orig_h == 0 {
        return Err(invalid_image());
    }
    let pixels = u64::from(orig_w).saturating_mul(u64::from(orig_h));
    if pixels > limits.max_pixels {
        return Err(AppError::file_invalid("Resolusi gambar terlalu besar."));
    }
    let bpp = u64::from(decoder.color_type().bytes_per_pixel()).max(3);
    if pixels.saturating_mul(bpp) > limits.max_decoded_bytes {
        return Err(errors::image_memory_limit());
    }

    let mut decode_limits = Limits::default();
    decode_limits.max_image_width = Some(orig_w);
    decode_limits.max_image_height = Some(orig_h);
    decode_limits.max_alloc = Some(limits.max_decoded_bytes);
    decoder
        .set_limits(decode_limits)
        .map_err(|_| errors::image_memory_limit())?;

    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let passthrough = format == ImageFormat::WebP
        && input.len() <= IMAGE_PASSTHROUGH_MAX_BYTES
        && orig_w.max(orig_h) <= IMAGE_MAX_SIDE
        && orientation == Orientation::NoTransforms
        && is_clean_webp(&input);
    let input_meta = passthrough.then(|| (input.len(), sha256_hex(&input)));

    let mut img = DynamicImage::from_decoder(decoder).map_err(|_| invalid_image())?;
    // Release raw encoded request buffer before allocating oriented / resized buffers.
    drop(input);

    img.apply_orientation(orientation);
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return Err(invalid_image());
    }
    let has_alpha = img.color().has_alpha();
    let full_buf = if has_alpha {
        img.into_rgba8().into_raw()
    } else {
        img.into_rgb8().into_raw()
    };

    let (main_w, main_h) = fit_inside(w, h, IMAGE_MAX_SIDE);
    let main_buf = resize_buffer(full_buf, w, h, main_w, main_h, has_alpha)?;

    let main_variant = if let Some((size, sha256)) = input_meta {
        OptimizedImageVariant {
            width: main_w,
            height: main_h,
            size,
            sha256,
            data_base64: None,
        }
    } else {
        let webp_bytes = encode_webp(&main_buf, main_w, main_h, has_alpha, MAIN_WEBP_QUALITY)?;
        OptimizedImageVariant {
            width: main_w,
            height: main_h,
            size: webp_bytes.len(),
            sha256: sha256_hex(&webp_bytes),
            data_base64: Some(BASE64.encode(&webp_bytes)),
        }
    };

    let (thumb_w, thumb_h) = fit_inside(main_w, main_h, THUMB_MAX_SIDE);
    let thumb_buf = resize_buffer(main_buf, main_w, main_h, thumb_w, thumb_h, has_alpha)?;
    let thumb_bytes = encode_webp(&thumb_buf, thumb_w, thumb_h, has_alpha, THUMB_WEBP_QUALITY)?;
    drop(thumb_buf);

    let thumb_variant = OptimizedImageVariant {
        width: thumb_w,
        height: thumb_h,
        size: thumb_bytes.len(),
        sha256: sha256_hex(&thumb_bytes),
        data_base64: Some(BASE64.encode(&thumb_bytes)),
    };

    Ok(ImageOptimizeResponse {
        converted: !passthrough,
        mime: "image/webp".to_string(),
        main: main_variant,
        thumb: thumb_variant,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{
        ImageEncoder, RgbImage, RgbaImage, codecs::jpeg::JpegEncoder, codecs::png::PngEncoder,
    };

    fn default_limits() -> ImageLimits {
        ImageLimits {
            max_pixels: 120_000_000,
            max_decoded_bytes: 167_772_160,
        }
    }

    fn encode_png_rgb(w: u32, h: u32) -> Vec<u8> {
        let img = RgbImage::from_fn(w, h, |x, y| {
            image::Rgb([(x % 256) as u8, (y % 256) as u8, 80])
        });
        let mut out = Vec::new();
        PngEncoder::new(&mut out)
            .write_image(&img, w, h, image::ExtendedColorType::Rgb8)
            .unwrap();
        out
    }

    fn encode_png_rgba(w: u32, h: u32) -> Vec<u8> {
        let img = RgbaImage::from_fn(w, h, |x, y| {
            image::Rgba([(x % 256) as u8, (y % 256) as u8, 120, 128])
        });
        let mut out = Vec::new();
        PngEncoder::new(&mut out)
            .write_image(&img, w, h, image::ExtendedColorType::Rgba8)
            .unwrap();
        out
    }

    fn encode_jpeg_with_orientation(w: u32, h: u32, orientation: u16) -> Vec<u8> {
        let img = RgbImage::from_fn(w, h, |x, y| {
            image::Rgb([(x % 256) as u8, (y % 256) as u8, 40])
        });
        let mut raw_jpeg = Vec::new();
        JpegEncoder::new_with_quality(&mut raw_jpeg, 85)
            .encode_image(&img)
            .unwrap();
        assert_eq!(&raw_jpeg[0..2], &[0xff, 0xd8]);

        // Spec-compliant APP1 EXIF segment (big-endian TIFF, 1 IFD0 entry: Orientation tag 0x0112).
        let mut exif_payload = Vec::new();
        exif_payload.extend_from_slice(b"Exif\0\0");
        exif_payload.extend_from_slice(b"MM\x00\x2a\x00\x00\x00\x08");
        exif_payload.extend_from_slice(&1u16.to_be_bytes()); // 1 IFD entry
        exif_payload.extend_from_slice(&0x0112u16.to_be_bytes()); // Tag: Orientation
        exif_payload.extend_from_slice(&3u16.to_be_bytes()); // Type: SHORT
        exif_payload.extend_from_slice(&1u32.to_be_bytes()); // Count: 1
        exif_payload.extend_from_slice(&orientation.to_be_bytes());
        exif_payload.extend_from_slice(&[0u8, 0u8]); // Value padding
        exif_payload.extend_from_slice(&0u32.to_be_bytes()); // Next IFD offset = 0

        let seg_len = (exif_payload.len() + 2) as u16;
        let mut out = Vec::with_capacity(raw_jpeg.len() + exif_payload.len() + 4);
        out.extend_from_slice(&raw_jpeg[0..2]);
        out.extend_from_slice(&[0xff, 0xe1]);
        out.extend_from_slice(&seg_len.to_be_bytes());
        out.extend_from_slice(&exif_payload);
        out.extend_from_slice(&raw_jpeg[2..]);
        out
    }

    fn riff_webp(chunks: &[(&[u8; 4], &[u8])], trailing: &[u8]) -> Vec<u8> {
        let mut body = Vec::new();
        for (fourcc, data) in chunks {
            body.extend_from_slice(*fourcc);
            body.extend_from_slice(&(data.len() as u32).to_le_bytes());
            body.extend_from_slice(data);
            if data.len() % 2 == 1 {
                body.push(0);
            }
        }
        let mut out = Vec::with_capacity(12 + body.len() + trailing.len());
        out.extend_from_slice(b"RIFF");
        out.extend_from_slice(&((4 + body.len()) as u32).to_le_bytes());
        out.extend_from_slice(b"WEBP");
        out.extend_from_slice(&body);
        out.extend_from_slice(trailing);
        out
    }

    fn crc32_ieee(data: &[u8]) -> u32 {
        let mut crc = 0xffff_ffff_u32;
        for &byte in data {
            crc ^= u32::from(byte);
            for _ in 0..8 {
                let mask = (crc & 1).wrapping_neg();
                crc = (crc >> 1) ^ (0xedb8_8320 & mask);
            }
        }
        !crc
    }

    fn minimal_png_header(w: u32, h: u32, color_type: u8) -> Vec<u8> {
        let mut out = Vec::from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        let mut ihdr = Vec::new();
        ihdr.extend_from_slice(b"IHDR");
        ihdr.extend_from_slice(&w.to_be_bytes());
        ihdr.extend_from_slice(&h.to_be_bytes());
        ihdr.push(8); // bit depth
        ihdr.push(color_type);
        ihdr.extend_from_slice(&[0, 0, 0]);
        let ihdr_crc = crc32_ieee(&ihdr);
        out.extend_from_slice(&13u32.to_be_bytes());
        out.extend_from_slice(&ihdr);
        out.extend_from_slice(&ihdr_crc.to_be_bytes());

        // Empty IDAT marker so png::Decoder finishes header scanning without decoding pixels.
        let idat_crc = crc32_ieee(b"IDAT");
        out.extend_from_slice(&0u32.to_be_bytes());
        out.extend_from_slice(b"IDAT");
        out.extend_from_slice(&idat_crc.to_be_bytes());
        out
    }

    #[test]
    fn jpeg_exif_orientation_rotates_and_strips_exif() {
        for orientation in [6_u16, 8_u16] {
            let jpeg = encode_jpeg_with_orientation(600, 300, orientation);
            let res = optimize_image(Bytes::from(jpeg), &default_limits()).unwrap();
            assert!(res.converted);
            assert_eq!(res.mime, "image/webp");
            assert_eq!((res.main.width, res.main.height), (300, 600));
            assert_eq!((res.thumb.width, res.thumb.height), (240, 480));
            let main_bytes = BASE64.decode(res.main.data_base64.unwrap()).unwrap();
            let thumb_bytes = BASE64.decode(res.thumb.data_base64.unwrap()).unwrap();
            assert!(is_clean_webp(&main_bytes));
            assert!(is_clean_webp(&thumb_bytes));
            assert_eq!(sha256_hex(&main_bytes), res.main.sha256);
            assert_eq!(sha256_hex(&thumb_bytes), res.thumb.sha256);
        }
    }

    #[test]
    fn png_alpha_and_small_image_no_upscaling() {
        let png_alpha = encode_png_rgba(600, 400);
        let res = optimize_image(Bytes::from(png_alpha), &default_limits()).unwrap();
        assert!(res.converted);
        assert_eq!((res.main.width, res.main.height), (600, 400));
        assert_eq!((res.thumb.width, res.thumb.height), (480, 320));
        let main_bytes = BASE64.decode(res.main.data_base64.unwrap()).unwrap();
        assert!(is_clean_webp(&main_bytes));
        let decoded = image::load_from_memory_with_format(&main_bytes, ImageFormat::WebP).unwrap();
        assert!(decoded.color().has_alpha());

        let small_png = encode_png_rgb(120, 80);
        let small = optimize_image(Bytes::from(small_png), &default_limits()).unwrap();
        assert!(small.converted);
        assert_eq!((small.main.width, small.main.height), (120, 80));
        assert_eq!((small.thumb.width, small.thumb.height), (120, 80));
    }

    #[test]
    fn webp_passthrough_oversized_and_hidden_metadata_handling() {
        // Clean small WebP -> passthrough (data_base64 omitted).
        let clean_rgba = vec![100_u8; 1200 * 800 * 4];
        let clean_webp = webp::Encoder::from_rgba(&clean_rgba, 1200, 800)
            .encode(80.0)
            .to_vec();
        let pass = optimize_image(Bytes::from(clean_webp.clone()), &default_limits()).unwrap();
        assert!(!pass.converted);
        assert!(pass.main.data_base64.is_none());
        assert_eq!(pass.main.size, clean_webp.len());
        assert_eq!(pass.main.sha256, sha256_hex(&clean_webp));
        assert_eq!((pass.main.width, pass.main.height), (1200, 800));
        assert_eq!((pass.thumb.width, pass.thumb.height), (480, 320));

        // Oversized WebP -> converted & downscaled to 2560px max side.
        let wide_rgb = vec![180_u8; 3000 * 1000 * 3];
        let wide_webp = webp::Encoder::from_rgb(&wide_rgb, 3000, 1000)
            .encode(80.0)
            .to_vec();
        let wide = optimize_image(Bytes::from(wide_webp), &default_limits()).unwrap();
        assert!(wide.converted);
        assert!(wide.main.data_base64.is_some());
        assert_eq!((wide.main.width, wide.main.height), (2560, 853));
        assert_eq!((wide.thumb.width, wide.thumb.height), (480, 160));

        // WebP with hidden EXIF chunk must NOT pass through (use RGB VP8 single-chunk payload).
        let clean_rgb = vec![100_u8; 800 * 600 * 3];
        let clean_rgb_webp = webp::Encoder::from_rgb(&clean_rgb, 800, 600)
            .encode(80.0)
            .to_vec();
        let vp8_len = u32::from_le_bytes(clean_rgb_webp[16..20].try_into().unwrap()) as usize;
        let vp8_fourcc: [u8; 4] = clean_rgb_webp[12..16].try_into().unwrap();
        let vp8_payload = &clean_rgb_webp[20..20 + vp8_len];
        let dirty = riff_webp(&[(&vp8_fourcc, vp8_payload), (b"EXIF", b"GPS 1,2")], b"");
        assert!(!is_clean_webp(&dirty));
        let cleaned = optimize_image(Bytes::from(dirty), &default_limits()).unwrap();
        assert!(cleaned.converted);
        let cleaned_bytes = BASE64.decode(cleaned.main.data_base64.unwrap()).unwrap();
        assert!(is_clean_webp(&cleaned_bytes));
    }

    #[test]
    fn rejects_corrupt_svg_decompression_bomb_and_memory_limit() {
        let mut corrupt = vec![0xff, 0xd8, 0xff, 0xe0];
        corrupt.extend_from_slice(&[0x42; 512]);
        let err = optimize_image(Bytes::from(corrupt), &default_limits()).unwrap_err();
        assert_eq!(err.status_and_code().1, "FILE_INVALID");

        let svg = Bytes::from_static(b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>");
        let err = optimize_image(svg, &default_limits()).unwrap_err();
        assert_eq!(err.status_and_code().1, "FILE_INVALID");

        // 11000x11000 = 121 MP > 120 MP limit -> FILE_INVALID before decoding pixels.
        let bomb = minimal_png_header(11_000, 11_000, 2);
        let err = optimize_image(Bytes::from(bomb), &default_limits()).unwrap_err();
        assert_eq!(err.status_and_code().1, "FILE_INVALID");
        assert!(err.to_string().contains("Resolusi gambar terlalu besar"));

        // 8000x6000 RGBA = 48 MP * 4 bytes = 192 MiB > 160 MiB decoded cap -> IMAGE_MEMORY_LIMIT.
        let huge_rgba = minimal_png_header(8_000, 6_000, 6);
        let err = optimize_image(Bytes::from(huge_rgba), &default_limits()).unwrap_err();
        assert_eq!(err.status_and_code().1, "IMAGE_MEMORY_LIMIT");
    }
}
