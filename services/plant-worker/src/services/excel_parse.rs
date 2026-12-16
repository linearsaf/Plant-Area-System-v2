use std::io::Cursor;

use calamine::{Data, Range, Reader, Xls, Xlsx};
use chrono::{NaiveDate, NaiveDateTime, Timelike};

use plant_common::errors::AppError;

use crate::models::excel::ParseExcelResponse;

const XLSX_MAGIC: [u8; 4] = *b"PK\x03\x04";
const XLS_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const EOCD_SIG: [u8; 4] = *b"PK\x05\x06";
const CD_HEADER_SIG: [u8; 4] = *b"PK\x01\x02";

#[derive(Clone, Copy, Debug)]
pub struct ParseLimits {
    pub max_rows: usize,
    pub max_cols: usize,
    pub max_uncompressed_bytes: u64,
}

fn invalid_file(msg: &str) -> AppError {
    AppError::file_invalid(msg)
}

fn u16_le(slice: &[u8]) -> u16 {
    u16::from_le_bytes([slice[0], slice[1]])
}

fn u32_le(slice: &[u8]) -> u32 {
    u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]])
}

/// Scans the ZIP End of Central Directory and Central Directory headers to reject zip bombs before
/// `calamine` inflates XML entries into memory.
fn verify_zip_uncompressed_limit(bytes: &[u8], max_uncompressed: u64) -> Result<(), AppError> {
    if bytes.len() < 22 {
        return Err(invalid_file("File XLSX rusak atau terpotong."));
    }
    let search_start = bytes.len().saturating_sub(22 + 65_535);
    let eocd_pos = (search_start..=bytes.len() - 22)
        .rev()
        .find(|&pos| bytes[pos..pos + 4] == EOCD_SIG)
        .ok_or_else(|| invalid_file("Struktur ZIP pada file XLSX tidak valid."))?;

    let entries = u16_le(&bytes[eocd_pos + 10..eocd_pos + 12]) as usize;
    let cd_size = u32_le(&bytes[eocd_pos + 12..eocd_pos + 16]) as usize;
    let cd_offset = u32_le(&bytes[eocd_pos + 16..eocd_pos + 20]) as usize;
    let cd_end = cd_offset
        .checked_add(cd_size)
        .ok_or_else(|| invalid_file("Header ZIP XLSX tidak valid."))?;
    if cd_end > bytes.len() {
        return Err(invalid_file("Header ZIP XLSX melebihi ukuran file."));
    }

    let mut pos = cd_offset;
    let mut total_uncompressed: u64 = 0;
    for _ in 0..entries {
        if pos.saturating_add(46) > cd_end || bytes[pos..pos + 4] != CD_HEADER_SIG {
            return Err(invalid_file("Direktori internal file XLSX rusak."));
        }
        let compressed = u32_le(&bytes[pos + 20..pos + 24]);
        let uncompressed = u32_le(&bytes[pos + 24..pos + 28]);
        if compressed == u32::MAX || uncompressed == u32::MAX {
            return Err(AppError::payload_too_large(
                "Ukuran isi file XLSX melebihi batas.",
            ));
        }
        total_uncompressed = total_uncompressed.saturating_add(u64::from(uncompressed));
        if total_uncompressed > max_uncompressed {
            return Err(AppError::payload_too_large(
                "Ukuran isi file XLSX setelah ekstraksi melebihi batas.",
            ));
        }
        let name_len = u16_le(&bytes[pos + 28..pos + 30]) as usize;
        let extra_len = u16_le(&bytes[pos + 30..pos + 32]) as usize;
        let comment_len = u16_le(&bytes[pos + 32..pos + 34]) as usize;
        let next = pos
            .checked_add(46)
            .and_then(|v| v.checked_add(name_len))
            .and_then(|v| v.checked_add(extra_len))
            .and_then(|v| v.checked_add(comment_len))
            .ok_or_else(|| invalid_file("Entri direktori file XLSX rusak."))?;
        if next > cd_end {
            return Err(invalid_file("Entri direktori file XLSX terpotong."));
        }
        pos = next;
    }

    Ok(())
}

fn format_naive_datetime(dt: NaiveDateTime) -> String {
    if dt.hour() == 0 && dt.minute() == 0 && dt.second() == 0 && dt.nanosecond() == 0 {
        dt.format("%d/%m/%Y").to_string()
    } else {
        dt.format("%d/%m/%Y %H:%M:%S").to_string()
    }
}

fn format_iso_datetime(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if let Ok(date) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
        return Some(date.format("%d/%m/%Y").to_string());
    }
    for fmt in [
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%dT%H:%M",
        "%Y-%m-%d %H:%M",
    ] {
        if let Ok(dt) = NaiveDateTime::parse_from_str(trimmed, fmt) {
            return Some(format_naive_datetime(dt));
        }
    }
    None
}

pub fn cell_to_string(cell: &Data) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::String(s) => s.clone(),
        Data::Int(i) => i.to_string(),
        Data::Float(f) => {
            if f.is_finite() && f.fract() == 0.0 && f.abs() < 1e15 {
                format!("{}", *f as i64)
            } else {
                format!("{f}")
            }
        }
        Data::Bool(b) => {
            if *b {
                "TRUE".to_string()
            } else {
                "FALSE".to_string()
            }
        }
        Data::DateTime(dt) => dt
            .as_datetime()
            .map(format_naive_datetime)
            .unwrap_or_else(|| dt.to_string()),
        Data::DateTimeIso(s) => format_iso_datetime(s).unwrap_or_else(|| s.clone()),
        Data::DurationIso(s) => s.clone(),
        Data::Error(e) => format!("#{e:?}"),
    }
}

fn normalize_range(
    sheet_name: String,
    range: &Range<Data>,
    limits: &ParseLimits,
) -> Result<ParseExcelResponse, AppError> {
    if range.is_empty() {
        return Err(invalid_file("Sheet spreadsheet tidak berisi data."));
    }
    if range.height() > limits.max_rows.saturating_add(1) {
        return Err(AppError::payload_too_large(
            "Jumlah baris melebihi batas impor.",
        ));
    }
    if range.width() > limits.max_cols {
        return Err(AppError::payload_too_large(
            "Jumlah kolom melebihi batas impor.",
        ));
    }

    let mut non_blank_rows: Vec<Vec<String>> = Vec::new();
    let mut active_cols: usize = 0;

    for row in range.rows() {
        let converted: Vec<String> = row.iter().map(cell_to_string).collect();
        if let Some(last_non_empty) = converted.iter().rposition(|c| !c.trim().is_empty()) {
            active_cols = active_cols.max(last_non_empty + 1);
            non_blank_rows.push(converted);
            if non_blank_rows.len() > limits.max_rows.saturating_add(1) {
                return Err(AppError::payload_too_large(
                    "Jumlah baris melebihi batas impor.",
                ));
            }
        }
    }

    if non_blank_rows.is_empty() || active_cols == 0 {
        return Err(invalid_file("Sheet spreadsheet kosong."));
    }
    if active_cols > limits.max_cols {
        return Err(AppError::payload_too_large(
            "Jumlah kolom melebihi batas impor.",
        ));
    }

    let mut iter = non_blank_rows.into_iter();
    let raw_headers = iter.next().unwrap_or_default();
    let headers: Vec<String> = (0..active_cols)
        .map(|i| {
            raw_headers
                .get(i)
                .map(|s| s.trim().to_string())
                .unwrap_or_default()
        })
        .collect();
    if headers.iter().all(|h| h.is_empty()) {
        return Err(invalid_file("Baris header spreadsheet kosong."));
    }

    let rows: Vec<Vec<String>> = iter
        .map(|row| {
            (0..active_cols)
                .map(|i| row.get(i).cloned().unwrap_or_default())
                .collect()
        })
        .collect();
    if rows.is_empty() {
        return Err(invalid_file("File tidak berisi baris data."));
    }
    if rows.len() > limits.max_rows {
        return Err(AppError::payload_too_large(
            "Jumlah baris melebihi batas impor.",
        ));
    }

    let row_count = rows.len();
    Ok(ParseExcelResponse {
        sheet_name,
        headers,
        rows,
        row_count,
    })
}

fn read_workbook<R: Reader<Cursor<Vec<u8>>>>(
    mut workbook: R,
    requested_sheet: Option<&str>,
    limits: &ParseLimits,
) -> Result<ParseExcelResponse, AppError> {
    let names = workbook.sheet_names();
    let (first, rest) = names
        .split_first()
        .ok_or_else(|| invalid_file("Workbook tidak memiliki worksheet."))?;

    if let Some(target) = requested_sheet.map(str::trim).filter(|s| !s.is_empty()) {
        if !names.iter().any(|name| name == target) {
            return Err(invalid_file(
                "Nama worksheet tidak ditemukan di file Excel.",
            ));
        }
        let range = workbook
            .worksheet_range(target)
            .map_err(|_| invalid_file("Worksheet Excel tidak dapat dibaca."))?;
        return normalize_range(target.to_owned(), &range, limits);
    }

    let first_range = workbook.worksheet_range(first);
    if let Ok(range) = &first_range
        && !range.is_empty()
    {
        return normalize_range(first.clone(), range, limits);
    }
    for name in rest {
        if let Ok(range) = workbook.worksheet_range(name)
            && !range.is_empty()
        {
            return normalize_range(name.clone(), &range, limits);
        }
    }
    let range = first_range.map_err(|_| invalid_file("Worksheet Excel tidak dapat dibaca."))?;
    normalize_range(first.clone(), &range, limits)
}

pub fn parse_spreadsheet(
    bytes: Vec<u8>,
    requested_sheet: Option<&str>,
    limits: &ParseLimits,
) -> Result<ParseExcelResponse, AppError> {
    if bytes.is_empty() {
        return Err(invalid_file("File spreadsheet kosong."));
    }

    if bytes.starts_with(&XLSX_MAGIC) {
        verify_zip_uncompressed_limit(&bytes, limits.max_uncompressed_bytes)?;
        let workbook = Xlsx::new(Cursor::new(bytes))
            .map_err(|_| invalid_file("File XLSX tidak dapat dibuka atau rusak."))?;
        return read_workbook(workbook, requested_sheet, limits);
    }

    if bytes.starts_with(&XLS_MAGIC) {
        let workbook = Xls::new(Cursor::new(bytes))
            .map_err(|_| invalid_file("File XLS tidak dapat dibuka atau rusak."))?;
        return read_workbook(workbook, requested_sheet, limits);
    }

    Err(invalid_file(
        "File harus berformat Excel (.xlsx atau .xls).",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::excel::{ExportCell, ExportSheet, ExportWorkbookRequest};
    use crate::services::excel_export::build_workbook;

    fn default_limits() -> ParseLimits {
        ParseLimits {
            max_rows: 50_000,
            max_cols: 100,
            max_uncompressed_bytes: 64 * 1024 * 1024,
        }
    }

    #[test]
    fn parses_mixed_cell_types_and_excel_serial_dates_to_dmy() {
        let mut req = ExportWorkbookRequest {
            sheets: vec![ExportSheet {
                name: "Form Responses".to_string(),
                headers: vec![
                    "Timestamp".to_string(),
                    "Date".to_string(),
                    "Kompresor".to_string(),
                    "Output CX".to_string(),
                    "Running hour".to_string(),
                    "Catatan".to_string(),
                ],
                widths: vec![],
                sticky_rows: 1,
                rows: vec![
                    vec![
                        ExportCell::DateTimeWib("2026-11-03 08:15:30".to_string()),
                        ExportCell::Date("2026-11-03".to_string()),
                        ExportCell::String("D31-CX1".to_string()),
                        ExportCell::Number(36.5),
                        ExportCell::Number(1200.0),
                        ExportCell::Empty,
                    ],
                    vec![
                        ExportCell::Empty,
                        ExportCell::Date("2026-11-04".to_string()),
                        ExportCell::String("D31-CX2".to_string()),
                        ExportCell::Empty,
                        ExportCell::Number(1250.25),
                        ExportCell::String("Aman, normal".to_string()),
                    ],
                ],
            }],
        };

        req.sheets.insert(
            0,
            ExportSheet {
                name: "Blank".into(),
                headers: Vec::new(),
                widths: Vec::new(),
                sticky_rows: 0,
                rows: Vec::new(),
            },
        );
        let xlsx = build_workbook(&req, 50_000).unwrap();
        let parsed = parse_spreadsheet(xlsx, None, &default_limits()).unwrap();
        assert_eq!(parsed.sheet_name, "Form Responses");
        assert_eq!(parsed.row_count, 2);
        assert_eq!(
            parsed.headers,
            vec![
                "Timestamp",
                "Date",
                "Kompresor",
                "Output CX",
                "Running hour",
                "Catatan"
            ]
        );
        assert_eq!(
            parsed.rows[0],
            vec![
                "03/11/2026 08:15:30",
                "03/11/2026",
                "D31-CX1",
                "36.5",
                "1200",
                ""
            ]
        );
        assert_eq!(
            parsed.rows[1],
            vec!["", "04/11/2026", "D31-CX2", "", "1250.25", "Aman, normal"]
        );
    }

    #[test]
    fn rejects_corrupt_files_and_excessive_rows() {
        let err =
            parse_spreadsheet(b"not an excel file".to_vec(), None, &default_limits()).unwrap_err();
        assert_eq!(
            err.status_and_code(),
            (axum::http::StatusCode::UNPROCESSABLE_ENTITY, "FILE_INVALID")
        );

        let err =
            parse_spreadsheet(b"PK\x03\x04corrupt".to_vec(), None, &default_limits()).unwrap_err();
        assert_eq!(
            err.status_and_code(),
            (axum::http::StatusCode::UNPROCESSABLE_ENTITY, "FILE_INVALID")
        );

        let req = ExportWorkbookRequest {
            sheets: vec![ExportSheet {
                name: "Data".to_string(),
                headers: vec!["Date".to_string()],
                widths: vec![],
                sticky_rows: 0,
                rows: vec![vec![ExportCell::String("03/11/2026".to_string())]; 4],
            }],
        };
        let xlsx = build_workbook(&req, 50_000).unwrap();
        let err = parse_spreadsheet(
            xlsx,
            None,
            &ParseLimits {
                max_rows: 2,
                max_cols: 100,
                max_uncompressed_bytes: 64 * 1024 * 1024,
            },
        )
        .unwrap_err();
        assert_eq!(
            err.status_and_code(),
            (
                axum::http::StatusCode::PAYLOAD_TOO_LARGE,
                "PAYLOAD_TOO_LARGE"
            )
        );
    }
}
