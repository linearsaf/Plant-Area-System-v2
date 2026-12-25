//! Public QR verification query matching `packages/drawings-core/src/verify.ts`.
use chrono::{DateTime, Utc};
use plant_common::errors::AppError;
use sqlx::{PgPool, Row};

use crate::models::{PublicApprovalDto, PublicDrawingVerificationDto};
use crate::reads::{iso, iso_opt};

fn db_err(err: sqlx::Error) -> AppError {
    tracing::error!(error = %err, "drawings verify query failed");
    AppError::internal("Gagal memeriksa verifikasi drawing.")
}

/// Validates `^[A-Za-z0-9_-]{22,64}$`.
pub fn is_verify_token(token: &str) -> bool {
    let b = token.as_bytes();
    (22..=64).contains(&b.len())
        && b.iter()
            .all(|c| c.is_ascii_alphanumeric() || *c == b'_' || *c == b'-')
}

fn approval_level_label(level: i32) -> &'static str {
    match level {
        0 => "Draft Review",
        1 => "Technical Check",
        2 => "Approval",
        _ => "Approval",
    }
}

fn role_label(role: &str) -> &str {
    match role {
        "viewer" => "Viewer",
        "drafter" => "Drafter",
        "leader" => "Drafting SPV",
        "approver" => "Engineer (Checker)",
        "head" => "Approver",
        "admin" => "Admin",
        other => other,
    }
}

pub async fn get_public_verification(
    pool: &PgPool,
    token: &str,
) -> Result<Option<PublicDrawingVerificationDto>, AppError> {
    if !is_verify_token(token) {
        return Ok(None);
    }

    let row = sqlx::query(
        r#"
        SELECT d.id AS drawing_id, d.number, d.title, d.hac, disc.name AS discipline,
               d.owner_name AS drawn_by, d.voided_at,
               r.id AS revision_id, r.revision_no, r.status AS release_status,
               r.completed_at AS released_at, r.cycle,
               d.released_revision_id,
               latest.revision_no AS latest_revision_no,
               latest.completed_at AS latest_released_at
        FROM drawing_revisions r
        JOIN drawings d ON r.drawing_id = d.id
        LEFT JOIN disciplines disc ON d.discipline_id = disc.id
        LEFT JOIN drawing_revisions latest ON d.released_revision_id = latest.id
        WHERE r.verify_token = $1
          AND r.status IN ('completed', 'obsolete')
          AND r.cycle > 0
          AND r.issued_file_id IS NOT NULL
        LIMIT 1
        "#,
    )
    .bind(token)
    .fetch_optional(pool)
    .await
    .map_err(db_err)?;

    let Some(r) = row else {
        return Ok(None);
    };
    let released_at: Option<DateTime<Utc>> = r.try_get("released_at").map_err(db_err)?;
    let Some(released_at) = released_at else {
        return Ok(None);
    };

    let drawing_id: String = r.try_get("drawing_id").map_err(db_err)?;
    let revision_id: String = r.try_get("revision_id").map_err(db_err)?;
    let cycle: i32 = r.try_get("cycle").map_err(db_err)?;
    let number: Option<String> = r.try_get("number").map_err(db_err)?;
    let title: Option<String> = r.try_get("title").map_err(db_err)?;
    let hac: String = r.try_get("hac").map_err(db_err)?;
    let discipline: Option<String> = r.try_get("discipline").map_err(db_err)?;
    let drawn_by: String = r.try_get("drawn_by").map_err(db_err)?;
    let voided_at: Option<DateTime<Utc>> = r.try_get("voided_at").map_err(db_err)?;
    let revision_no: String = r.try_get("revision_no").map_err(db_err)?;
    let release_status: String = r.try_get("release_status").map_err(db_err)?;
    let released_revision_id: Option<String> = r.try_get("released_revision_id").map_err(db_err)?;
    let latest_revision_no: Option<String> = r.try_get("latest_revision_no").map_err(db_err)?;
    let latest_released_at: Option<DateTime<Utc>> =
        r.try_get("latest_released_at").map_err(db_err)?;

    let status = if voided_at.is_some() {
        "void"
    } else if release_status == "obsolete" || released_revision_id.as_deref() != Some(&revision_id)
    {
        "obsolete"
    } else {
        "valid"
    };

    let (hacs_res, actions_res) = tokio::join!(
        sqlx::query_scalar::<_, String>(
            "SELECT hac FROM drawing_hacs WHERE drawing_id = $1 ORDER BY position ASC"
        )
        .bind(&drawing_id)
        .fetch_all(pool),
        sqlx::query(
            r#"
            SELECT level, actor_name, actor_role, created_at
            FROM approval_actions
            WHERE revision_id = $1 AND cycle = $2 AND decision = 'approved'
            ORDER BY level ASC
            "#
        )
        .bind(&revision_id)
        .bind(cycle)
        .fetch_all(pool),
    );

    let other_hacs = hacs_res.map_err(db_err)?;
    let action_rows = actions_res.map_err(db_err)?;
    let mut approvals = Vec::with_capacity(action_rows.len());
    for a in action_rows {
        let level: i32 = a.try_get("level").map_err(db_err)?;
        let actor_name: String = a.try_get("actor_name").map_err(db_err)?;
        let role: String = a.try_get("actor_role").map_err(db_err)?;
        let decided_at: DateTime<Utc> = a.try_get("created_at").map_err(db_err)?;
        approvals.push(PublicApprovalDto {
            level,
            label: approval_level_label(level).to_string(),
            actor_name,
            actor_role_label: role_label(&role).to_string(),
            decided_at: iso(decided_at),
        });
    }

    Ok(Some(PublicDrawingVerificationDto {
        drawing_id,
        number,
        title,
        hac,
        other_hacs,
        discipline,
        revision_no,
        drawn_by,
        released_at: iso(released_at),
        status: status.to_string(),
        voided_at: iso_opt(voided_at),
        latest_revision_no: if status == "obsolete" {
            latest_revision_no
        } else {
            None
        },
        latest_released_at: if status == "obsolete" {
            iso_opt(latest_released_at)
        } else {
            None
        },
        approvals,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_verify_tokens_and_labels() {
        assert!(is_verify_token("abcdefghijklmnopqrstuvwxyz012345"));
        assert!(is_verify_token("A1_b2-C3_d4-E5_f6-G7_h"));
        assert!(!is_verify_token("too-short"));
        assert!(!is_verify_token("bad token with spaces!!"));
        assert_eq!(approval_level_label(0), "Draft Review");
        assert_eq!(approval_level_label(1), "Technical Check");
        assert_eq!(approval_level_label(2), "Approval");
        assert_eq!(role_label("leader"), "Drafting SPV");
        assert_eq!(role_label("approver"), "Engineer (Checker)");
        assert_eq!(role_label("head"), "Approver");
    }
}
