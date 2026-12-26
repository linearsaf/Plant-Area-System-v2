use std::io::{self, Cursor, Read, Write};
use std::process::{Command, Stdio};

use calamine::{Cell, Data, DataRef, Range, Reader, Xls, Xlsx, XlsxError};
use chrono::{NaiveDate, NaiveDateTime, Timelike};

use plant_common::errors::AppError;
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;

use crate::models::excel::ParseExcelResponse;

const XLSX_MAGIC: [u8; 4] = *b"PK\x03\x04";
const XLS_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const EOCD_SIG: [u8; 4] = *b"PK\x05\x06";
const CD_HEADER_SIG: [u8; 4] = *b"PK\x01\x02";
const MAX_XLSX_CELLS: usize = 1_000_000;
const MAX_XLSX_CELL_TEXT_BYTES: usize = 16 * 1024 * 1024;
const MAX_SPREADSHEET_INPUT_BYTES: usize = 25 * 1024 * 1024;
const MAX_SPREADSHEET_OUTPUT_BYTES: usize = 16 * 1024 * 1024;
const SPREADSHEET_MEMORY_BYTES: usize = 128 * 1024 * 1024;
const SPREADSHEET_CPU_SECS: u64 = 10;
static SPREADSHEET_PARSE_SLOT: Semaphore = Semaphore::const_new(1);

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
        .map(|mut row| {
            row.resize_with(active_cols, String::new);
            row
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

enum SheetReadError {
    Unreadable,
    Limit(AppError),
}

fn read_xlsx_sheet(
    workbook: &mut Xlsx<Cursor<Vec<u8>>>,
    name: &str,
    limits: &ParseLimits,
) -> Result<Range<Data>, SheetReadError> {
    let mut reader = match workbook.worksheet_cells_reader(name) {
        Ok(reader) => reader,
        Err(XlsxError::NotAWorksheet(_)) => return Ok(Range::empty()),
        Err(_) => return Err(SheetReadError::Unreadable),
    };
    let mut cells = Vec::new();
    let (mut min_row, mut min_col) = (u32::MAX, u32::MAX);
    let (mut max_row, mut max_col) = (0, 0);
    let mut text_bytes = 0usize;
    while let Some(cell) = reader.next_cell().map_err(|_| SheetReadError::Unreadable)? {
        let value = cell.get_value();
        if matches!(value, DataRef::Empty) {
            continue;
        }
        let (row, col) = cell.get_position();
        min_row = min_row.min(row);
        min_col = min_col.min(col);
        max_row = max_row.max(row);
        max_col = max_col.max(col);
        let height = (max_row - min_row) as usize + 1;
        let width = (max_col - min_col) as usize + 1;
        text_bytes = text_bytes.saturating_add(match value {
            DataRef::SharedString(s) => s.len(),
            DataRef::String(s) | DataRef::DateTimeIso(s) | DataRef::DurationIso(s) => s.len(),
            _ => 0,
        });
        if height > limits.max_rows.saturating_add(1)
            || width > limits.max_cols
            || width.saturating_mul(height) > MAX_XLSX_CELLS
            || cells.len() == MAX_XLSX_CELLS
            || text_bytes > MAX_XLSX_CELL_TEXT_BYTES
        {
            return Err(SheetReadError::Limit(AppError::payload_too_large(
                "Area atau isi worksheet melebihi batas impor.",
            )));
        }
        cells.push(Cell::new((row, col), Data::from(value.clone())));
    }
    Ok(Range::from_sparse(cells))
}

fn read_workbook(
    names: Vec<String>,
    requested_sheet: Option<&str>,
    limits: &ParseLimits,
    mut read_sheet: impl FnMut(&str) -> Result<Range<Data>, SheetReadError>,
) -> Result<ParseExcelResponse, AppError> {
    if names.is_empty() {
        return Err(invalid_file("Workbook tidak memiliki worksheet."));
    }
    let mut candidates = names.as_slice();
    if let Some(target) = requested_sheet.map(str::trim).filter(|s| !s.is_empty()) {
        let sheet = names
            .iter()
            .find(|name| *name == target)
            .ok_or_else(|| invalid_file("Nama worksheet tidak ditemukan di file Excel."))?;
        candidates = std::slice::from_ref(sheet);
    }
    let mut first_error = invalid_file("Worksheet Excel tidak dapat dibaca.");
    for (index, name) in candidates.iter().enumerate() {
        match read_sheet(name) {
            Ok(range) if !range.is_empty() => return normalize_range(name.clone(), &range, limits),
            Ok(_) if index == 0 => {
                first_error = invalid_file("Sheet spreadsheet tidak berisi data.")
            }
            Err(SheetReadError::Limit(err)) => return Err(err),
            _ => {}
        }
    }
    Err(first_error)
}

#[derive(Serialize, Deserialize)]
enum SpreadsheetError {
    Invalid(String),
    TooLarge(String),
}

fn spreadsheet_too_large() -> AppError {
    AppError::payload_too_large(
        "File Excel melebihi batas pemrosesan. Perkecil workbook atau simpan sebagai CSV.",
    )
}

fn spreadsheet_unavailable() -> AppError {
    AppError::unavailable("Layanan impor Excel tidak tersedia.", "WORKER_UNAVAILABLE")
}

pub fn parse_spreadsheet(
    bytes: Vec<u8>,
    requested_sheet: Option<&str>,
    limits: &ParseLimits,
) -> Result<ParseExcelResponse, AppError> {
    if bytes.is_empty() {
        return Err(invalid_file("File spreadsheet kosong."));
    }
    if !bytes.starts_with(&XLSX_MAGIC) && !bytes.starts_with(&XLS_MAGIC) {
        return Err(invalid_file(
            "File harus berformat Excel (.xlsx atau .xls).",
        ));
    }
    if bytes.len() > MAX_SPREADSHEET_INPUT_BYTES {
        return Err(spreadsheet_too_large());
    }
    let sheet = requested_sheet.unwrap_or("");
    if sheet.contains('\0') {
        return Err(invalid_file("Nama worksheet tidak valid."));
    }
    let _slot = SPREADSHEET_PARSE_SLOT
        .try_acquire()
        .map_err(|_| AppError::unavailable("Antrean impor Excel sedang penuh.", "WORKER_BUSY"))?;
    let exe = std::env::current_exe().map_err(|_| spreadsheet_unavailable())?;
    let mut command = if cfg!(target_os = "linux") {
        let mut command = Command::new("/usr/bin/prlimit");
        // Apply the limits before Calamine opens the workbook and reads its metadata.
        command
            .arg(format!("--as={SPREADSHEET_MEMORY_BYTES}"))
            .arg(format!("--cpu={SPREADSHEET_CPU_SECS}"))
            .args(["--core=0", "--"])
            .arg(exe);
        command
    } else if cfg!(windows) {
        // The child applies its Windows job limits before reading stdin.
        Command::new(exe)
    } else {
        return Err(spreadsheet_unavailable());
    };
    let mut child = command
        .arg("parse-spreadsheet")
        .arg(limits.max_rows.to_string())
        .arg(limits.max_cols.to_string())
        .arg(limits.max_uncompressed_bytes.to_string())
        .arg(sheet)
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| spreadsheet_unavailable())?;

    let written = child.stdin.take().expect("piped stdin").write_all(&bytes);
    drop(bytes);
    let mut output = Vec::new();
    let read = child
        .stdout
        .take()
        .expect("piped stdout")
        .take((MAX_SPREADSHEET_OUTPUT_BYTES + 1) as u64)
        .read_to_end(&mut output);
    if read.is_err() || output.len() > MAX_SPREADSHEET_OUTPUT_BYTES {
        let _ = child.kill();
        let _ = child.wait();
        return if read.is_err() {
            Err(spreadsheet_unavailable())
        } else {
            Err(spreadsheet_too_large())
        };
    }
    let status = child.wait().map_err(|_| spreadsheet_unavailable())?;
    match status.code() {
        Some(0) if written.is_ok() => {}
        Some(0 | 1 | 2 | 126 | 127) => return Err(spreadsheet_unavailable()),
        _ => return Err(spreadsheet_too_large()),
    }

    let parsed: Result<ParseExcelResponse, SpreadsheetError> =
        serde_json::from_slice(&output).map_err(|_| spreadsheet_unavailable())?;
    parsed.map_err(|err| match err {
        SpreadsheetError::Invalid(message) => invalid_file(&message),
        SpreadsheetError::TooLarge(message) => AppError::payload_too_large(message),
    })
}

#[cfg(windows)]
fn apply_windows_spreadsheet_limits() -> io::Result<()> {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::ptr::null;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_PROCESS_MEMORY,
        JOB_OBJECT_LIMIT_PROCESS_TIME, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JobObjectExtendedLimitInformation, SetInformationJobObject,
    };
    use windows_sys::Win32::System::Threading::GetCurrentProcess;

    // SAFETY: null arguments create a new unnamed, non-inheritable job.
    let handle = unsafe { CreateJobObjectW(null(), null()) };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: CreateJobObjectW returned a newly owned handle.
    let job = unsafe { OwnedHandle::from_raw_handle(handle) };
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags =
        JOB_OBJECT_LIMIT_PROCESS_MEMORY | JOB_OBJECT_LIMIT_PROCESS_TIME;
    limits.BasicLimitInformation.PerProcessUserTimeLimit =
        (SPREADSHEET_CPU_SECS * 10_000_000) as i64;
    limits.ProcessMemoryLimit = SPREADSHEET_MEMORY_BYTES;
    // SAFETY: the handle and initialized structure stay valid throughout both calls.
    let success = unsafe {
        SetInformationJobObject(
            job.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            std::ptr::from_ref(&limits).cast(),
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) != 0
            && AssignProcessToJobObject(job.as_raw_handle(), GetCurrentProcess()) != 0
    };
    // The job remains active while this process is assigned to it.
    if success {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

pub(crate) fn run_spreadsheet_child(args: &[String]) -> i32 {
    let [max_rows, max_cols, max_uncompressed_bytes, sheet] = args else {
        return 2;
    };
    let (Ok(max_rows), Ok(max_cols), Ok(max_uncompressed_bytes)) = (
        max_rows.parse(),
        max_cols.parse(),
        max_uncompressed_bytes.parse(),
    ) else {
        return 2;
    };
    #[cfg(windows)]
    if apply_windows_spreadsheet_limits().is_err() {
        return 2;
    }
    let limits = ParseLimits {
        max_rows,
        max_cols,
        max_uncompressed_bytes,
    };
    let mut bytes = Vec::new();
    if io::stdin()
        .take((MAX_SPREADSHEET_INPUT_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .is_err()
    {
        return 1;
    }
    let result = (|| {
        if bytes.len() > MAX_SPREADSHEET_INPUT_BYTES {
            return Err(spreadsheet_too_large());
        }
        parse_workbook_bytes(bytes, Some(sheet), &limits)
    })()
    .map_err(|err| match err {
        AppError::PayloadTooLarge { message } => SpreadsheetError::TooLarge(message),
        err => SpreadsheetError::Invalid(err.to_string()),
    });
    if serde_json::to_writer(io::stdout().lock(), &result).is_ok() {
        0
    } else {
        1
    }
}

// Only called from the resource-limited helper in the runtime path.
fn parse_workbook_bytes(
    bytes: Vec<u8>,
    requested_sheet: Option<&str>,
    limits: &ParseLimits,
) -> Result<ParseExcelResponse, AppError> {
    if bytes.is_empty() {
        return Err(invalid_file("File spreadsheet kosong."));
    }

    if bytes.starts_with(&XLSX_MAGIC) {
        verify_zip_uncompressed_limit(&bytes, limits.max_uncompressed_bytes)?;
        let mut workbook = Xlsx::new(Cursor::new(bytes))
            .map_err(|_| invalid_file("File XLSX tidak dapat dibuka atau rusak."))?;
        return read_workbook(workbook.sheet_names(), requested_sheet, limits, |name| {
            read_xlsx_sheet(&mut workbook, name, limits)
        });
    }

    if bytes.starts_with(&XLS_MAGIC) {
        let mut workbook = Xls::new(Cursor::new(bytes))
            .map_err(|_| invalid_file("File XLS tidak dapat dibuka atau rusak."))?;
        return read_workbook(workbook.sheet_names(), requested_sheet, limits, |name| {
            workbook
                .worksheet_range(name)
                .map_err(|_| SheetReadError::Unreadable)
        });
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
    fn rejects_sparse_worksheet_over_the_total_cell_budget() {
        let mut workbook = rust_xlsxwriter::Workbook::new();
        let sheet = workbook.add_worksheet();
        sheet.write_string(0, 0, "Date").unwrap();
        sheet.write_string(20_000, 60, "Data").unwrap();

        let bytes = workbook.save_to_buffer().unwrap();
        let err = parse_workbook_bytes(bytes, None, &default_limits()).unwrap_err();
        assert_eq!(
            err.status_and_code().0,
            axum::http::StatusCode::PAYLOAD_TOO_LARGE
        );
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
        let parsed = parse_workbook_bytes(xlsx, None, &default_limits()).unwrap();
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

        let err = parse_workbook_bytes(b"PK\x03\x04corrupt".to_vec(), None, &default_limits())
            .unwrap_err();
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
        let err = parse_workbook_bytes(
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
