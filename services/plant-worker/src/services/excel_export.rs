use chrono::{DateTime, FixedOffset, NaiveDate, NaiveDateTime};
use rust_xlsxwriter::{ExcelDateTime, Format, Workbook};

use plant_common::errors::AppError;

use crate::models::excel::{ExportCell, ExportSheet, ExportWorkbookRequest};

const WIB_OFFSET_SECS: i32 = 7 * 3600;
const EXCEL_MAX_COLS: usize = 16_384;
const INVALID_SHEET_CHARS: [char; 7] = ['[', ']', ':', '*', '?', '/', '\\'];

fn validate_sheet_name(name: &str) -> Result<&str, AppError> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > 31
        || trimmed.chars().any(|c| INVALID_SHEET_CHARS.contains(&c))
    {
        return Err(AppError::bad_request("Nama sheet tidak valid."));
    }
    Ok(trimmed)
}

fn parse_naive_date(value: &str) -> Result<NaiveDate, AppError> {
    NaiveDate::parse_from_str(value.trim(), "%Y-%m-%d")
        .map_err(|_| AppError::bad_request("Format tanggal export tidak valid."))
}

fn parse_wib_datetime(value: &str) -> Result<NaiveDateTime, AppError> {
    let trimmed = value.trim();
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        let wib = FixedOffset::east_opt(WIB_OFFSET_SECS).expect("valid WIB offset");
        return Ok(dt.with_timezone(&wib).naive_local());
    }
    for fmt in ["%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%dT%H:%M:%S"] {
        if let Ok(ndt) = NaiveDateTime::parse_from_str(trimmed, fmt) {
            return Ok(ndt);
        }
    }
    Err(AppError::bad_request("Format waktu export tidak valid."))
}

fn excel_date(date: NaiveDate) -> Result<ExcelDateTime, AppError> {
    use chrono::Datelike;
    let year = u16::try_from(date.year())
        .map_err(|_| AppError::bad_request("Tahun tanggal di luar jangkauan Excel."))?;
    ExcelDateTime::from_ymd(year, date.month() as u8, date.day() as u8)
        .map_err(|_| AppError::bad_request("Tanggal tidak dapat ditulis ke Excel."))
}

fn excel_datetime(dt: NaiveDateTime) -> Result<ExcelDateTime, AppError> {
    use chrono::Timelike;
    let base = excel_date(dt.date())?;
    base.and_hms(dt.hour() as u16, dt.minute() as u8, dt.second() as u8)
        .map_err(|_| AppError::bad_request("Waktu tidak dapat ditulis ke Excel."))
}

fn write_sheet(
    workbook: &mut Workbook,
    sheet: &ExportSheet,
    bold_format: &Format,
    date_format: &Format,
    datetime_format: &Format,
) -> Result<(), AppError> {
    let name = validate_sheet_name(&sheet.name)?;
    if sheet.headers.len() > EXCEL_MAX_COLS {
        return Err(AppError::bad_request("Jumlah kolom melebihi batas Excel."));
    }

    let worksheet = workbook
        .add_worksheet()
        .set_name(name)
        .map_err(|_| AppError::bad_request("Gagal membuat sheet Excel."))?;

    for (col_idx, width) in sheet.widths.iter().enumerate() {
        if col_idx >= EXCEL_MAX_COLS {
            break;
        }
        if width.is_finite() && *width > 0.0 {
            worksheet
                .set_column_width(col_idx as u16, *width)
                .map_err(|_| AppError::internal("Gagal mengatur lebar kolom Excel."))?;
        }
    }

    if sheet.sticky_rows > 0 {
        worksheet
            .set_freeze_panes(sheet.sticky_rows, 0)
            .map_err(|_| AppError::internal("Gagal mengatur freeze panes Excel."))?;
    }

    let mut row_offset: u32 = 0;
    if !sheet.headers.is_empty() {
        for (col_idx, header_text) in sheet.headers.iter().enumerate() {
            worksheet
                .write_string_with_format(0, col_idx as u16, header_text, bold_format)
                .map_err(|_| AppError::internal("Gagal menulis header Excel."))?;
        }
        row_offset = 1;
    }

    for (idx, row) in sheet.rows.iter().enumerate() {
        if row.len() > EXCEL_MAX_COLS {
            return Err(AppError::bad_request("Jumlah kolom melebihi batas Excel."));
        }
        let excel_row = row_offset
            .checked_add(
                u32::try_from(idx).map_err(|_| AppError::bad_request("Baris terlalu banyak."))?,
            )
            .ok_or_else(|| AppError::bad_request("Baris terlalu banyak."))?;

        for (col_idx, cell) in row.iter().enumerate() {
            let col = col_idx as u16;
            match cell {
                ExportCell::Empty => {}
                ExportCell::String(value) => {
                    // Explicit string cell so values like `=CMD(...)` or `@SUM` never evaluate as formulas (UAT-44).
                    worksheet
                        .write_string(excel_row, col, value)
                        .map_err(|_| AppError::internal("Gagal menulis sel teks Excel."))?;
                }
                ExportCell::BoldString(value) => {
                    worksheet
                        .write_string_with_format(excel_row, col, value, bold_format)
                        .map_err(|_| AppError::internal("Gagal menulis sel teks tebal Excel."))?;
                }
                ExportCell::Number(value) => {
                    if !value.is_finite() {
                        return Err(AppError::bad_request("Nilai numerik export tidak valid."));
                    }
                    worksheet
                        .write_number(excel_row, col, *value)
                        .map_err(|_| AppError::internal("Gagal menulis sel angka Excel."))?;
                }
                ExportCell::Date(value) => {
                    let parsed = excel_date(parse_naive_date(value)?)?;
                    worksheet
                        .write_datetime_with_format(excel_row, col, &parsed, date_format)
                        .map_err(|_| AppError::internal("Gagal menulis sel tanggal Excel."))?;
                }
                ExportCell::DateTimeWib(value) => {
                    let parsed = excel_datetime(parse_wib_datetime(value)?)?;
                    worksheet
                        .write_datetime_with_format(excel_row, col, &parsed, datetime_format)
                        .map_err(|_| AppError::internal("Gagal menulis sel waktu Excel."))?;
                }
            }
        }
    }

    Ok(())
}

pub fn build_workbook(req: &ExportWorkbookRequest, max_rows: usize) -> Result<Vec<u8>, AppError> {
    if req.sheets.is_empty() || req.sheets.len() > 10 {
        return Err(AppError::bad_request(
            "Workbook wajib berisi 1 hingga 10 sheet.",
        ));
    }
    let total_rows: usize = req
        .sheets
        .iter()
        .map(|s| s.rows.len())
        .fold(0_usize, usize::saturating_add);
    if total_rows > max_rows {
        return Err(AppError::payload_too_large(
            "Jumlah baris melebihi batas maksimum export.",
        ));
    }

    let bold_format = Format::new().set_bold();
    let date_format = Format::new().set_num_format("yyyy-mm-dd");
    let datetime_format = Format::new().set_num_format("yyyy-mm-dd hh:mm");

    let mut workbook = Workbook::new();
    for sheet in &req.sheets {
        write_sheet(
            &mut workbook,
            sheet,
            &bold_format,
            &date_format,
            &datetime_format,
        )?;
    }

    workbook
        .save_to_buffer()
        .map_err(|_| AppError::internal("Gagal menyusun file XLSX."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use calamine::{Data, DataType, Reader, Xlsx};
    use std::io::Cursor;

    #[test]
    fn builds_workbook_with_typed_cells_dates_and_uat44_literal_strings() {
        let req = ExportWorkbookRequest {
            sheets: vec![
                ExportSheet {
                    name: "Data".to_string(),
                    headers: vec![
                        "Tanggal".to_string(),
                        "Waktu ukur".to_string(),
                        "Aset".to_string(),
                        "PV (bar)".to_string(),
                        "Catatan".to_string(),
                    ],
                    widths: vec![11.0, 16.0, 12.0, 9.0, 30.0],
                    sticky_rows: 1,
                    rows: vec![
                        vec![
                            ExportCell::Date("2026-11-03".to_string()),
                            ExportCell::DateTimeWib("2026-11-03T01:30:00.000Z".to_string()),
                            ExportCell::String("D31-CX1".to_string()),
                            ExportCell::Number(7.25),
                            ExportCell::String("=CMD('calc')".to_string()),
                        ],
                        vec![
                            ExportCell::Empty,
                            ExportCell::DateTimeWib("2026-11-03 14:45".to_string()),
                            ExportCell::String("+1".to_string()),
                            ExportCell::Number(6.5),
                            ExportCell::String("-1".to_string()),
                        ],
                        vec![
                            ExportCell::Empty,
                            ExportCell::Empty,
                            ExportCell::String("@SUM(A1:A2)".to_string()),
                            ExportCell::Empty,
                            ExportCell::String("=HYPERLINK(\"http://evil\",\"click\")".to_string()),
                        ],
                    ],
                },
                ExportSheet {
                    name: "Info".to_string(),
                    headers: vec![],
                    widths: vec![18.0, 100.0],
                    sticky_rows: 0,
                    rows: vec![vec![
                        ExportCell::BoldString("Jenis export".to_string()),
                        ExportCell::String("Bacaan inspeksi".to_string()),
                    ]],
                },
            ],
        };

        let bytes = build_workbook(&req, 50_000).unwrap();
        assert!(bytes.starts_with(b"PK\x03\x04"));

        let mut book = Xlsx::new(Cursor::new(bytes)).unwrap();
        assert_eq!(book.sheet_names(), vec!["Data", "Info"]);

        let data_range = book.worksheet_range("Data").unwrap();
        assert_eq!(data_range.height(), 4);
        assert_eq!(data_range.width(), 5);
        assert_eq!(
            data_range.get((0, 0)),
            Some(&Data::String("Tanggal".to_string()))
        );
        // UTC 01:30Z -> WIB 08:30 (shifted UTC+7 wall clock)
        let dt_cell = data_range
            .get((1, 1))
            .and_then(|c| c.as_datetime())
            .unwrap();
        assert_eq!(
            dt_cell.format("%Y-%m-%d %H:%M").to_string(),
            "2026-11-03 08:30"
        );
        assert_eq!(data_range.get((1, 3)), Some(&Data::Float(7.25)));

        // UAT-44: dangerous prefixes stay literal string values and produce zero formulas.
        assert_eq!(
            data_range.get((1, 4)),
            Some(&Data::String("=CMD('calc')".to_string()))
        );
        assert_eq!(
            data_range.get((2, 2)),
            Some(&Data::String("+1".to_string()))
        );
        assert_eq!(
            data_range.get((2, 4)),
            Some(&Data::String("-1".to_string()))
        );
        assert_eq!(
            data_range.get((3, 2)),
            Some(&Data::String("@SUM(A1:A2)".to_string()))
        );
        assert_eq!(
            data_range.get((3, 4)),
            Some(&Data::String(
                "=HYPERLINK(\"http://evil\",\"click\")".to_string()
            ))
        );
        let formulas = book.worksheet_formula("Data").unwrap();
        assert_eq!(formulas.used_cells().count(), 0);
    }

    #[test]
    fn rejects_excess_rows_with_payload_too_large() {
        let req = ExportWorkbookRequest {
            sheets: vec![ExportSheet {
                name: "Data".to_string(),
                headers: vec!["A".to_string()],
                widths: vec![],
                sticky_rows: 1,
                rows: vec![vec![ExportCell::String("x".to_string())]; 5],
            }],
        };
        let err = build_workbook(&req, 3).unwrap_err();
        assert_eq!(
            err.status_and_code().0,
            axum::http::StatusCode::PAYLOAD_TOO_LARGE
        );
    }
}
