use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use chrono::{DateTime, Datelike, FixedOffset, Timelike};
use serde_json::json;
use tokio::process::Command;
use uuid::Uuid;

use plant_common::errors::AppError;

use crate::models::pdf::{ConsumablesDocumentPdfRequest, ConsumablesDocumentType};

const TEMPLATE_TYP: &str = include_str!("../../templates/r22_receipt.typ");
const WIB_OFFSET_SECS: i32 = 7 * 3600;
const MAX_LINES: usize = 500;
const ID_MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des",
];

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    async fn create_in(base: &std::path::Path) -> Result<Self, AppError> {
        let dir = base.join(format!("plant-typst-{}", Uuid::new_v4()));
        tokio::fs::create_dir_all(&dir)
            .await
            .map_err(|_| AppError::internal("Gagal menyiapkan direktori kerja PDF."))?;
        Ok(Self { path: dir })
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

pub fn safe_pdf_filename(doc_number: &str) -> String {
    let filtered: String = doc_number
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        .collect();
    let trimmed = filtered.trim_start_matches(['.', '-']);
    let clipped: String = trimmed.chars().take(64).collect();
    let stem = if clipped.is_empty() {
        "r22-document"
    } else {
        clipped.as_str()
    };
    format!("{stem}.pdf")
}

pub fn format_wib_timestamp(iso: &str) -> Result<String, AppError> {
    let dt = DateTime::parse_from_rfc3339(iso.trim())
        .map_err(|_| AppError::bad_request("Timestamp createdAt dokumen tidak valid."))?;
    let wib = FixedOffset::east_opt(WIB_OFFSET_SECS).expect("valid WIB offset");
    let local = dt.with_timezone(&wib);
    let month = ID_MONTHS
        .get(usize::try_from(local.month0()).unwrap_or(0))
        .copied()
        .unwrap_or("Jan");
    Ok(format!(
        "{} {} {}, {:02}.{:02} WIB",
        local.day(),
        month,
        local.year(),
        local.hour(),
        local.minute()
    ))
}

pub fn validate_request(req: &ConsumablesDocumentPdfRequest) -> Result<(), AppError> {
    let doc = &req.document;
    let number = doc.number.trim();
    if number.is_empty() || number.chars().count() > 64 {
        return Err(AppError::bad_request("Nomor dokumen tidak valid."));
    }
    if doc.requester_name.trim().is_empty() || doc.actor_name.trim().is_empty() {
        return Err(AppError::bad_request(
            "Identitas peminta dan pencatat wajib diisi.",
        ));
    }
    if req.lines.is_empty() || req.lines.len() > MAX_LINES {
        return Err(AppError::bad_request(
            "Dokumen wajib berisi 1 hingga 500 baris item.",
        ));
    }
    for line in &req.lines {
        if line.mmid.trim().is_empty()
            || line.quantity_display.trim().is_empty()
            || line.unit.trim().is_empty()
        {
            return Err(AppError::bad_request(
                "Data baris item dokumen tidak lengkap.",
            ));
        }
    }
    let _ = format_wib_timestamp(&doc.created_at)?;
    Ok(())
}

fn non_empty_or<'a>(raw: &'a str, fallback: &'a str) -> &'a str {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        fallback
    } else {
        trimmed
    }
}

pub fn build_template_data(
    req: &ConsumablesDocumentPdfRequest,
) -> Result<serde_json::Value, AppError> {
    validate_request(req)?;
    let d = &req.document;
    let is_picklist = d.doc_type == ConsumablesDocumentType::Picklist;
    let created_at_wib = format_wib_timestamp(&d.created_at)?;

    let hec_or_loc = if !d.hec_or_location.trim().is_empty() {
        d.hec_or_location.trim()
    } else {
        non_empty_or(&d.functional_location, "Belum tercatat")
    };

    let requester_display = if d.requester_nik.trim().is_empty() {
        d.requester_name.trim().to_string()
    } else {
        format!("{} · {}", d.requester_name.trim(), d.requester_nik.trim())
    };

    let mut metadata = vec![
        json!({ "label": "HAC/SAC / Lokasi fungsional", "value": hec_or_loc, "mono": true }),
        json!({ "label": "Nomor WO", "value": non_empty_or(&d.wo, "Tanpa WO"), "mono": true }),
        json!({ "label": "Keterangan", "value": non_empty_or(&d.note, "Belum tercatat"), "mono": false }),
        json!({ "label": "Peminta", "value": requester_display, "mono": false }),
        json!({ "label": "Pencatat", "value": d.actor_name.trim(), "mono": false }),
        json!({ "label": "Kanal", "value": d.channel.label(), "mono": false }),
    ];

    if !d.source_ref.trim().is_empty() {
        metadata.push(json!({
            "label": "Consume Order asal",
            "value": d.source_ref.trim(),
            "mono": true,
        }));
    }

    if is_picklist {
        if !d.reservation_no.trim().is_empty() {
            metadata.push(json!({
                "label": "Nomor reservasi",
                "value": d.reservation_no.trim(),
                "mono": true,
            }));
        }
        if !d.equipment_no.trim().is_empty() {
            metadata.push(json!({
                "label": "Nomor equipment",
                "value": d.equipment_no.trim(),
                "mono": true,
            }));
        }
        metadata.push(json!({
            "label": "Cost Center",
            "value": non_empty_or(&d.cost_center_label, "Belum tercatat"),
            "mono": false,
        }));
        metadata.push(json!({
            "label": "Lokasi fungsional SAP",
            "value": non_empty_or(&d.functional_location, "Belum tercatat"),
            "mono": true,
        }));
        metadata.push(json!({
            "label": "Tanggal kebutuhan",
            "value": non_empty_or(&d.required_date, "Belum tercatat"),
            "mono": false,
        }));
    }

    let lines: Vec<serde_json::Value> = req
        .lines
        .iter()
        .map(|l| {
            let primary = if l.primary_name.trim().is_empty() {
                l.description.trim()
            } else {
                l.primary_name.trim()
            };
            let sap_primary = match (&l.sap_quantity_display, &l.sap_unit) {
                (Some(qty), Some(unit)) if !qty.trim().is_empty() && !unit.trim().is_empty() => {
                    format!("{} {}", qty.trim(), unit.trim())
                }
                _ => String::new(),
            };
            let sap_detail = match (&l.sap_unit, &l.pack_size_display) {
                (Some(sap_unit), Some(pack_size))
                    if !sap_primary.is_empty()
                        && !sap_unit.trim().is_empty()
                        && !pack_size.trim().is_empty() =>
                {
                    format!(
                        "1 {} = {} {}",
                        sap_unit.trim(),
                        pack_size.trim(),
                        l.unit.trim()
                    )
                }
                _ => String::new(),
            };
            json!({
                "lineNo": l.line_no,
                "mmid": l.mmid.trim(),
                "primaryName": primary,
                "description": l.description.trim(),
                "quantityDisplay": l.quantity_display.trim(),
                "unit": l.unit.trim(),
                "sapPrimary": sap_primary,
                "sapDetail": sap_detail,
            })
        })
        .collect();

    Ok(json!({
        "title": d.doc_type.title(),
        "number": d.number.trim(),
        "createdAtWib": created_at_wib,
        "isPicklist": is_picklist,
        "requesterName": d.requester_name.trim(),
        "actorName": d.actor_name.trim(),
        "lineCount": req.lines.len(),
        "metadataRows": metadata,
        "lines": lines,
    }))
}

pub async fn render_consumables_document_pdf(
    req: &ConsumablesDocumentPdfRequest,
    typst_bin: &str,
    timeout: Duration,
) -> Result<(Vec<u8>, String), AppError> {
    render_consumables_document_pdf_in(req, typst_bin, timeout, &std::env::temp_dir()).await
}

async fn render_consumables_document_pdf_in(
    req: &ConsumablesDocumentPdfRequest,
    typst_bin: &str,
    timeout: Duration,
    work_root: &std::path::Path,
) -> Result<(Vec<u8>, String), AppError> {
    let data = build_template_data(req)?;
    let filename = safe_pdf_filename(&req.document.number);
    let data_bytes =
        serde_json::to_vec(&data).map_err(|_| AppError::internal("Gagal menyiapkan data PDF."))?;

    let guard = TempDirGuard::create_in(work_root).await?;
    let template_path = guard.path.join("template.typ");
    let data_path = guard.path.join("data.json");
    let output_path = guard.path.join("output.pdf");

    tokio::fs::write(&template_path, TEMPLATE_TYP.as_bytes())
        .await
        .map_err(|_| AppError::internal("Gagal menulis template PDF."))?;
    tokio::fs::write(&data_path, &data_bytes)
        .await
        .map_err(|_| AppError::internal("Gagal menulis data JSON PDF."))?;

    let mut cmd = Command::new(typst_bin);
    // Clear inherited env (especially SERVICE_TOKEN) while preserving PATH and TMPDIR for Typst.
    cmd.env_clear();
    if let Ok(path_env) = std::env::var("PATH") {
        cmd.env("PATH", path_env);
    }
    if let Ok(tmpdir_env) = std::env::var("TMPDIR") {
        cmd.env("TMPDIR", tmpdir_env);
    }
    cmd.args(["compile", "--root"])
        .arg(&guard.path)
        .args(["--format", "pdf"])
        .arg(&template_path)
        .arg(&output_path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let child = cmd.spawn().map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            tracing::error!(typst_bin, "typst binary not found");
            AppError::unavailable("Engine PDF tidak tersedia.", "PDF_UNAVAILABLE")
        } else {
            tracing::error!(error = %err, "failed to spawn typst");
            AppError::internal("Gagal menjalankan proses PDF.")
        }
    })?;

    let output = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| AppError::unavailable("Pembuatan PDF melebihi batas waktu.", "PDF_TIMEOUT"))?
        .map_err(|_| AppError::internal("Proses PDF terputus."))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        tracing::error!(
            status = ?output.status.code(),
            stderr = %stderr.chars().take(500).collect::<String>(),
            "typst compile failed"
        );
        return Err(AppError::internal("Gagal menyusun file PDF."));
    }

    let pdf_bytes = tokio::fs::read(&output_path)
        .await
        .map_err(|_| AppError::internal("File PDF hasil kompilasi tidak ditemukan."))?;
    if !pdf_bytes.starts_with(b"%PDF-") {
        return Err(AppError::internal("Keluaran PDF tidak valid."));
    }

    drop(guard);
    Ok((pdf_bytes, filename))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::pdf::{ConsumablesChannel, ConsumablesPdfDocument, ConsumablesPdfLine};

    fn sample_request(
        line_count: usize,
        doc_type: ConsumablesDocumentType,
    ) -> ConsumablesDocumentPdfRequest {
        ConsumablesDocumentPdfRequest {
            document: ConsumablesPdfDocument {
                number: "R22-CO-2026-000042".to_string(),
                doc_type,
                created_at: "2026-11-03T01:30:00.000Z".to_string(),
                hec_or_location: "452-BU1".to_string(),
                wo: "WO-2026-99".to_string(),
                note: "Catatan #markup [braces] $100 \"quoted\" \\slash".to_string(),
                requester_name: "Budi #1".to_string(),
                requester_nik: "12345".to_string(),
                actor_name: "Kasir R22".to_string(),
                channel: ConsumablesChannel::Cashier,
                source_ref: String::new(),
                reservation_no: if doc_type == ConsumablesDocumentType::Picklist {
                    "RES-7788".to_string()
                } else {
                    String::new()
                },
                equipment_no: String::new(),
                cost_center_label: if doc_type == ConsumablesDocumentType::Picklist {
                    "X0405 · TQ1-Alt Raw Mat Storage & handling".to_string()
                } else {
                    String::new()
                },
                functional_location: "TQ1-KILN-01".to_string(),
                required_date: "2026-11-10".to_string(),
            },
            lines: (1..=line_count)
                .map(|i| ConsumablesPdfLine {
                    line_no: i as u32,
                    mmid: format!("1000{:04}", i),
                    primary_name: format!(
                        "Sarung Tangan Las Panjang #panic(\"x\") $math [arr] \"v{i}\""
                    ),
                    description: format!(
                        "WELDING GLOVE LEATHER HEAVY DUTY #read(\"/etc/passwd\") BARIS {i} LONG WRAP TEST"
                    ),
                    quantity_display: "12,5".to_string(),
                    unit: "PSG".to_string(),
                    sap_quantity_display: if doc_type == ConsumablesDocumentType::Picklist {
                        Some("1".to_string())
                    } else {
                        None
                    },
                    sap_unit: if doc_type == ConsumablesDocumentType::Picklist {
                        Some("BOX".to_string())
                    } else {
                        None
                    },
                    pack_size_display: if doc_type == ConsumablesDocumentType::Picklist {
                        Some("12,5".to_string())
                    } else {
                        None
                    },
                })
                .collect(),
        }
    }

    #[test]
    fn validates_dto_sanitizes_filename_and_rejects_location_fields() {
        assert_eq!(safe_pdf_filename("../R22/CO:2026*01?"), "R22CO202601.pdf");
        assert_eq!(safe_pdf_filename("..."), "r22-document.pdf");
        assert_eq!(
            format_wib_timestamp("2026-11-03T01:30:00.000Z").unwrap(),
            "3 Nov 2026, 08.30 WIB"
        );

        let payload =
            build_template_data(&sample_request(2, ConsumablesDocumentType::Picklist)).unwrap();
        assert_eq!(payload["title"], "Bukti Penerimaan Picklist");
        assert_eq!(payload["isPicklist"], true);
        assert_eq!(payload["lineCount"], 2);
        assert_eq!(payload["createdAtWib"], "3 Nov 2026, 08.30 WIB");

        // Unknown fields such as legacy locationId must be rejected by serde deny_unknown_fields.
        let with_location = json!({
            "document": {
                "number": "R22-CO-2026-000001",
                "type": "consume",
                "createdAt": "2026-11-03T01:30:00.000Z",
                "requesterName": "Budi",
                "actorName": "Kasir",
                "channel": "self",
                "locationId": "r22-secret-id"
            },
            "lines": [{
                "lineNo": 1,
                "mmid": "1001",
                "primaryName": "Item",
                "quantityDisplay": "1",
                "unit": "EA"
            }]
        });
        assert!(serde_json::from_value::<ConsumablesDocumentPdfRequest>(with_location).is_err());
    }

    #[tokio::test]
    async fn compiles_pdf_with_typst_handling_markup_and_multipage_when_available() {
        let typst_available = std::process::Command::new("typst")
            .arg("--version")
            .output()
            .is_ok_and(|o| o.status.success());
        if !typst_available {
            if std::env::var("REQUIRE_TYPST_TEST").as_deref() == Ok("1") {
                panic!("typst binary wajib tersedia saat REQUIRE_TYPST_TEST=1");
            }
            return;
        }

        let work_root = std::env::temp_dir().join(format!("plant-typst-test-{}", Uuid::new_v4()));
        tokio::fs::create_dir_all(&work_root).await.unwrap();

        for doc_type in [
            ConsumablesDocumentType::Consume,
            ConsumablesDocumentType::Picklist,
        ] {
            let req = sample_request(35, doc_type);
            let (pdf, filename) = render_consumables_document_pdf_in(
                &req,
                "typst",
                Duration::from_secs(15),
                &work_root,
            )
            .await
            .unwrap();
            assert_eq!(filename, "R22-CO-2026-000042.pdf");
            assert!(pdf.starts_with(b"%PDF-"));
            assert!(pdf.len() > 2000);
        }

        // Verify tempdir is cleaned up even if typst binary fails/missing.
        let req = sample_request(1, ConsumablesDocumentType::Return);
        let err = render_consumables_document_pdf_in(
            &req,
            "missing-typst-binary-for-test",
            Duration::from_secs(5),
            &work_root,
        )
        .await
        .unwrap_err();
        assert_eq!(err.status_and_code().1, "PDF_UNAVAILABLE");

        let remaining = std::fs::read_dir(&work_root).unwrap().count();
        assert_eq!(remaining, 0);
        let _ = std::fs::remove_dir_all(&work_root);
    }
}
