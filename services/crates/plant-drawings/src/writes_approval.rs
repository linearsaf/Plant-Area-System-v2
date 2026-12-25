//! Transactional Drawing Control approval workflow & revision lifecycle
//! (`submit`, `check`, `approve-l1`, `approve-l2`, `approval-plan`, `create_revision`,
//! `cancel_revision`, and `suggest_stamp_placement_for_file`) matching
//! `packages/drawings-core/src/{approval,stamp}.ts`.
use std::collections::HashSet;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::{DateTime, Utc};
use plant_common::errors::AppError;
use rand::RngCore;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use crate::files::{TempFileGuard, drawing_file_name, revision_file, staged_file_for_owner};
use crate::models::{DirectoryPersonDto, StampPlacementDto, StampSlotSuggestionDto};
use crate::reads::{PermValue, can_draw, can_see_drawing, drawings_permission, is_uuid};
use crate::renderer_client::{
    RendererClient, RendererFileRef, StampPdfMeta, clamp_stamp_placement,
};
use crate::storage::{DrawingsStorage, make_storage_key};
use crate::workflow::{
    DrawingActor, IMAGE_MAX_PER_ITEM, LockedDrawing, ReplayOutcome, RevisionStatus, WorkflowAction,
    approval_level_label, as_strict_object, can_edit_drawing, check_idempotency_replay, db_err,
    enqueue_outbox_batch, idempotency_hash, insert_idempotency, is_approver_role_for_level,
    lock_drawing, maker_ids, next_revision_no, next_status, notify_tx,
    opt_nullable_stamp_placement, opt_nullable_uuid, opt_trimmed_default, opt_uuid,
    parse_uuid_array, req_revision_no, req_trimmed, req_version, require_draw_permission,
    validate_idempotency_key, write_audit,
};
use crate::writes_drawings::{close_request_for_drawing, finish_idempotent};

struct LockedRevision {
    id: String,
    revision_no: String,
    status: RevisionStatus,
    cycle: i32,
    working_file_id: Option<String>,
    created_by_id: String,
    submitted_by_id: Option<String>,
}

struct StepRow {
    id: String,
    level: i32,
    assignee_id: String,
    assignee_name: String,
}

fn stamp_from_row(r: &sqlx::postgres::PgRow) -> Option<StampPlacementDto> {
    let x: Option<f64> = r.try_get("stamp_x").ok()?;
    let y: Option<f64> = r.try_get("stamp_y").ok()?;
    let scale: Option<String> = r.try_get("stamp_scale").ok()?;
    match (x, y, scale) {
        (Some(x), Some(y), Some(s)) if matches!(s.as_str(), "sm" | "md" | "lg") => {
            Some(StampPlacementDto { x, y, scale: s })
        }
        _ => None,
    }
}

async fn lock_revision(
    conn: &mut PgConnection,
    actor: &DrawingActor<'_>,
    revision_id: &str,
    expected_version: i32,
) -> Result<(LockedDrawing, LockedRevision), Result<AppError, sqlx::Error>> {
    if !is_uuid(revision_id) {
        return Err(Ok(AppError::not_found("Revisi tidak ditemukan.")));
    }
    let peek: Option<String> =
        sqlx::query_scalar("SELECT drawing_id FROM drawing_revisions WHERE id = $1 LIMIT 1")
            .bind(revision_id)
            .fetch_optional(&mut *conn)
            .await
            .map_err(Err)?;
    let Some(drawing_id) = peek else {
        return Err(Ok(AppError::not_found("Revisi tidak ditemukan.")));
    };
    let d = lock_drawing(conn, actor, &drawing_id, Some(expected_version), true).await?;
    let r = sqlx::query(
        r#"
        SELECT id, revision_no, status, cycle, working_file_id,
               created_by_id, submitted_by_id
        FROM drawing_revisions
        WHERE id = $1
        FOR UPDATE
        "#,
    )
    .bind(revision_id)
    .fetch_optional(&mut *conn)
    .await
    .map_err(Err)?
    .ok_or_else(|| Ok(AppError::not_found("Revisi tidak ditemukan.")))?;

    if d.voided_at.is_some() {
        return Err(Ok(AppError::conflict_code(
            "Drawing sudah dibatalkan.",
            "INVALID_TRANSITION",
        )));
    }
    let id: String = r.try_get("id").map_err(Err)?;
    if d.current_revision_id.as_deref() != Some(id.as_str()) {
        return Err(Ok(AppError::conflict_code(
            "Revisi ini bukan revisi yang sedang dikerjakan.",
            "INVALID_TRANSITION",
        )));
    }
    let st_raw: String = r.try_get("status").map_err(Err)?;
    let status = RevisionStatus::parse(&st_raw).ok_or_else(|| {
        Ok(AppError::conflict_code(
            "Status revisi tidak valid.",
            "INVALID_TRANSITION",
        ))
    })?;
    let rev = LockedRevision {
        id,
        revision_no: r.try_get("revision_no").map_err(Err)?,
        status,
        cycle: r.try_get("cycle").map_err(Err)?,
        working_file_id: r.try_get("working_file_id").map_err(Err)?,
        created_by_id: r.try_get("created_by_id").map_err(Err)?,
        submitted_by_id: r.try_get("submitted_by_id").map_err(Err)?,
    };
    Ok((d, rev))
}

fn require_not_maker(
    actor_id: &str,
    owner_id: &str,
    created_by_id: &str,
    submitted_by_id: Option<&str>,
) -> Result<(), AppError> {
    if maker_ids(owner_id, created_by_id, submitted_by_id).contains(actor_id) {
        return Err(AppError::forbidden(
            "Pembuat, owner atau pengirim revisi ini tidak dapat memutus Draft Review, Technical Check, atau Approval.",
            "MAKER_CHECKER",
        ));
    }
    Ok(())
}

fn require_candidate<'a>(
    directory: &'a [DirectoryPersonDto],
    level: i32,
    person_id: &str,
    makers: &HashSet<&str>,
) -> Result<&'a DirectoryPersonDto, AppError> {
    let person = directory
        .iter()
        .find(|p| p.id == person_id && is_approver_role_for_level(level, &p.role));
    let Some(p) = person else {
        let msg = if level == 1 {
            "Engineer (Checker) harus pengguna aktif ber-role Engineer (Checker) atau Admin."
        } else {
            "Approver harus pengguna aktif ber-role Approver atau Admin."
        };
        return Err(AppError::bad_request_code(msg, "VALIDATION"));
    };
    if makers.contains(p.id.as_str()) {
        return Err(AppError::forbidden(
            format!("{} terkena maker-checker dan tidak dapat dipilih.", p.name),
            "MAKER_CHECKER",
        ));
    }
    Ok(p)
}

async fn load_steps(
    conn: &mut PgConnection,
    revision_id: &str,
    lock: bool,
) -> Result<Vec<StepRow>, sqlx::Error> {
    let q = if lock {
        "SELECT id, level, assignee_id, assignee_name FROM revision_approval_steps WHERE revision_id = $1 ORDER BY level ASC FOR UPDATE"
    } else {
        "SELECT id, level, assignee_id, assignee_name FROM revision_approval_steps WHERE revision_id = $1 ORDER BY level ASC"
    };
    let rows = sqlx::query(q).bind(revision_id).fetch_all(conn).await?;
    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        out.push(StepRow {
            id: r.try_get("id")?,
            level: r.try_get("level")?,
            assignee_id: r.try_get("assignee_id")?,
            assignee_name: r.try_get("assignee_name")?,
        });
    }
    Ok(out)
}

async fn upsert_step(
    conn: &mut PgConnection,
    actor: &DrawingActor<'_>,
    revision_id: &str,
    level: i32,
    person: &DirectoryPersonDto,
    now: DateTime<Utc>,
) -> Result<StepRow, sqlx::Error> {
    sqlx::query("DELETE FROM revision_approval_steps WHERE revision_id = $1 AND level = $2")
        .bind(revision_id)
        .bind(level)
        .execute(&mut *conn)
        .await?;
    let id = Uuid::new_v4().to_string();
    sqlx::query(
        r#"
        INSERT INTO revision_approval_steps (
            id, revision_id, level, assignee_id, assignee_name,
            assigned_by_id, assigned_by_name, assigned_at
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        "#,
    )
    .bind(&id)
    .bind(revision_id)
    .bind(level)
    .bind(&person.id)
    .bind(&person.name)
    .bind(actor.id)
    .bind(actor.name)
    .bind(now)
    .execute(&mut *conn)
    .await?;
    Ok(StepRow {
        id,
        level,
        assignee_id: person.id.clone(),
        assignee_name: person.name.clone(),
    })
}

async fn attach_action_images(
    conn: &mut PgConnection,
    actor: &DrawingActor<'_>,
    ids: &[String],
    action_id: &str,
    now: DateTime<Utc>,
) -> Result<(), Result<AppError, sqlx::Error>> {
    if ids.is_empty() {
        return Ok(());
    }
    let uniq: HashSet<&str> = ids.iter().map(String::as_str).collect();
    if uniq.len() != ids.len() {
        return Err(Ok(AppError::bad_request_code(
            "Lampiran duplikat.",
            "VALIDATION",
        )));
    }
    let rows = sqlx::query(
        "SELECT owner_id, status, kind FROM drawing_files WHERE id = ANY($1) FOR UPDATE",
    )
    .bind(ids)
    .fetch_all(&mut *conn)
    .await
    .map_err(Err)?;
    let valid = rows.len() == ids.len()
        && rows.iter().all(|r| {
            r.try_get::<String, _>("owner_id").ok().as_deref() == Some(actor.id)
                && r.try_get::<String, _>("status").ok().as_deref() == Some("staged")
                && r.try_get::<String, _>("kind").ok().as_deref() == Some("image")
        });
    if !valid {
        return Err(Ok(AppError::bad_request_code(
            "Lampiran tidak ditemukan atau sudah dipakai. Unggah ulang gambar.",
            "FILE_INVALID",
        )));
    }
    sqlx::query(
        r#"
        UPDATE drawing_files
        SET status = 'attached', purpose = 'attachment', parent_type = 'action',
            parent_id = $2, attached_at = $3
        WHERE id = ANY($1)
        "#,
    )
    .bind(ids)
    .bind(action_id)
    .bind(now)
    .execute(&mut *conn)
    .await
    .map_err(Err)?;
    Ok(())
}

fn drawing_label(number: Option<&str>, revision_no: &str) -> String {
    format!("{} Rev {revision_no}", number.unwrap_or("Drawing"))
}

#[allow(clippy::too_many_arguments)]
async fn notify_assignee(
    conn: &mut PgConnection,
    actor: &DrawingActor<'_>,
    drawing_id: &str,
    title_opt: Option<&str>,
    cycle: i32,
    step: &StepRow,
    label: &str,
    now: DateTime<Utc>,
) -> Result<(), sqlx::Error> {
    let level_label = approval_level_label(step.level);
    let title = format!("{level_label}: {label}");
    let body = if step.level == 2 {
        format!(
            "Technical Check selesai. Anda dapat memutus Approval untuk {}.",
            title_opt.unwrap_or("drawing ini")
        )
    } else {
        format!(
            "Anda ditugaskan memutus {level_label} untuk {}.",
            title_opt.unwrap_or("drawing ini")
        )
    };
    let source_key = if step.level == 2 {
        format!("step:{}:c{cycle}:ready", step.id)
    } else {
        format!("step:{}:c{cycle}:assigned", step.id)
    };
    notify_tx(
        conn,
        actor.id,
        &step.assignee_id,
        "approval.assigned",
        &title,
        &body,
        &format!("/drawings/library/{drawing_id}/review"),
        &source_key,
        now,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn notify_rejected(
    conn: &mut PgConnection,
    actor: &DrawingActor<'_>,
    drawing_id: &str,
    owner_id: &str,
    rev_id: &str,
    cycle: i32,
    level: i32,
    note: &str,
    label: &str,
    now: DateTime<Utc>,
) -> Result<(), sqlx::Error> {
    notify_tx(
        conn,
        actor.id,
        owner_id,
        "revision.rejected",
        &format!("{} ditolak: {label}", approval_level_label(level)),
        note,
        &format!("/drawings/library/{drawing_id}"),
        &format!("revision:{rev_id}:c{cycle}:l{level}:rejected"),
        now,
    )
    .await
}

/// `POST /drawings/api/revisions/{id}/submit`
pub async fn submit_revision(
    pool: &PgPool,
    actor: &DrawingActor<'_>,
    revision_id: &str,
    raw: Value,
    idempotency_key: Option<&str>,
) -> Result<ReplayOutcome, AppError> {
    require_draw_permission(
        actor,
        "drawing.edit_submit",
        "Anda tidak dapat submit drawing.",
    )?;
    let obj = as_strict_object(&raw, &["expectedVersion"])?;
    let expected_version = req_version(obj, "expectedVersion")?;
    let key = validate_idempotency_key(idempotency_key)?;
    let payload = json!({ "expectedVersion": expected_version });
    let action = format!("revision.submit:{revision_id}");
    let hash = idempotency_hash(&action, &payload);
    if let Some(prev) = check_idempotency_replay(pool, actor.id, key, &action, &hash).await? {
        return Ok(prev);
    }

    let mut tx = pool.begin().await.map_err(db_err)?;
    let tx_res: Result<Value, Result<AppError, sqlx::Error>> = async {
        let (d, rev) = lock_revision(&mut tx, actor, revision_id, expected_version).await?;
        if !can_edit_drawing(actor, &d.owner_id, false, Some(rev.status.as_str())) {
            return Err(Ok(AppError::forbidden(
                "Hanya owner atau Admin yang dapat submit revisi ini.",
                "FORBIDDEN",
            )));
        }
        let to = next_status(rev.status, WorkflowAction::Submit, false).map_err(Ok)?;
        let mut missing = Vec::new();
        if d.number.as_deref().unwrap_or("").is_empty() {
            missing.push("Drawing No.");
        }
        if d.title.as_deref().unwrap_or("").is_empty() {
            missing.push("Drawing Title");
        }
        if d.discipline_id.is_none() {
            missing.push("Discipline");
        }
        if !missing.is_empty() {
            return Err(Ok(AppError::bad_request_code(
                format!(
                    "Lengkapi {} sebelum dikirim ke Draft Review.",
                    missing.join(", ")
                ),
                "VALIDATION",
            )));
        }
        if rev.working_file_id.is_none() {
            return Err(Ok(AppError::bad_request_code(
                "File PDF wajib diunggah sebelum dikirim ke Draft Review.",
                "FILE_REQUIRED",
            )));
        }
        let now = Utc::now();
        let cycle = rev.cycle + 1;
        sqlx::query(
            r#"
            UPDATE drawing_revisions
            SET status = $2, cycle = $3, submitted_by_id = $4, submitted_by_name = $5,
                submitted_at = $6, updated_at = $6
            WHERE id = $1
            "#,
        )
        .bind(&rev.id)
        .bind(to.as_str())
        .bind(cycle)
        .bind(actor.id)
        .bind(actor.name)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(Err)?;

        let next_ver = d.version + 1;
        sqlx::query(
            "UPDATE drawings SET work_status = $2, ever_submitted = true, version = $3, updated_at = $4 WHERE id = $1",
        )
        .bind(&d.id)
        .bind(to.as_str())
        .bind(next_ver)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(Err)?;
        enqueue_outbox_batch(&mut tx, &[("drawing", &d.id, "upsert")])
            .await
            .map_err(Err)?;

        write_audit(
            &mut tx,
            actor,
            "revision.submitted",
            "revision",
            &rev.id,
            &json!({ "cycle": cycle, "revisionNo": rev.revision_no, "fileId": rev.working_file_id }),
            Some(&d.id),
            now,
        )
        .await
        .map_err(Err)?;

        let body = json!({ "id": rev.id, "status": to.as_str(), "cycle": cycle, "version": next_ver });
        insert_idempotency(&mut tx, actor.id, key, &hash, &action, &d.id, 200, &body, now)
            .await
            .map_err(Err)?;
        Ok(body)
    }
    .await;

    finish_idempotent(pool, tx, tx_res, actor.id, key, &action, &hash, 200).await
}

/// `POST /drawings/api/revisions/{id}/check` (Draft Review)
#[allow(clippy::too_many_arguments)]
pub async fn check_revision(
    pool: &PgPool,
    storage: &DrawingsStorage,
    renderer: &RendererClient,
    actor: &DrawingActor<'_>,
    revision_id: &str,
    raw: Value,
    idempotency_key: Option<&str>,
    directory: &[DirectoryPersonDto],
) -> Result<ReplayOutcome, AppError> {
    require_draw_permission(
        actor,
        "revision.check",
        "Anda tidak dapat melakukan Draft Review.",
    )?;
    let obj = as_strict_object(
        &raw,
        &[
            "expectedVersion",
            "decision",
            "note",
            "attachmentIds",
            "approverL1Id",
            "approverL2Id",
            "stampPlacement",
        ],
    )?;
    let expected_version = req_version(obj, "expectedVersion")?;
    let decision = obj
        .get("decision")
        .and_then(Value::as_str)
        .filter(|d| matches!(*d, "approve" | "reject"))
        .ok_or_else(|| AppError::bad_request_code("Keputusan tidak valid.", "VALIDATION"))?;
    let note = opt_trimmed_default(obj, "note", "Catatan", 1000)?;
    let attachment_ids = parse_uuid_array(
        obj,
        "attachmentIds",
        IMAGE_MAX_PER_ITEM,
        "Maksimal 10 gambar.",
    )?;
    let approver_l1_id = opt_uuid(obj, "approverL1Id")?;
    let approver_l2_id = opt_nullable_uuid(obj, "approverL2Id")?.flatten();
    let stamp_placement_opt = opt_nullable_stamp_placement(obj, "stampPlacement")?;

    let approve = decision == "approve";
    if !approve && note.is_empty() {
        return Err(AppError::bad_request_code(
            "Catatan penolakan wajib diisi.",
            "VALIDATION",
        ));
    }
    if !approve && stamp_placement_opt.is_some() {
        return Err(AppError::bad_request_code(
            "Posisi QR stamp hanya dapat diatur saat Draft Review disetujui.",
            "VALIDATION",
        ));
    }
    if approve && approver_l1_id.is_none() {
        return Err(AppError::bad_request_code(
            "Engineer (Checker) wajib dipilih.",
            "VALIDATION",
        ));
    }
    if approve && !attachment_ids.is_empty() {
        return Err(AppError::bad_request_code(
            "Lampiran hanya untuk penolakan.",
            "VALIDATION",
        ));
    }

    let key = validate_idempotency_key(idempotency_key)?;
    let mut payload = json!({
        "expectedVersion": expected_version,
        "decision": decision,
        "note": note,
        "attachmentIds": attachment_ids,
    });
    if let Some(m) = payload.as_object_mut() {
        if let Some(ref l1) = approver_l1_id {
            m.insert("approverL1Id".into(), json!(l1));
        }
        if let Some(ref l2) = approver_l2_id {
            m.insert("approverL2Id".into(), json!(l2));
        }
        if let Some(ref sp) = stamp_placement_opt {
            m.insert("stampPlacement".into(), json!(sp));
        }
    }
    let action = format!("revision.check:{revision_id}");
    let hash = idempotency_hash(&action, &payload);
    if let Some(prev) = check_idempotency_replay(pool, actor.id, key, &action, &hash).await? {
        return Ok(prev);
    }

    // Pre-transaction I/O: resolve visual size & stamp placement via drawings-renderer.
    let prepared_placement: Option<StampPlacementDto> = if approve && is_uuid(revision_id) {
        let peek = sqlx::query(
            r#"
            SELECT r.status, r.working_file_id, r.created_by_id, r.submitted_by_id,
                   r.stamp_x, r.stamp_y, r.stamp_scale,
                   d.owner_id, d.voided_at, d.released_revision_id, d.version
            FROM drawing_revisions r
            JOIN drawings d ON d.id = r.drawing_id
            WHERE r.id = $1
            LIMIT 1
            "#,
        )
        .bind(revision_id)
        .fetch_optional(pool)
        .await
        .map_err(db_err)?;

        if let Some(pr) = peek {
            let status: String = pr.try_get("status").map_err(db_err)?;
            let working_fid: Option<String> = pr.try_get("working_file_id").map_err(db_err)?;
            let owner_id: String = pr.try_get("owner_id").map_err(db_err)?;
            let created_by: String = pr.try_get("created_by_id").map_err(db_err)?;
            let submitted_by: Option<String> = pr.try_get("submitted_by_id").map_err(db_err)?;
            let voided_at: Option<DateTime<Utc>> = pr.try_get("voided_at").map_err(db_err)?;
            let released: Option<String> = pr.try_get("released_revision_id").map_err(db_err)?;
            let version: i32 = pr.try_get("version").map_err(db_err)?;

            if status == "waiting_check"
                && let Some(wfid) = working_fid
                && version == expected_version
                && voided_at.is_none()
                && can_see_drawing(actor.id, actor.role, &owner_id, false, released.is_some())
            {
                require_not_maker(actor.id, &owner_id, &created_by, submitted_by.as_deref())?;
                let frow = sqlx::query(
                    "SELECT storage_key, size, sha256 FROM drawing_files WHERE id = $1 LIMIT 1",
                )
                .bind(&wfid)
                .fetch_optional(pool)
                .await
                .map_err(db_err)?
                .ok_or_else(|| {
                    AppError::conflict_code("File kerja tidak ditemukan.", "FILE_REQUIRED")
                })?;
                let fref = RendererFileRef {
                    storage_key: frow.try_get("storage_key").map_err(db_err)?,
                    size: frow.try_get::<i64, _>("size").map_err(db_err)?.max(0) as u64,
                    sha256: frow.try_get("sha256").map_err(db_err)?,
                };
                let visual = renderer
                    .fetch_page1_visual_size(&fref, storage)
                    .await
                    .map_err(|_| {
                        AppError::unavailable(
                            "Layanan pratinjau drawing tidak tersedia.",
                            "RENDERER_UNAVAILABLE",
                        )
                    })?;
                let desired = match &stamp_placement_opt {
                    None => stamp_from_row(&pr),
                    Some(opt) => opt.clone(),
                };
                if let Some(p) = desired {
                    Some(clamp_stamp_placement(&p, visual.width_pt, visual.height_pt))
                } else {
                    let s = renderer
                        .resolve_stamp_placement(&fref, storage, &visual, "md", true)
                        .await;
                    Some(StampPlacementDto {
                        x: s.x,
                        y: s.y,
                        scale: s.scale,
                    })
                }
            } else {
                None
            }
        } else {
            None
        }
    } else {
        None
    };

    let mut tx = pool.begin().await.map_err(db_err)?;
    let tx_res: Result<Value, Result<AppError, sqlx::Error>> = async {
        let (d, rev) = lock_revision(&mut tx, actor, revision_id, expected_version).await?;
        require_not_maker(
            actor.id,
            &d.owner_id,
            &rev.created_by_id,
            rev.submitted_by_id.as_deref(),
        )
        .map_err(Ok)?;
        let to = next_status(
            rev.status,
            if approve {
                WorkflowAction::CheckApprove
            } else {
                WorkflowAction::CheckReject
            },
            false,
        )
        .map_err(Ok)?;
        let makers = maker_ids(&d.owner_id, &rev.created_by_id, rev.submitted_by_id.as_deref());
        let now = Utc::now();
        let action_id = Uuid::new_v4().to_string();
        let label = drawing_label(d.number.as_deref(), &rev.revision_no);

        let mut plan_audit = Map::new();
        if approve {
            let l1 = require_candidate(directory, 1, approver_l1_id.as_deref().unwrap(), &makers)
                .map_err(Ok)?;
            let l2 = match approver_l2_id.as_deref() {
                Some(l2_id) => Some(require_candidate(directory, 2, l2_id, &makers).map_err(Ok)?),
                None => None,
            };
            sqlx::query("DELETE FROM revision_approval_steps WHERE revision_id = $1")
                .bind(&rev.id)
                .execute(&mut *tx)
                .await
                .map_err(Err)?;
            let step1 = upsert_step(&mut tx, actor, &rev.id, 1, l1, now)
                .await
                .map_err(Err)?;
            if let Some(p2) = l2 {
                upsert_step(&mut tx, actor, &rev.id, 2, p2, now)
                    .await
                    .map_err(Err)?;
            }
            notify_assignee(
                &mut tx,
                actor,
                &d.id,
                d.title.as_deref(),
                rev.cycle,
                &step1,
                &label,
                now,
            )
            .await
            .map_err(Err)?;
            plan_audit.insert("l1".into(), json!(l1.name));
            plan_audit.insert("l2".into(), json!(l2.map(|p| &p.name)));
        }

        sqlx::query(
            r#"
            INSERT INTO approval_actions (
                id, revision_id, drawing_id, cycle, level, decision, note,
                actor_id, actor_name, actor_role, reviewed_file_id, created_at
            )
            VALUES ($1,$2,$3,$4,0,$5,$6,$7,$8,$9,$10,$11)
            "#,
        )
        .bind(&action_id)
        .bind(&rev.id)
        .bind(&d.id)
        .bind(rev.cycle)
        .bind(if approve { "approved" } else { "rejected" })
        .bind(&note)
        .bind(actor.id)
        .bind(actor.name)
        .bind(actor.role)
        .bind(rev.working_file_id.as_deref())
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(Err)?;

        attach_action_images(&mut tx, actor, &attachment_ids, &action_id, now).await?;

        if let Some(ref p) = prepared_placement {
            sqlx::query(
                "UPDATE drawing_revisions SET status = $2, stamp_x = $3, stamp_y = $4, stamp_scale = $5, updated_at = $6 WHERE id = $1",
            )
            .bind(&rev.id)
            .bind(to.as_str())
            .bind(p.x)
            .bind(p.y)
            .bind(&p.scale)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(Err)?;
        } else {
            sqlx::query("UPDATE drawing_revisions SET status = $2, updated_at = $3 WHERE id = $1")
                .bind(&rev.id)
                .bind(to.as_str())
                .bind(now)
                .execute(&mut *tx)
                .await
                .map_err(Err)?;
        }

        let next_ver = d.version + 1;
        sqlx::query("UPDATE drawings SET work_status = $2, version = $3, updated_at = $4 WHERE id = $1")
            .bind(&d.id)
            .bind(to.as_str())
            .bind(next_ver)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(Err)?;
        enqueue_outbox_batch(&mut tx, &[("drawing", &d.id, "upsert")])
            .await
            .map_err(Err)?;

        let mut audit_details = json!({
            "cycle": rev.cycle,
            "note": note,
            "attachments": attachment_ids.len(),
        });
        if let Some(m) = audit_details.as_object_mut() {
            for (k, v) in plan_audit {
                m.insert(k, v);
            }
            if let Some(ref p) = prepared_placement {
                m.insert("stampPlacement".into(), json!(p));
            }
        }
        write_audit(
            &mut tx,
            actor,
            if approve {
                "revision.check_approved"
            } else {
                "revision.check_rejected"
            },
            "revision",
            &rev.id,
            &audit_details,
            Some(&d.id),
            now,
        )
        .await
        .map_err(Err)?;

        if !approve {
            notify_rejected(
                &mut tx,
                actor,
                &d.id,
                &d.owner_id,
                &rev.id,
                rev.cycle,
                0,
                &note,
                &label,
                now,
            )
            .await
            .map_err(Err)?;
        }

        let body = json!({ "id": rev.id, "status": to.as_str(), "version": next_ver });
        insert_idempotency(&mut tx, actor.id, key, &hash, &action, &d.id, 200, &body, now)
            .await
            .map_err(Err)?;
        Ok(body)
    }
    .await;

    finish_idempotent(pool, tx, tx_res, actor.id, key, &action, &hash, 200).await
}

struct PreparedIssued {
    file_id: String,
    key: String,
    size: u64,
    sha256: String,
    page_count: Option<i32>,
    at: DateTime<Utc>,
    cycle: i32,
    working_file_id: String,
    verify_token: String,
    placement: StampPlacementDto,
    cached: bool,
}

fn require_approver<'a>(
    actor: &DrawingActor<'_>,
    level: i32,
    owner_id: &str,
    created_by_id: &str,
    submitted_by_id: Option<&str>,
    status: RevisionStatus,
    plan: &'a [StepRow],
) -> Result<&'a StepRow, AppError> {
    let expected = if level == 1 {
        RevisionStatus::WaitingApproval1
    } else {
        RevisionStatus::WaitingApproval2
    };
    if status != expected {
        return Err(AppError::conflict_code(
            "Status revisi sudah berubah atau aksi ini tidak berlaku.",
            "INVALID_TRANSITION",
        ));
    }
    let perm_action = if level == 1 {
        "revision.approve_l1"
    } else {
        "revision.approve_l2"
    };
    let step = plan.iter().find(|s| s.level == level);
    let Some(st) = step else {
        return Err(AppError::forbidden(
            "Hanya assignee revisi ini yang dapat memutus tahap ini.",
            "NOT_ASSIGNEE",
        ));
    };
    if st.assignee_id != actor.id
        || drawings_permission(actor.role, perm_action) == PermValue::False
    {
        return Err(AppError::forbidden(
            "Hanya assignee revisi ini yang dapat memutus tahap ini.",
            "NOT_ASSIGNEE",
        ));
    }
    require_not_maker(actor.id, owner_id, created_by_id, submitted_by_id)?;
    Ok(st)
}

#[allow(clippy::too_many_arguments)]
async fn prepare_issued(
    pool: &PgPool,
    storage: &DrawingsStorage,
    renderer: &RendererClient,
    public_origin: Option<&str>,
    compress_pdf: bool,
    actor: &DrawingActor<'_>,
    level: i32,
    revision_id: &str,
) -> Result<Option<PreparedIssued>, AppError> {
    if !is_uuid(revision_id) {
        return Err(AppError::not_found("Revisi tidak ditemukan."));
    }
    let row = sqlx::query(
        r#"
        SELECT r.id, r.drawing_id, r.revision_no, r.status, r.cycle, r.working_file_id,
               r.created_by_id, r.submitted_by_id, r.stamp_x, r.stamp_y, r.stamp_scale,
               d.owner_id, d.voided_at, d.released_revision_id
        FROM drawing_revisions r
        JOIN drawings d ON d.id = r.drawing_id
        WHERE r.id = $1
        LIMIT 1
        "#,
    )
    .bind(revision_id)
    .fetch_optional(pool)
    .await
    .map_err(db_err)?
    .ok_or_else(|| AppError::not_found("Revisi tidak ditemukan."))?;

    let owner_id: String = row.try_get("owner_id").map_err(db_err)?;
    let voided_at: Option<DateTime<Utc>> = row.try_get("voided_at").map_err(db_err)?;
    let released_rev: Option<String> = row.try_get("released_revision_id").map_err(db_err)?;
    if !can_see_drawing(
        actor.id,
        actor.role,
        &owner_id,
        voided_at.is_some(),
        released_rev.is_some(),
    ) {
        return Err(AppError::not_found("Revisi tidak ditemukan."));
    }

    let status_str: String = row.try_get("status").map_err(db_err)?;
    let status = RevisionStatus::parse(&status_str).ok_or_else(|| {
        AppError::conflict_code(
            "Status revisi sudah berubah atau aksi ini tidak berlaku.",
            "INVALID_TRANSITION",
        )
    })?;
    let cycle: i32 = row.try_get("cycle").map_err(db_err)?;
    let revision_no: String = row.try_get("revision_no").map_err(db_err)?;
    let created_by: String = row.try_get("created_by_id").map_err(db_err)?;
    let submitted_by: Option<String> = row.try_get("submitted_by_id").map_err(db_err)?;
    let working_fid: Option<String> = row.try_get("working_file_id").map_err(db_err)?;
    let stored_placement = stamp_from_row(&row);

    let mut conn = pool.acquire().await.map_err(db_err)?;
    let plan = load_steps(&mut conn, revision_id, false)
        .await
        .map_err(db_err)?;
    require_approver(
        actor,
        level,
        &owner_id,
        &created_by,
        submitted_by.as_deref(),
        status,
        &plan,
    )?;

    let completes = level == 2 || !plan.iter().any(|s| s.level == 2);
    let Some(wfid) = working_fid else {
        return Ok(None);
    };
    if !completes {
        return Ok(None);
    }

    // Verify all prior approval levels in this cycle were approved.
    let prior_levels: Vec<i32> = sqlx::query_scalar(
        "SELECT level FROM approval_actions WHERE revision_id = $1 AND cycle = $2 AND decision = 'approved'",
    )
    .bind(revision_id)
    .bind(cycle)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;
    let needed: &[i32] = if level == 1 { &[0] } else { &[0, 1] };
    if !needed.iter().all(|l| prior_levels.contains(l)) {
        return Err(AppError::conflict_code(
            "Keputusan tahap sebelumnya tidak lengkap.",
            "INVALID_TRANSITION",
        ));
    }

    let wrow = sqlx::query(
        "SELECT id, storage_key, sha256, page_count FROM drawing_files WHERE id = $1 LIMIT 1",
    )
    .bind(&wfid)
    .fetch_optional(pool)
    .await
    .map_err(db_err)?
    .ok_or_else(|| AppError::conflict_code("File kerja tidak ditemukan.", "FILE_REQUIRED"))?;
    let w_key: String = wrow.try_get("storage_key").map_err(db_err)?;
    let w_sha: String = wrow.try_get("sha256").map_err(db_err)?;
    let w_pages: Option<i32> = wrow.try_get("page_count").map_err(db_err)?;

    let origin = public_origin
        .map(|s| s.trim().trim_end_matches('/'))
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AppError::unavailable(
                "Origin verifikasi belum dikonfigurasi.",
                "RENDERER_UNAVAILABLE",
            )
        })?;
    let mut raw_token = [0u8; 24];
    rand::rngs::OsRng.fill_bytes(&mut raw_token);
    let verify_token = URL_SAFE_NO_PAD.encode(raw_token);
    let verify_url = format!("{origin}/drawings/verify/{verify_token}");

    let source = storage.get_bytes(&w_key).await?;
    if hex::encode(Sha256::digest(&source)) != w_sha {
        return Err(AppError::unavailable(
            "File kerja di storage tidak sesuai catatan.",
            "STORAGE_UNAVAILABLE",
        ));
    }

    let at = Utc::now();
    let stamped = renderer
        .stamp_pdf(
            source,
            &StampPdfMeta {
                approved_by: actor.name.to_string(),
                approved_at: at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
                revision_no,
                verify_url,
                placement: stored_placement,
                auto_slot: false,
                compress: compress_pdf,
            },
        )
        .await?;

    let file_id = Uuid::new_v4().to_string();
    let key = make_storage_key(&file_id, "pdf", at)?;
    let tmp_guard =
        TempFileGuard::new(std::env::temp_dir().join(format!("plant-issued-{file_id}.pdf")));
    if tokio::fs::write(tmp_guard.path(), &stamped.bytes)
        .await
        .is_err()
    {
        return Err(AppError::unavailable(
            "Penyimpanan file sementara tidak tersedia. Coba lagi.",
            "STORAGE_UNAVAILABLE",
        ));
    }
    storage
        .put_file(
            &key,
            tmp_guard.path(),
            stamped.bytes.len() as u64,
            "application/pdf",
            &stamped.sha256,
        )
        .await?;

    Ok(Some(PreparedIssued {
        file_id,
        key,
        size: stamped.bytes.len() as u64,
        sha256: stamped.sha256,
        page_count: w_pages.or(Some(stamped.page_count)),
        at,
        cycle,
        working_file_id: wfid,
        verify_token,
        placement: stamped.placement,
        cached: stamped.cached,
    }))
}

/// `POST /drawings/api/revisions/{id}/approve-l1` (Technical Check) and `approve-l2` (Approval)
#[allow(clippy::too_many_arguments)]
pub async fn decide_approval(
    pool: &PgPool,
    storage: &DrawingsStorage,
    renderer: &RendererClient,
    public_origin: Option<&str>,
    compress_pdf: bool,
    actor: &DrawingActor<'_>,
    level: i32,
    revision_id: &str,
    raw: Value,
    idempotency_key: Option<&str>,
) -> Result<ReplayOutcome, AppError> {
    let perm = if level == 1 {
        "revision.approve_l1"
    } else {
        "revision.approve_l2"
    };
    if !can_draw(actor.role, perm) {
        return Err(AppError::forbidden(
            "Anda tidak dapat memutus tahap approval ini.",
            "NOT_ASSIGNEE",
        ));
    }
    let obj = as_strict_object(
        &raw,
        &["expectedVersion", "decision", "note", "attachmentIds"],
    )?;
    let expected_version = req_version(obj, "expectedVersion")?;
    let decision = obj
        .get("decision")
        .and_then(Value::as_str)
        .filter(|d| matches!(*d, "approve" | "reject"))
        .ok_or_else(|| AppError::bad_request_code("Keputusan tidak valid.", "VALIDATION"))?;
    let note = opt_trimmed_default(obj, "note", "Catatan", 1000)?;
    let attachment_ids = parse_uuid_array(
        obj,
        "attachmentIds",
        IMAGE_MAX_PER_ITEM,
        "Maksimal 10 gambar.",
    )?;
    let approve = decision == "approve";
    if !approve && note.is_empty() {
        return Err(AppError::bad_request_code(
            "Catatan penolakan wajib diisi.",
            "VALIDATION",
        ));
    }
    if approve && !attachment_ids.is_empty() {
        return Err(AppError::bad_request_code(
            "Lampiran hanya untuk penolakan.",
            "VALIDATION",
        ));
    }

    let key = validate_idempotency_key(idempotency_key)?;
    let payload = json!({
        "expectedVersion": expected_version,
        "decision": decision,
        "note": note,
        "attachmentIds": attachment_ids,
    });
    let action = format!("revision.approve_l{level}:{revision_id}");
    let hash = idempotency_hash(&action, &payload);
    if let Some(prev) = check_idempotency_replay(pool, actor.id, key, &action, &hash).await? {
        return Ok(prev);
    }

    let issued = if approve {
        prepare_issued(
            pool,
            storage,
            renderer,
            public_origin,
            compress_pdf,
            actor,
            level,
            revision_id,
        )
        .await?
    } else {
        None
    };

    let mut tx = pool.begin().await.map_err(db_err)?;
    let tx_res: Result<Value, Result<AppError, sqlx::Error>> = async {
        let (d, rev) = lock_revision(&mut tx, actor, revision_id, expected_version).await?;
        let plan = load_steps(&mut tx, &rev.id, true).await.map_err(Err)?;
        require_approver(
            actor,
            level,
            &d.owner_id,
            &rev.created_by_id,
            rev.submitted_by_id.as_deref(),
            rev.status,
            &plan,
        )
        .map_err(Ok)?;
        let final_step = plan.iter().find(|s| s.level == 2);
        let wf_action = match (level, approve) {
            (1, true) => WorkflowAction::L1Approve,
            (1, false) => WorkflowAction::L1Reject,
            (_, true) => WorkflowAction::L2Approve,
            (_, false) => WorkflowAction::L2Reject,
        };
        let to = next_status(rev.status, wf_action, final_step.is_some()).map_err(Ok)?;
        let completed = to == RevisionStatus::Completed;
        if completed {
            let valid_issued = issued.as_ref().is_some_and(|iss| {
                iss.cycle == rev.cycle && rev.working_file_id.as_deref() == Some(&iss.working_file_id)
            });
            if !valid_issued {
                return Err(Ok(AppError::conflict_code(
                    "Data revisi berubah saat stamp dibuat. Coba lagi.",
                    "VERSION_CONFLICT",
                )));
            }
        }

        let now = issued.as_ref().map(|i| i.at).unwrap_or_else(Utc::now);
        let action_id = Uuid::new_v4().to_string();
        sqlx::query(
            r#"
            INSERT INTO approval_actions (
                id, revision_id, drawing_id, cycle, level, decision, note,
                actor_id, actor_name, actor_role, reviewed_file_id, created_at
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
            "#,
        )
        .bind(&action_id)
        .bind(&rev.id)
        .bind(&d.id)
        .bind(rev.cycle)
        .bind(level)
        .bind(if approve { "approved" } else { "rejected" })
        .bind(&note)
        .bind(actor.id)
        .bind(actor.name)
        .bind(actor.role)
        .bind(rev.working_file_id.as_deref())
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(Err)?;

        attach_action_images(&mut tx, actor, &attachment_ids, &action_id, now).await?;

        let next_ver = d.version + 1;
        if completed {
            if let Some(ref iss) = issued {
                let issued_name = drawing_file_name(d.number.as_deref(), &rev.revision_no);
                sqlx::query(
                    r#"
                    INSERT INTO drawing_files (
                        id, kind, purpose, storage_key, original_name, mime, size, sha256,
                        page_count, status, owner_id, owner_name, parent_type, parent_id,
                        created_at, attached_at
                    )
                    VALUES ($1,'pdf','issued',$2,$3,'application/pdf',$4,$5,$6,'attached',$7,$8,'revision',$9,$10,$10)
                    "#,
                )
                .bind(&iss.file_id)
                .bind(&iss.key)
                .bind(&issued_name)
                .bind(iss.size as i64)
                .bind(&iss.sha256)
                .bind(iss.page_count)
                .bind(actor.id)
                .bind(actor.name)
                .bind(&rev.id)
                .bind(now)
                .execute(&mut *tx)
                .await
                .map_err(Err)?;

                sqlx::query(
                    r#"
                    UPDATE drawing_revisions
                    SET status = 'completed', completed_at = $2, issued_file_id = $3,
                        verify_token = $4, stamp_x = $5, stamp_y = $6, stamp_scale = $7,
                        updated_at = $2
                    WHERE id = $1
                    "#,
                )
                .bind(&rev.id)
                .bind(now)
                .bind(&iss.file_id)
                .bind(&iss.verify_token)
                .bind(iss.placement.x)
                .bind(iss.placement.y)
                .bind(&iss.placement.scale)
                .execute(&mut *tx)
                .await
                .map_err(Err)?;

                // Enqueue persistent preview warm unless drawings-renderer already cached it.
                if !iss.cached {
                    sqlx::query(
                        r#"
                        INSERT INTO preview_warm_jobs (sha256, storage_key, attempts, next_attempt_at, created_at)
                        VALUES ($1, $2, 0, NOW(), NOW())
                        ON CONFLICT (sha256) DO NOTHING
                        "#,
                    )
                    .bind(&iss.sha256)
                    .bind(&iss.key)
                    .execute(&mut *tx)
                    .await
                    .map_err(Err)?;
                }
            } else {
                sqlx::query(
                    "UPDATE drawing_revisions SET status = 'completed', completed_at = $2, updated_at = $2 WHERE id = $1",
                )
                .bind(&rev.id)
                .bind(now)
                .execute(&mut *tx)
                .await
                .map_err(Err)?;
            }

            // Mark previous Released Drawing as Obsolete in the same transaction.
            if let Some(ref prev_rel) = d.released_revision_id
                && prev_rel != &rev.id
            {
                sqlx::query(
                    "UPDATE drawing_revisions SET status = 'obsolete', obsolete_at = $2, updated_at = $2 WHERE id = $1 AND status = 'completed'",
                )
                .bind(prev_rel)
                .bind(now)
                .execute(&mut *tx)
                .await
                .map_err(Err)?;
            }

            sqlx::query(
                r#"
                UPDATE drawings
                SET work_status = 'completed', released_revision_id = $2, current_revision_id = $2,
                    released_at = $3, version = $4, updated_at = $3
                WHERE id = $1
                "#,
            )
            .bind(&d.id)
            .bind(&rev.id)
            .bind(now)
            .bind(next_ver)
            .execute(&mut *tx)
            .await
            .map_err(Err)?;
        } else {
            sqlx::query("UPDATE drawing_revisions SET status = $2, updated_at = $3 WHERE id = $1")
                .bind(&rev.id)
                .bind(to.as_str())
                .bind(now)
                .execute(&mut *tx)
                .await
                .map_err(Err)?;
            sqlx::query(
                "UPDATE drawings SET work_status = $2, version = $3, updated_at = $4 WHERE id = $1",
            )
            .bind(&d.id)
            .bind(to.as_str())
            .bind(next_ver)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(Err)?;
        }

        enqueue_outbox_batch(&mut tx, &[("drawing", &d.id, "upsert")])
            .await
            .map_err(Err)?;

        let mut audit_details = json!({
            "cycle": rev.cycle,
            "note": note,
            "attachments": attachment_ids.len(),
        });
        if completed
            && let Some(m) = audit_details.as_object_mut()
        {
            m.insert("completed".into(), json!(true));
            m.insert("issuedFileId".into(), json!(issued.as_ref().map(|i| &i.file_id)));
            m.insert("obsoleted".into(), json!(d.released_revision_id));
            m.insert("qrVerification".into(), json!(issued.is_some()));
        }
        write_audit(
            &mut tx,
            actor,
            &format!("revision.l{level}_{}", if approve { "approved" } else { "rejected" }),
            "revision",
            &rev.id,
            &audit_details,
            Some(&d.id),
            now,
        )
        .await
        .map_err(Err)?;

        let label = drawing_label(d.number.as_deref(), &rev.revision_no);
        if !approve {
            notify_rejected(
                &mut tx,
                actor,
                &d.id,
                &d.owner_id,
                &rev.id,
                rev.cycle,
                level,
                &note,
                &label,
                now,
            )
            .await
            .map_err(Err)?;
        }
        if to == RevisionStatus::WaitingApproval2
            && let Some(step2) = final_step
        {
            notify_assignee(
                &mut tx,
                actor,
                &d.id,
                d.title.as_deref(),
                rev.cycle,
                step2,
                &label,
                now,
            )
            .await
            .map_err(Err)?;
        }
        if completed {
            notify_tx(
                &mut tx,
                actor.id,
                &d.owner_id,
                "drawing.completed",
                &format!("{label} dirilis"),
                "Released Drawing terbit dan dapat dibuka semua role.",
                &format!("/drawings/library/{}", d.id),
                &format!("revision:{}:completed", rev.id),
                now,
            )
            .await
            .map_err(Err)?;
            if d.released_revision_id.is_none() {
                close_request_for_drawing(
                    &mut tx,
                    actor,
                    &d.id,
                    d.request_id.as_deref(),
                    d.number.as_deref(),
                    None,
                    now,
                )
                .await
                .map_err(Err)?;
            }
        }

        let body = json!({ "id": rev.id, "status": to.as_str(), "version": next_ver });
        insert_idempotency(&mut tx, actor.id, key, &hash, &action, &d.id, 200, &body, now)
            .await
            .map_err(Err)?;
        Ok(body)
    }
    .await;

    let res = finish_idempotent(pool, tx, tx_res, actor.id, key, &action, &hash, 200).await;
    if (res.is_err() || matches!(&res, Ok(o) if o.replayed))
        && let Some(ref iss) = issued
    {
        let _ = storage.delete(&iss.key).await;
    }
    res
}

/// `PATCH /drawings/api/revisions/{id}/approval-plan`
pub async fn update_approval_plan(
    pool: &PgPool,
    actor: &DrawingActor<'_>,
    revision_id: &str,
    raw: Value,
    directory: &[DirectoryPersonDto],
) -> Result<Value, AppError> {
    require_draw_permission(
        actor,
        "revision.reassign_approver",
        "Anda tidak dapat mengubah rencana persetujuan.",
    )?;
    let obj = as_strict_object(&raw, &["expectedVersion", "approverL1Id", "approverL2Id"])?;
    let expected_version = req_version(obj, "expectedVersion")?;
    let approver_l1 = opt_uuid(obj, "approverL1Id")?;
    let approver_l2 = opt_nullable_uuid(obj, "approverL2Id")?;
    if approver_l1.is_none() && approver_l2.is_none() {
        return Err(AppError::bad_request_code(
            "Tidak ada perubahan rencana persetujuan.",
            "VALIDATION",
        ));
    }

    let mut tx = pool.begin().await.map_err(db_err)?;
    let tx_res: Result<Value, Result<AppError, sqlx::Error>> = async {
        let (d, rev) = lock_revision(&mut tx, actor, revision_id, expected_version).await?;
        if !matches!(
            rev.status,
            RevisionStatus::WaitingApproval1 | RevisionStatus::WaitingApproval2
        ) {
            return Err(Ok(AppError::conflict_code(
                "Penugasan hanya dapat diubah selama revisi menunggu Technical Check atau Approval.",
                "INVALID_TRANSITION",
            )));
        }
        let makers = maker_ids(&d.owner_id, &rev.created_by_id, rev.submitted_by_id.as_deref());
        let now = Utc::now();
        let mut changes = Map::new();
        let plan = load_steps(&mut tx, &rev.id, true).await.map_err(Err)?;
        let label = drawing_label(d.number.as_deref(), &rev.revision_no);

        if let Some(ref l1_id) = approver_l1 {
            if rev.status != RevisionStatus::WaitingApproval1 {
                return Err(Ok(AppError::conflict_code(
                    "Engineer (Checker) tidak dapat diganti setelah Technical Check diputus.",
                    "INVALID_TRANSITION",
                )));
            }
            let person = require_candidate(directory, 1, l1_id, &makers).map_err(Ok)?;
            let prev = plan.iter().find(|s| s.level == 1);
            changes.insert(
                "l1".into(),
                json!({ "from": prev.map(|s| &s.assignee_name), "to": person.name }),
            );
            if prev.map(|s| s.assignee_id.as_str()) != Some(person.id.as_str()) {
                let step = upsert_step(&mut tx, actor, &rev.id, 1, person, now)
                    .await
                    .map_err(Err)?;
                notify_assignee(
                    &mut tx,
                    actor,
                    &d.id,
                    d.title.as_deref(),
                    rev.cycle,
                    &step,
                    &label,
                    now,
                )
                .await
                .map_err(Err)?;
            }
        }

        if let Some(ref l2_opt) = approver_l2 {
            match l2_opt {
                None => {
                    if rev.status == RevisionStatus::WaitingApproval2 {
                        return Err(Ok(AppError::conflict_code(
                            "Approver tidak dapat dikosongkan saat revisi menunggu Approval.",
                            "INVALID_TRANSITION",
                        )));
                    }
                    let prev = plan.iter().find(|s| s.level == 2);
                    changes.insert(
                        "l2".into(),
                        json!({ "from": prev.map(|s| &s.assignee_name), "to": Value::Null }),
                    );
                    sqlx::query(
                        "DELETE FROM revision_approval_steps WHERE revision_id = $1 AND level = 2",
                    )
                    .bind(&rev.id)
                    .execute(&mut *tx)
                    .await
                    .map_err(Err)?;
                }
                Some(l2_id) => {
                    let person = require_candidate(directory, 2, l2_id, &makers).map_err(Ok)?;
                    let prev = plan.iter().find(|s| s.level == 2);
                    changes.insert(
                        "l2".into(),
                        json!({ "from": prev.map(|s| &s.assignee_name), "to": person.name }),
                    );
                    if prev.map(|s| s.assignee_id.as_str()) != Some(person.id.as_str()) {
                        let step = upsert_step(&mut tx, actor, &rev.id, 2, person, now)
                            .await
                            .map_err(Err)?;
                        if rev.status == RevisionStatus::WaitingApproval2 {
                            notify_assignee(
                                &mut tx,
                                actor,
                                &d.id,
                                d.title.as_deref(),
                                rev.cycle,
                                &step,
                                &label,
                                now,
                            )
                            .await
                            .map_err(Err)?;
                        }
                    }
                }
            }
        }

        let next_ver = d.version + 1;
        sqlx::query("UPDATE drawings SET version = $2, updated_at = $3 WHERE id = $1")
            .bind(&d.id)
            .bind(next_ver)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(Err)?;
        enqueue_outbox_batch(&mut tx, &[("drawing", &d.id, "upsert")])
            .await
            .map_err(Err)?;
        write_audit(
            &mut tx,
            actor,
            "revision.approval_plan_changed",
            "revision",
            &rev.id,
            &Value::Object(changes),
            Some(&d.id),
            now,
        )
        .await
        .map_err(Err)?;
        Ok(json!({ "id": rev.id, "version": next_ver }))
    }
    .await;

    match tx_res {
        Ok(body) => {
            tx.commit().await.map_err(db_err)?;
            Ok(body)
        }
        Err(Ok(app_err)) => Err(app_err),
        Err(Err(sql_err)) => Err(db_err(sql_err)),
    }
}

/// `POST /drawings/api/drawings/{id}/revisions`
pub async fn create_revision(
    pool: &PgPool,
    actor: &DrawingActor<'_>,
    drawing_id: &str,
    raw: Value,
    idempotency_key: Option<&str>,
) -> Result<ReplayOutcome, AppError> {
    require_draw_permission(
        actor,
        "revision.create",
        "Anda tidak dapat membuat revisi baru.",
    )?;
    let obj = as_strict_object(&raw, &["expectedVersion", "revisionNo", "changeNote"])?;
    let expected_version = req_version(obj, "expectedVersion")?;
    let revision_no_opt = if obj.contains_key("revisionNo") {
        Some(req_revision_no(obj, "revisionNo")?)
    } else {
        None
    };
    let change_note = opt_trimmed_default(obj, "changeNote", "Catatan Revisi", 1000)?;
    let key = validate_idempotency_key(idempotency_key)?;
    let mut payload = json!({ "expectedVersion": expected_version, "changeNote": change_note });
    if let (Some(rn), Some(m)) = (&revision_no_opt, payload.as_object_mut()) {
        m.insert("revisionNo".into(), json!(rn));
    }
    let action = format!("revision.create:{drawing_id}");
    let hash = idempotency_hash(&action, &payload);
    if let Some(prev) = check_idempotency_replay(pool, actor.id, key, &action, &hash).await? {
        return Ok(prev);
    }

    let mut tx = pool.begin().await.map_err(db_err)?;
    let tx_res: Result<Value, Result<AppError, sqlx::Error>> = async {
        let d = lock_drawing(&mut tx, actor, drawing_id, Some(expected_version), false).await?;
        let allowed = match drawings_permission(actor.role, "revision.create") {
            PermValue::True => true,
            PermValue::Own => d.owner_id == actor.id,
            _ => false,
        };
        if !allowed {
            return Err(Ok(AppError::forbidden(
                "Hanya owner atau Admin yang dapat membuat revisi baru.",
                "FORBIDDEN",
            )));
        }
        if d.voided_at.is_some() {
            return Err(Ok(AppError::conflict_code(
                "Drawing sudah dibatalkan.",
                "INVALID_TRANSITION",
            )));
        }
        let Some(ref rel_id) = d.released_revision_id else {
            return Err(Ok(AppError::conflict_code(
                "Revisi baru hanya dibuat dari Released Drawing tanpa revisi aktif.",
                "INVALID_TRANSITION",
            )));
        };
        if d.current_revision_id.as_deref() != Some(rel_id.as_str()) {
            return Err(Ok(AppError::conflict_code(
                "Revisi baru hanya dibuat dari Released Drawing tanpa revisi aktif.",
                "INVALID_TRANSITION",
            )));
        }
        let rel_no: String =
            sqlx::query_scalar("SELECT revision_no FROM drawing_revisions WHERE id = $1 LIMIT 1")
                .bind(rel_id)
                .fetch_one(&mut *tx)
                .await
                .map_err(Err)?;
        let revision_no = revision_no_opt
            .clone()
            .unwrap_or_else(|| next_revision_no(&rel_no));
        let now = Utc::now();
        let rev_id = Uuid::new_v4().to_string();

        sqlx::query(
            r#"
            INSERT INTO drawing_revisions (
                id, drawing_id, revision_no, status, change_note,
                created_by_id, created_by_name, created_at, updated_at
            )
            VALUES ($1,$2,$3,'draft',$4,$5,$6,$7,$7)
            "#,
        )
        .bind(&rev_id)
        .bind(&d.id)
        .bind(&revision_no)
        .bind(&change_note)
        .bind(actor.id)
        .bind(actor.name)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(Err)?;

        let next_ver = d.version + 1;
        sqlx::query(
            "UPDATE drawings SET current_revision_id = $2, work_status = 'draft', version = $3, updated_at = $4 WHERE id = $1",
        )
        .bind(&d.id)
        .bind(&rev_id)
        .bind(next_ver)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(Err)?;
        enqueue_outbox_batch(&mut tx, &[("drawing", &d.id, "upsert")])
            .await
            .map_err(Err)?;
        write_audit(
            &mut tx,
            actor,
            "revision.created",
            "revision",
            &rev_id,
            &json!({ "revisionNo": revision_no, "from": rel_no }),
            Some(&d.id),
            now,
        )
        .await
        .map_err(Err)?;

        let body = json!({ "id": rev_id, "revisionNo": revision_no, "version": next_ver });
        insert_idempotency(&mut tx, actor.id, key, &hash, &action, &d.id, 201, &body, now)
            .await
            .map_err(Err)?;
        Ok(body)
    }
    .await;

    finish_idempotent(pool, tx, tx_res, actor.id, key, &action, &hash, 201).await
}

/// `POST /drawings/api/revisions/{id}/cancel`
pub async fn cancel_revision(
    pool: &PgPool,
    actor: &DrawingActor<'_>,
    revision_id: &str,
    raw: Value,
    idempotency_key: Option<&str>,
) -> Result<ReplayOutcome, AppError> {
    require_draw_permission(
        actor,
        "revision.cancel",
        "Anda tidak dapat membatalkan revisi.",
    )?;
    let obj = as_strict_object(&raw, &["expectedVersion", "reason"])?;
    let expected_version = req_version(obj, "expectedVersion")?;
    let reason = req_trimmed(obj, "reason", "Alasan", 1, 500)?;
    let key = validate_idempotency_key(idempotency_key)?;
    let payload = json!({ "expectedVersion": expected_version, "reason": reason });
    let action = format!("revision.cancel:{revision_id}");
    let hash = idempotency_hash(&action, &payload);
    if let Some(prev) = check_idempotency_replay(pool, actor.id, key, &action, &hash).await? {
        return Ok(prev);
    }

    let mut tx = pool.begin().await.map_err(db_err)?;
    let tx_res: Result<Value, Result<AppError, sqlx::Error>> = async {
        let (d, rev) = lock_revision(&mut tx, actor, revision_id, expected_version).await?;
        let allowed = match drawings_permission(actor.role, "revision.cancel") {
            PermValue::True => true,
            PermValue::Own => d.owner_id == actor.id,
            _ => false,
        };
        if !allowed {
            return Err(Ok(AppError::forbidden(
                "Hanya owner atau Admin yang dapat membatalkan revisi.",
                "FORBIDDEN",
            )));
        }
        let Some(ref rel_id) = d.released_revision_id else {
            return Err(Ok(AppError::conflict_code(
                "Hanya revisi lanjutan dari Released Drawing yang dapat dibatalkan. Gunakan void untuk drawing.",
                "INVALID_TRANSITION",
            )));
        };
        if rel_id == &rev.id {
            return Err(Ok(AppError::conflict_code(
                "Hanya revisi lanjutan dari Released Drawing yang dapat dibatalkan. Gunakan void untuk drawing.",
                "INVALID_TRANSITION",
            )));
        }
        next_status(rev.status, WorkflowAction::Cancel, false).map_err(Ok)?;

        let now = Utc::now();
        sqlx::query(
            r#"
            UPDATE drawing_revisions
            SET status = 'cancelled', cancelled_at = $2, cancel_reason = $3,
                cancelled_by_id = $4, cancelled_by_name = $5, updated_at = $2
            WHERE id = $1
            "#,
        )
        .bind(&rev.id)
        .bind(now)
        .bind(&reason)
        .bind(actor.id)
        .bind(actor.name)
        .execute(&mut *tx)
        .await
        .map_err(Err)?;

        sqlx::query("DELETE FROM revision_approval_steps WHERE revision_id = $1")
            .bind(&rev.id)
            .execute(&mut *tx)
            .await
            .map_err(Err)?;

        let next_ver = d.version + 1;
        sqlx::query(
            "UPDATE drawings SET current_revision_id = $2, work_status = 'completed', version = $3, updated_at = $4 WHERE id = $1",
        )
        .bind(&d.id)
        .bind(rel_id)
        .bind(next_ver)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(Err)?;
        enqueue_outbox_batch(&mut tx, &[("drawing", &d.id, "upsert")])
            .await
            .map_err(Err)?;
        write_audit(
            &mut tx,
            actor,
            "revision.cancelled",
            "revision",
            &rev.id,
            &json!({ "reason": reason, "revisionNo": rev.revision_no }),
            Some(&d.id),
            now,
        )
        .await
        .map_err(Err)?;

        let body = json!({ "id": rev.id, "status": "cancelled", "version": next_ver });
        insert_idempotency(&mut tx, actor.id, key, &hash, &action, &d.id, 200, &body, now)
            .await
            .map_err(Err)?;
        Ok(body)
    }
    .await;

    finish_idempotent(pool, tx, tx_res, actor.id, key, &action, &hash, 200).await
}

/// `GET /drawings/api/{uploads|revisions}/{id}/stamp-slot`
#[allow(clippy::too_many_arguments)]
pub async fn suggest_stamp_placement_for_file(
    pool: &PgPool,
    storage: &DrawingsStorage,
    renderer: &RendererClient,
    actor: &DrawingActor<'_>,
    kind: &str,
    id: &str,
    scale: &str,
    search: bool,
) -> Result<StampSlotSuggestionDto, AppError> {
    if !matches!(scale, "sm" | "md" | "lg") {
        return Err(AppError::bad_request_code(
            "Ukuran stamp tidak valid.",
            "VALIDATION",
        ));
    }
    let file = if kind == "upload" {
        staged_file_for_owner(pool, actor.id, id).await?
    } else {
        revision_file(pool, actor.id, actor.name, actor.role, id, "view", false)
            .await?
            .0
    };
    if file.kind != "pdf" {
        return Err(AppError::not_found("PDF tidak ditemukan."));
    }
    let fref = file.as_renderer_ref();
    let visual = renderer
        .fetch_page1_visual_size(&fref, storage)
        .await
        .map_err(|_| {
            AppError::unavailable(
                "Layanan pratinjau drawing tidak tersedia.",
                "RENDERER_UNAVAILABLE",
            )
        })?;
    Ok(renderer
        .resolve_stamp_placement(&fref, storage, &visual, scale, search)
        .await)
}
