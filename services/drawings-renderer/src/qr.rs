use qrcode_generator::{QrCodeEcc, to_matrix};
use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct QrMatrix {
    size: usize,
    rows: Vec<String>,
}

pub fn make_matrix(data: &str, ecc: Option<&str>) -> Result<QrMatrix, &'static str> {
    if data.is_empty() || data.len() > 512 {
        return Err("Data QR harus 1–512 byte.");
    }
    let ecc = match ecc.unwrap_or("M") {
        "L" => QrCodeEcc::Low,
        "M" => QrCodeEcc::Medium,
        "Q" => QrCodeEcc::Quartile,
        "H" => QrCodeEcc::High,
        _ => return Err("ECC harus L, M, Q, atau H."),
    };
    let matrix = to_matrix(data, ecc).map_err(|_| "Data QR tidak dapat dikodekan.")?;
    Ok(QrMatrix {
        size: matrix.len(),
        rows: matrix
            .into_iter()
            .map(|row| {
                row.into_iter()
                    .map(|dark| if dark { '1' } else { '0' })
                    .collect()
            })
            .collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verification_url_has_three_finder_patterns() {
        let matrix = make_matrix(
            "https://tq-cmms.com/drawings/verify/abcdefghijklmnopqrstuvwxyz012345",
            None,
        )
        .unwrap();
        assert!(matrix.size >= 29);
        assert_eq!(matrix.rows.len(), matrix.size);
        assert!(matrix.rows.iter().all(|row| row.len() == matrix.size));
        let far = matrix.size - 7;
        let finder = [
            "1111111", "1000001", "1011101", "1011101", "1011101", "1000001", "1111111",
        ];
        for (x, y) in [(0, 0), (far, 0), (0, far)] {
            for (dy, row) in finder.iter().enumerate() {
                assert_eq!(&matrix.rows[y + dy][x..x + 7], *row);
            }
        }
    }

    #[test]
    fn rejects_invalid_parameters() {
        assert!(make_matrix("", None).is_err());
        assert!(make_matrix(&"é".repeat(257), None).is_err());
        assert!(make_matrix("a", Some("X")).is_err());
    }
}
