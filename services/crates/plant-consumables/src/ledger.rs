//! Exact 6-decimal fixed-point ledger arithmetic, unit/alias validators, SAP conversion,
//! and canonical payload hashing matching `packages/contracts/src/consumables.ts`.
use std::collections::BTreeMap;

use rust_decimal::Decimal;
use serde_json::Value;
use sha2::{Digest, Sha256};

pub const SCALE: i128 = 1_000_000;
pub const MAX_UNITS: i128 = 999_999_999_999_999_999;

const COUNT_UNITS: &[&str] = &[
    "EA", "PC", "PCS", "KALENG", "KLG", "SET", "BH", "BUAH", "UNIT", "ROL", "ROLL", "CAN", "TBE",
    "TUBE", "BTL", "BOTOL", "BOX", "DUS", "LUSIN", "KODI", "GROS", "RIM", "BAL", "PAK", "PACK",
    "PAIL", "DRUM", "SAK", "ZAK", "LBR", "LEMBAR",
];

pub fn allows_decimals(unit: &str) -> bool {
    let upper = unit.trim().to_ascii_uppercase();
    !COUNT_UNITS.contains(&upper.as_str())
}

pub fn decimal_units(value: &str, signed: bool) -> Result<i128, String> {
    let invalid =
        || "Jumlah harus berupa desimal, maksimal 12 digit dan 6 angka pecahan.".to_string();
    let (negative, rest) = match value.strip_prefix('-') {
        Some(r) if signed => (true, r),
        Some(_) => return Err(invalid()),
        None => (false, value),
    };
    let (whole_str, frac_str) = match rest.split_once('.') {
        Some((w, f)) => {
            if f.is_empty() || f.len() > 6 || !f.bytes().all(|b| b.is_ascii_digit()) {
                return Err(invalid());
            }
            (w, f)
        }
        None => (rest, ""),
    };
    if whole_str.is_empty()
        || whole_str.len() > 12
        || !whole_str.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(invalid());
    }
    let whole: i128 = whole_str.parse().map_err(|_| invalid())?;
    let mut frac: i128 = 0;
    let mut mult: i128 = SCALE / 10;
    for b in frac_str.bytes() {
        frac += i128::from(b - b'0') * mult;
        mult /= 10;
    }
    let units = whole * SCALE + frac;
    if units > MAX_UNITS {
        return Err("Jumlah melampaui kapasitas.".to_string());
    }
    Ok(if negative { -units } else { units })
}

pub fn decimal_string(units: i128) -> Result<String, String> {
    if !(-MAX_UNITS..=MAX_UNITS).contains(&units) {
        return Err("Jumlah melampaui kapasitas.".to_string());
    }
    let sign = if units < 0 { "-" } else { "" };
    let abs = units.abs();
    Ok(format!("{sign}{}.{:06}", abs / SCALE, abs % SCALE))
}

pub fn decimal_from_units(units: i128) -> Result<Decimal, String> {
    if !(-MAX_UNITS..=MAX_UNITS).contains(&units) {
        return Err("Jumlah melampaui kapasitas.".to_string());
    }
    Ok(Decimal::from_i128_with_scale(units, 6))
}

pub fn units_from_decimal(d: Decimal) -> Result<i128, String> {
    decimal_units(&format!("{d:.6}"), true)
}

pub fn validate_count_quantity(value: &str, decimal_allowed: bool) -> Result<String, String> {
    let units = decimal_units(value, false)?;
    if !decimal_allowed && units % SCALE != 0 {
        return Err("Material ini hanya menerima jumlah bulat.".to_string());
    }
    decimal_string(units)
}

pub fn validate_stock_quantity(value: &str, decimal_allowed: bool) -> Result<String, String> {
    let units = decimal_units(value, false)?;
    if units <= 0 {
        return Err("Jumlah harus lebih besar dari nol.".to_string());
    }
    if !decimal_allowed && units % SCALE != 0 {
        return Err("Material ini hanya menerima jumlah bulat.".to_string());
    }
    decimal_string(units)
}

pub fn sap_to_r22(
    value: &str,
    unit: &str,
    sap_unit: &str,
    pack_size: Option<&str>,
    decimal_allowed: bool,
) -> Result<String, String> {
    let input = decimal_units(value, false)?;
    if input <= 0 {
        return Err("Jumlah SAP harus lebih besar dari nol.".to_string());
    }
    let factor_str = match pack_size.filter(|s| !s.is_empty()) {
        Some(p) => p,
        None if sap_unit.trim().eq_ignore_ascii_case(unit.trim()) => "1",
        None => {
            return Err(
                "Konversi SAP belum diatur. Gunakan input satuan R22 atau hubungi admin."
                    .to_string(),
            );
        }
    };
    let factor = decimal_units(factor_str, false)?;
    let product = input
        .checked_mul(factor)
        .ok_or_else(|| "Jumlah melampaui kapasitas.".to_string())?;
    if product % SCALE != 0 {
        return Err(
            "Hasil konversi melebihi enam desimal. Gunakan satuan R22 atau perbaiki konversi."
                .to_string(),
        );
    }
    validate_stock_quantity(&decimal_string(product / SCALE)?, decimal_allowed)
}

pub fn normalize_aliases(value: &str) -> Result<String, String> {
    if value.chars().count() > 500 {
        return Err("Alias maksimal 500 karakter.".to_string());
    }
    let mut result: Vec<String> = Vec::new();
    for raw in value.split(',') {
        let alias = raw.trim();
        if alias.is_empty() {
            continue;
        }
        if alias.chars().count() > 40 {
            return Err("Setiap alias maksimal 40 karakter.".to_string());
        }
        let lower = alias.to_lowercase();
        if !result.iter().any(|v| v.to_lowercase() == lower) {
            result.push(alias.to_string());
        }
    }
    if result.len() > 10 {
        return Err("Maksimal 10 alias per material.".to_string());
    }
    Ok(result.join(", "))
}

/// Validates `^[A-Z0-9]{3}-[A-Z0-9]{3}$` after `normalize_hec`.
pub fn is_hec(value: &str) -> bool {
    let b = value.as_bytes();
    b.len() == 7
        && b[3] == b'-'
        && b[..3]
            .iter()
            .chain(b[4..].iter())
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
}

/// Validates `^[A-Za-z0-9._:-]{8,128}$`.
pub fn is_idempotency_key(value: &str) -> bool {
    let b = value.as_bytes();
    (8..=128).contains(&b.len())
        && b.iter()
            .all(|c| c.is_ascii_alphanumeric() || matches!(*c, b'.' | b'_' | b':' | b'-'))
}

/// Recursively sorts object keys alphabetically for deterministic idempotency hashing
/// matching `canonicalDocumentPayload` in `packages/contracts/src/consumables.ts`.
pub fn canonical_json(value: &Value) -> String {
    fn sort_val(v: &Value) -> Value {
        match v {
            Value::Array(arr) => Value::Array(arr.iter().map(sort_val).collect()),
            Value::Object(map) => {
                let ordered: BTreeMap<&String, Value> =
                    map.iter().map(|(k, val)| (k, sort_val(val))).collect();
                let mut out = serde_json::Map::with_capacity(ordered.len());
                for (k, val) in ordered {
                    out.insert(k.clone(), val);
                }
                Value::Object(out)
            }
            other => other.clone(),
        }
    }
    serde_json::to_string(&sort_val(value)).unwrap_or_default()
}

pub fn sha256_hex(input: &str) -> String {
    hex::encode(Sha256::digest(input.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn decimal_units_and_formatting_match_ts_contracts() {
        assert_eq!(decimal_units("12.5", false).unwrap(), 12_500_000);
        assert_eq!(decimal_units("0", false).unwrap(), 0);
        assert_eq!(decimal_units("-3.123456", true).unwrap(), -3_123_456);
        assert!(decimal_units("-1", false).is_err());
        assert!(decimal_units("1.1234567", false).is_err());
        assert!(decimal_units("1234567890123", false).is_err());
        assert_eq!(decimal_string(-3_123_456).unwrap(), "-3.123456");
        assert_eq!(decimal_string(MAX_UNITS).unwrap(), "999999999999.999999");
        assert!(decimal_string(MAX_UNITS + 1).is_err());
    }

    #[test]
    fn count_units_and_sap_conversion_match_rules() {
        assert!(!allows_decimals("PCS"));
        assert!(!allows_decimals(" box "));
        assert!(allows_decimals("KG"));
        assert!(allows_decimals("L"));

        assert_eq!(validate_count_quantity("0", false).unwrap(), "0.000000");
        assert!(validate_count_quantity("1.5", false).is_err());
        assert!(validate_stock_quantity("0", true).is_err());
        assert_eq!(validate_stock_quantity("2.5", true).unwrap(), "2.500000");

        // 2 BOX * 12 PCS/BOX = 24.000000 PCS
        assert_eq!(
            sap_to_r22("2", "PCS", "BOX", Some("12"), false).unwrap(),
            "24.000000"
        );
        // Missing pack_size when SAP unit != R22 unit
        assert!(sap_to_r22("2", "PCS", "BOX", None, false).is_err());
        // Same SAP and R22 unit defaults factor to 1
        assert_eq!(
            sap_to_r22("3", "PCS", "pcs", None, false).unwrap(),
            "3.000000"
        );
        // Sub-microsecond overflow (>6 decimal places) rejected
        assert!(sap_to_r22("0.0001", "KG", "BOX", Some("0.001"), true).is_err());
    }

    #[test]
    fn aliases_hec_idempotency_and_canonical_json_work() {
        assert_eq!(
            normalize_aliases(" baut, Baut , BOLT , , hex ").unwrap(),
            "baut, BOLT, hex"
        );
        assert!(normalize_aliases("a,b,c,d,e,f,g,h,i,j,k").is_err());
        assert!(is_hec("452-BU1"));
        assert!(!is_hec("452-bu1"));
        assert!(!is_hec("4521-BU1"));
        assert!(is_idempotency_key("idem-key:1234.56_78"));
        assert!(!is_idempotency_key("short"));
        assert!(!is_idempotency_key("bad space key!"));

        let a = json!({ "z": 1, "a": { "d": 2, "b": 3 } });
        let b = json!({ "a": { "b": 3, "d": 2 }, "z": 1 });
        assert_eq!(canonical_json(&a), canonical_json(&b));
        assert_eq!(canonical_json(&a), r#"{"a":{"b":3,"d":2},"z":1}"#);
    }
}
