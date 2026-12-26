//! Transactional Drawing Control writes for Drawings, Legacy Uploads, Drawing Requests,
//! Master Disciplines, and Notifications matching `packages/drawings-core/src/{drawings,requests,masters,notifications}.ts`.
use std::collections::HashSet;

use chrono::{DateTime, Datelike, Utc};
use plant_common::errors::AppError;
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use crate::models::{
    DirectoryPersonDto, DrawingUpdateResultDto, MasterItemDto, NotificationReadResultDto,
    StampPlacementDto,
};
use crate::reads::{can_draw, can_see_request, is_uuid, wib_offset};
use crate::storage::DrawingsStorage;
use crate::workflow::{
    DrawingActor, IMAGE_MAX_PER_ITEM, ReplayOutcome, RevisionStatus, as_strict_object,
    can_correct_drawing, can_edit_drawing, can_void_drawing, check_idempotency_replay,
    clean_other_hacs, db_err, enqueue_outbox_batch, idempotency_hash, insert_idempotency,
    is_unique_violation, lock_drawing, map_drawing_conflict, notify_tx,
    opt_nullable_stamp_placement, opt_nullable_uuid, opt_trimmed_default, opt_trimmed_present,
    opt_uuid, parse_other_hacs, parse_uuid_array, req_hac, req_revision_no, req_trimmed, req_uuid,
    req_version, require_active_discipline, require_draw_permission, validate_idempotency_key,
    write_audit,
};

async fn replace_other_hacs(
    conn: &mut PgConnection,
    drawing_id: &str,
    list: &[String],
) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM drawing_hacs WHERE drawing_id = $1")
        .bind(drawing_id)
        .execute(&mut *conn)
        .await?;
    if !list.is_empty() {
        let drawing_ids: Vec<&str> = vec![drawing_id; list.len()];
        let positions: Vec<i32> = (0..list.len()).map(|i| i as i32).collect();
        sqlx::query(
            "INSERT INTO drawing_hacs (drawing_id, hac, position) SELECT * FROM UNNEST($1::text[], $2::text[], $3::int[])",
        )
        .bind(&drawing_ids)
        .bind(list)
        .bind(&positions)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

async fn attach_working_file(
    conn: &mut PgConnection,
    actor: &DrawingActor<'_>,
    file_id: &str,
    revision_id: &str,
    now: DateTime<Utc>,
) -> Result<(), Result<AppError, sqlx::Error>> {
    let row =
        sqlx::query("SELECT owner_id, status, kind FROM drawing_files WHERE id = $1 FOR UPDATE")
            .bind(file_id)
            .fetch_optional(&mut *conn)
            .await
            .map_err(Err)?;

    let valid = match row {
        Some(r) => {
            let owner_id: String = r.try_get("owner_id").map_err(Err)?;
            let status: String = r.try_get("status").map_err(Err)?;
            let kind: String = r.try_get("kind").map_err(Err)?;
            owner_id == actor.id && status == "staged" && kind == "pdf"
        }
        None => false,
    };
    if !valid {
        return Err(Ok(AppError::bad_request_code(
            "File PDF tidak ditemukan atau sudah dipakai. Unggah ulang file lalu coba lagi.",
            "FILE_INVALID",
        )));
    }
    sqlx::query(
        r#"
        UPDATE drawing_files
        SET status = 'attached', purpose = 'working', parent_type = 'revision',
            parent_id = $2, attached_at = $3
        WHERE id = $1
        "#,
    )
    .bind(file_id)
    .bind(revision_id)
    .bind(now)
    .execute(&mut *conn)
    .await
    .map_err(Err)?;
    Ok(())
}

fn stamp_cols(p: Option<&StampPlacementDto>) -> (Option<f64>, Option<f64>, Option<&str>) {
    match p {
        Some(s) => (Some(s.x), Some(s.y), Some(s.scale.as_str())),
        None => (None, None, None),
    }
}

/// `POST /drawings/api/drawings`
pub async fn create_drawing(
    pool: &PgPool,
    actor: &DrawingActor<'_>,
    raw: Value,
    idempotency_key: Option<&str>,
) -> Result<ReplayOutcome, AppError> {
    require_draw_permission(actor, "drawing.create", "Anda tidak dapat membuat drawing.")?;
    let obj = as_strict_object(
        &raw,
        &[
            "number",
            "title",
            "hac",
            "otherHacs",
            "disciplineId",
            "description",
            "revisionNo",
            "changeNote",
            "fileId",
            "stampPlacement",
        ],
    )?;
    let number = req_trimmed(obj, "number", "Drawing No.", 1, 100)?;
    let title = req_trimmed(obj, "title", "Drawing Title", 1, 255)?;
    let hac = req_hac(obj, "hac")?;
    let other_hacs = parse_other_hacs(obj, "otherHacs")?.unwrap_or_default();
    let discipline_id = opt_nullable_uuid(obj, "disciplineId")?.flatten();
    let description = opt_trimmed_default(obj, "description", "Deskripsi", 2000)?;
    let revision_no = if obj.contains_key("revisionNo") {
        req_revision_no(obj, "revisionNo")?
    } else {
        "0".to_string()
    };
    let change_note = opt_trimmed_default(obj, "changeNote", "Catatan Revisi", 1000)?;
    let file_id = opt_nullable_uuid(obj, "fileId")?.flatten();
    let stamp_placement = opt_nullable_stamp_placement(obj, "stampPlacement")?.flatten();

    let key = validate_idempotency_key(idempotency_key)?;
    let mut payload = json!({
        "number": number,
        "title": title,
        "hac": hac,
        "otherHacs": other_hacs,
        "description": description,
        "revisionNo": revision_no,
        "changeNote": change_note,
    });
    if let Some(m) = payload.as_object_mut() {
        if let Some(ref did) = discipline_id {
            m.insert("disciplineId".into(), json!(did));
        }
        if let Some(ref fid) = file_id {
            m.insert("fileId".into(), json!(fid));
        }
        if let Some(ref sp) = stamp_placement {
            m.insert("stampPlacement".into(), json!(sp));
        }
    }
    let action = "drawing.create";
    let hash = idempotency_hash(action, &payload);
    if let Some(prev) = check_idempotency_replay(pool, actor.id, key, action, &hash).await? {
        return Ok(prev);
    }

    let mut tx = pool.begin().await.map_err(db_err)?;
    let tx_res: Result<(Value, String), Result<AppError, sqlx::Error>> = async {
        if let Some(ref did) = discipline_id {
            require_active_discipline(&mut tx, did).await?;
        }
        let id = Uuid::new_v4().to_string();
        let revision_id = Uuid::new_v4().to_string();
        let now = Utc::now();
        let clean_others = clean_other_hacs(&hac, &other_hacs);
        let eff_stamp = if file_id.is_some() {
            stamp_placement.as_ref()
        } else {
            None
        };
        let (sx, sy, ss) = stamp_cols(eff_stamp);

        sqlx::query(
            r#"
            INSERT INTO drawings (
                id, number, title, hac, discipline_id, description,
                owner_id, owner_name, uploader_id, uploader_name,
                source, current_revision_id, work_status, created_at, updated_at
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$7,$8,'standard',$9,'draft',$10,$10)
            "#,
        )
        .bind(&id)
        .bind(&number)
        .bind(&title)
        .bind(&hac)
        .bind(discipline_id.as_deref())
        .bind(&description)
        .bind(actor.id)
        .bind(actor.name)
        .bind(&revision_id)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(Err)?;

        replace_other_hacs(&mut tx, &id, &clean_others)
            .await
            .map_err(Err)?;

        sqlx::query(
            r#"
            INSERT INTO drawing_revisions (
                id, drawing_id, revision_no, status, change_note,
                stamp_x, stamp_y, stamp_scale, created_by_id, created_by_name,
                created_at, updated_at
            )
            VALUES ($1,$2,$3,'draft',$4,$5,$6,$7,$8,$9,$10,$10)
            "#,
        )
        .bind(&revision_id)
        .bind(&id)
        .bind(&revision_no)
        .bind(&change_note)
        .bind(sx)
        .bind(sy)
        .bind(ss)
        .bind(actor.id)
        .bind(actor.name)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(Err)?;

        if let Some(ref fid) = file_id {
            attach_working_file(&mut tx, actor, fid, &revision_id, now).await?;
            sqlx::query("UPDATE drawing_revisions SET working_file_id = $2 WHERE id = $1")
                .bind(&revision_id)
                .bind(fid)
                .execute(&mut *tx)
                .await
                .map_err(Err)?;
        }

        enqueue_outbox_batch(&mut tx, &[("drawing", &id, "upsert")])
            .await
            .map_err(Err)?;

        let mut audit_details = payload.clone();
        if let Some(m) = audit_details.as_object_mut() {
            m.insert("revisionId".into(), json!(revision_id));
        }
        write_audit(
            &mut tx,
            actor,
            "drawing.created",
            "drawing",
            &id,
            &audit_details,
            Some(&id),
            now,
        )
        .await
        .map_err(Err)?;

        let body = json!({ "id": id, "revisionId": revision_id });
        insert_idempotency(&mut tx, actor.id, key, &hash, action, &id, 201, &body, now)
            .await
            .map_err(Err)?;
        Ok((body, id))
    }
    .await;

    match tx_res {
        Ok((body, _)) => {
            if let Err(err) = tx.commit().await {
                if is_unique_violation(&err)
                    && let Some(prev) =
                        check_idempotency_replay(pool, actor.id, key, action, &hash).await?
                {
                    return Ok(prev);
                }
                return Err(map_drawing_conflict(err));
            }
            Ok(ReplayOutcome {
                status: 201,
                body,
                replayed: false,
            })
        }
        Err(Ok(app_err)) => Err(app_err),
        Err(Err(sql_err)) => {
            drop(tx);
            if is_unique_violation(&sql_err)
                && let Some(prev) =
                    check_idempotency_replay(pool, actor.id, key, action, &hash).await?
            {
                return Ok(prev);
            }
            Err(map_drawing_conflict(sql_err))
        }
    }
}

/// `POST /drawings/api/drawings/legacy`
pub async fn create_legacy_drawing(
    pool: &PgPool,
    actor: &DrawingActor<'_>,
    raw: Value,
    idempotency_key: Option<&str>,
    directory: &[DirectoryPersonDto],
) -> Result<ReplayOutcome, AppError> {
    require_draw_permission(
        actor,
        "drawing.legacy_upload",
        "Anda tidak dapat mengunggah Legacy Drawing.",
    )?;
    let obj = as_strict_object(
        &raw,
        &[
            "number",
            "title",
            "hac",
            "otherHacs",
            "disciplineId",
            "description",
            "revisionNo",
            "ownerId",
            "legacyNote",
            "fileId",
        ],
    )?;
    let number = req_trimmed(obj, "number", "Drawing No.", 1, 100)?;
    let title = req_trimmed(obj, "title", "Drawing Title", 1, 255)?;
    let hac = req_hac(obj, "hac")?;
    let other_hacs = parse_other_hacs(obj, "otherHacs")?.unwrap_or_default();
    let discipline_id = req_uuid(obj, "disciplineId")?;
    let description = opt_trimmed_default(obj, "description", "Deskripsi", 2000)?;
    let revision_no = req_revision_no(obj, "revisionNo")?;
    let owner_id = req_uuid(obj, "ownerId")?;
    let legacy_note = req_trimmed(obj, "legacyNote", "Catatan Legacy", 1, 1000)?;
    let file_id = req_uuid(obj, "fileId")?;

    let owner_name = if owner_id == actor.id {
        actor.name.to_string()
    } else {
        directory
            .iter()
            .find(|p| p.id == owner_id && p.role == "drafter")
            .map(|p| p.name.clone())
            .ok_or_else(|| {
                AppError::bad_request_code(
                    "Drawn by harus Drafter aktif atau Anda sendiri.",
                    "VALIDATION",
                )
            })?
    };

    let key = validate_idempotency_key(idempotency_key)?;
    let payload = json!({
        "number": number,
        "title": title,
        "hac": hac,
        "otherHacs": other_hacs,
        "disciplineId": discipline_id,
        "description": description,
        "revisionNo": revision_no,
        "ownerId": owner_id,
        "legacyNote": legacy_note,
        "fileId": file_id,
    });
    let action = "drawing.legacy";
    let hash = idempotency_hash(action, &payload);
    if let Some(prev) = check_idempotency_replay(pool, actor.id, key, action, &hash).await? {
        return Ok(prev);
    }

    let mut tx = pool.begin().await.map_err(db_err)?;
    let tx_res: Result<Value, Result<AppError, sqlx::Error>> = async {
        require_active_discipline(&mut tx, &discipline_id).await?;
        let id = Uuid::new_v4().to_string();
        let revision_id = Uuid::new_v4().to_string();
        let now = Utc::now();
        let clean_others = clean_other_hacs(&hac, &other_hacs);

        sqlx::query(
            r#"
            INSERT INTO drawings (
                id, number, title, hac, discipline_id, description,
                owner_id, owner_name, uploader_id, uploader_name,
                source, legacy_note, current_revision_id, released_revision_id,
                work_status, released_at, created_at, updated_at
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'legacy',$11,$12,$12,'completed',$13,$13,$13)
            "#,
        )
        .bind(&id)
        .bind(&number)
        .bind(&title)
        .bind(&hac)
        .bind(&discipline_id)
        .bind(&description)
        .bind(&owner_id)
        .bind(&owner_name)
        .bind(actor.id)
        .bind(actor.name)
        .bind(&legacy_note)
        .bind(&revision_id)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(Err)?;

        replace_other_hacs(&mut tx, &id, &clean_others)
            .await
            .map_err(Err)?;

        sqlx::query(
            r#"
            INSERT INTO drawing_revisions (
                id, drawing_id, revision_no, status, change_note,
                created_by_id, created_by_name, completed_at, created_at, updated_at
            )
            VALUES ($1,$2,$3,'completed','',$4,$5,$6,$6,$6)
            "#,
        )
        .bind(&revision_id)
        .bind(&id)
        .bind(&revision_no)
        .bind(actor.id)
        .bind(actor.name)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(Err)?;

        attach_working_file(&mut tx, actor, &file_id, &revision_id, now).await?;
        sqlx::query("UPDATE drawing_revisions SET working_file_id = $2 WHERE id = $1")
            .bind(&revision_id)
            .bind(&file_id)
            .execute(&mut *tx)
            .await
            .map_err(Err)?;

        enqueue_outbox_batch(&mut tx, &[("drawing", &id, "upsert")])
            .await
            .map_err(Err)?;

        let mut audit_details = payload.clone();
        if let Some(m) = audit_details.as_object_mut() {
            m.insert("ownerName".into(), json!(owner_name));
            m.insert("revisionId".into(), json!(revision_id));
        }
        write_audit(
            &mut tx,
            actor,
            "drawing.legacy_uploaded",
            "drawing",
            &id,
            &audit_details,
            Some(&id),
            now,
        )
        .await
        .map_err(Err)?;

        let body = json!({ "id": id, "revisionId": revision_id });
        insert_idempotency(&mut tx, actor.id, key, &hash, action, &id, 201, &body, now)
            .await
            .map_err(Err)?;
        Ok(body)
    }
    .await;

    match tx_res {
        Ok(body) => {
            if let Err(err) = tx.commit().await {
                if is_unique_violation(&err)
                    && let Some(prev) =
                        check_idempotency_replay(pool, actor.id, key, action, &hash).await?
                {
                    return Ok(prev);
                }
                return Err(map_drawing_conflict(err));
            }
            Ok(ReplayOutcome {
                status: 201,
                body,
                replayed: false,
            })
        }
        Err(Ok(app_err)) => Err(app_err),
        Err(Err(sql_err)) => {
            drop(tx);
            if is_unique_violation(&sql_err)
                && let Some(prev) =
                    check_idempotency_replay(pool, actor.id, key, action, &hash).await?
            {
                return Ok(prev);
            }
            Err(map_drawing_conflict(sql_err))
        }
    }
}

/// `PATCH /drawings/api/drawings/{id}`
pub async fn update_drawing(
    pool: &PgPool,
    storage: &DrawingsStorage,
    actor: &DrawingActor<'_>,
    drawing_id: &str,
    raw: Value,
) -> Result<DrawingUpdateResultDto, AppError> {
    require_draw_permission(actor, "read", "Akses Drawing Control belum diberikan.")?;
    let obj = as_strict_object(
        &raw,
        &[
            "expectedVersion",
            "number",
            "title",
            "hac",
            "otherHacs",
            "disciplineId",
            "description",
            "revisionNo",
            "changeNote",
            "fileId",
            "stampPlacement",
            "reason",
        ],
    )?;
    let expected_version = req_version(obj, "expectedVersion")?;
    let number = opt_trimmed_present(obj, "number", "Drawing No.", 1, 100)?;
    let title = opt_trimmed_present(obj, "title", "Drawing Title", 1, 255)?;
    let hac = if obj.contains_key("hac") {
        Some(req_hac(obj, "hac")?)
    } else {
        None
    };
    let other_hacs = parse_other_hacs(obj, "otherHacs")?;
    let discipline_id = opt_nullable_uuid(obj, "disciplineId")?;
    let description = opt_trimmed_present(obj, "description", "Deskripsi", 0, 2000)?;
    let revision_no = if obj.contains_key("revisionNo") {
        Some(req_revision_no(obj, "revisionNo")?)
    } else {
        None
    };
    let change_note = opt_trimmed_present(obj, "changeNote", "Catatan Revisi", 0, 1000)?;
    let file_id = opt_uuid(obj, "fileId")?;
    let stamp_placement = opt_nullable_stamp_placement(obj, "stampPlacement")?;
    let reason = opt_trimmed_present(obj, "reason", "Alasan koreksi", 1, 500)?;

    let touches_metadata = number.is_some()
        || title.is_some()
        || hac.is_some()
        || other_hacs.is_some()
        || discipline_id.is_some()
        || description.is_some();
    let touches_revision = revision_no.is_some()
        || change_note.is_some()
        || file_id.is_some()
        || stamp_placement.is_some();
    if !touches_metadata && !touches_revision {
        return Err(AppError::bad_request_code(
            "Tidak ada perubahan.",
            "VALIDATION",
        ));
    }

    let mut orphan_storage_key: Option<String> = None;
    let mut tx = pool.begin().await.map_err(db_err)?;
    let tx_res: Result<DrawingUpdateResultDto, Result<AppError, sqlx::Error>> = async {
        let d = lock_drawing(&mut tx, actor, drawing_id, Some(expected_version), false).await?;
        if d.voided_at.is_some() {
            return Err(Ok(AppError::conflict_code(
                "Drawing sudah dibatalkan.",
                "INVALID_TRANSITION",
            )));
        }

        let rev_row = if let Some(ref cur_id) = d.current_revision_id {
            sqlx::query(
                r#"
                SELECT id, revision_no, status, change_note, working_file_id, submitted_at,
                       stamp_x, stamp_y, stamp_scale
                FROM drawing_revisions
                WHERE id = $1
                FOR UPDATE
                "#,
            )
            .bind(cur_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(Err)?
        } else {
            None
        };

        let rev_id: Option<String> = rev_row.as_ref().map(|r| r.try_get("id")).transpose().map_err(Err)?;
        let rev_status: Option<String> = rev_row.as_ref().map(|r| r.try_get("status")).transpose().map_err(Err)?;
        let rev_no: Option<String> = rev_row.as_ref().map(|r| r.try_get("revision_no")).transpose().map_err(Err)?;
        let rev_note: Option<String> = rev_row.as_ref().map(|r| r.try_get("change_note")).transpose().map_err(Err)?;
        let rev_working_file: Option<String> = rev_row
            .as_ref()
            .and_then(|r| r.try_get::<Option<String>, _>("working_file_id").ok())
            .flatten();
        let rev_submitted_at: Option<DateTime<Utc>> = rev_row
            .as_ref()
            .and_then(|r| r.try_get::<Option<DateTime<Utc>>, _>("submitted_at").ok())
            .flatten();
        let rev_stamp = rev_row.as_ref().and_then(|r| {
            let x: Option<f64> = r.try_get("stamp_x").ok()?;
            let y: Option<f64> = r.try_get("stamp_y").ok()?;
            let s: Option<String> = r.try_get("stamp_scale").ok()?;
            match (x, y, s) {
                (Some(x), Some(y), Some(scale)) if matches!(scale.as_str(), "sm" | "md" | "lg") => {
                    Some(StampPlacementDto { x, y, scale })
                }
                _ => None,
            }
        });

        let released = d.released_revision_id.is_some();
        let correction = released && touches_metadata;
        let can_edit = can_edit_drawing(actor, &d.owner_id, false, rev_status.as_deref());
        let can_correct = can_correct_drawing(actor, false, released);

        if correction {
            if !can_correct {
                return Err(Ok(AppError::forbidden(
                    "Metadata Released Drawing hanya dapat dikoreksi Admin.",
                    "FORBIDDEN",
                )));
            }
            if reason.is_none() {
                return Err(Ok(AppError::bad_request_code(
                    "Alasan koreksi wajib diisi.",
                    "VALIDATION",
                )));
            }
        } else if touches_metadata && !can_edit {
            return Err(Ok(AppError::forbidden(
                "Anda tidak dapat mengedit drawing ini.",
                "FORBIDDEN",
            )));
        }

        if touches_revision {
            let rev_editable = rev_id.is_some()
                && rev_id.as_deref() != d.released_revision_id.as_deref()
                && rev_status
                    .as_deref()
                    .and_then(RevisionStatus::parse)
                    .is_some_and(RevisionStatus::is_editable);
            if !rev_editable {
                return Err(Ok(AppError::conflict_code(
                    "Revisi ini tidak dapat diedit.",
                    "INVALID_TRANSITION",
                )));
            }
            if !can_edit {
                return Err(Ok(AppError::forbidden(
                    "Anda tidak dapat mengedit revisi ini.",
                    "FORBIDDEN",
                )));
            }
        }

        if let Some(Some(ref new_disc)) = discipline_id
            && d.discipline_id.as_deref() != Some(new_disc.as_str())
        {
            require_active_discipline(&mut tx, new_disc).await?;
        }

        let now = Utc::now();
        let mut before = Map::new();
        let mut after = Map::new();

        let mut next_number = d.number.clone();
        if let Some(ref v) = number
            && d.number.as_deref() != Some(v.as_str())
        {
            before.insert("number".into(), json!(d.number));
            after.insert("number".into(), json!(v));
            next_number = Some(v.clone());
        }
        let mut next_title = d.title.clone();
        if let Some(ref v) = title
            && d.title.as_deref() != Some(v.as_str())
        {
            before.insert("title".into(), json!(d.title));
            after.insert("title".into(), json!(v));
            next_title = Some(v.clone());
        }
        let mut next_hac = d.hac.clone();
        if let Some(ref v) = hac
            && d.hac != *v
        {
            before.insert("hac".into(), json!(d.hac));
            after.insert("hac".into(), json!(v));
            next_hac = v.clone();
        }
        let mut next_disc = d.discipline_id.clone();
        if let Some(ref v) = discipline_id
            && d.discipline_id != *v
        {
            before.insert("disciplineId".into(), json!(d.discipline_id));
            after.insert("disciplineId".into(), json!(v));
            next_disc = v.clone();
        }
        let mut next_desc = d.description.clone();
        if let Some(ref v) = description
            && d.description != *v
        {
            before.insert("description".into(), json!(d.description));
            after.insert("description".into(), json!(v));
            next_desc = v.clone();
        }

        let current_others: Vec<String> = sqlx::query_scalar(
            "SELECT hac FROM drawing_hacs WHERE drawing_id = $1 ORDER BY position ASC",
        )
        .bind(&d.id)
        .fetch_all(&mut *tx)
        .await
        .map_err(Err)?;
        let next_others = clean_other_hacs(
            &next_hac,
            other_hacs.as_deref().unwrap_or(&current_others),
        );
        let others_changed = next_others != current_others;
        if others_changed {
            before.insert("otherHacs".into(), json!(current_others));
            after.insert("otherHacs".into(), json!(next_others));
        }

        let mut rev_changed = false;
        let mut next_rev_no = rev_no.clone().unwrap_or_default();
        let mut next_rev_note = rev_note.clone().unwrap_or_default();
        let mut next_working_file = rev_working_file.clone();
        let mut next_stamp = rev_stamp.clone();
        let mut file_replaced = false;

        if let Some(ref rid) = rev_id {
            if let Some(ref v) = revision_no
                && next_rev_no != *v
            {
                before.insert("revisionNo".into(), json!(next_rev_no));
                after.insert("revisionNo".into(), json!(v));
                next_rev_no = v.clone();
                rev_changed = true;
            }
            if let Some(ref v) = change_note
                && next_rev_note != *v
            {
                before.insert("changeNote".into(), json!(next_rev_note));
                after.insert("changeNote".into(), json!(v));
                next_rev_note = v.clone();
                rev_changed = true;
            }
            if let Some(ref fid) = file_id
                && rev_working_file.as_deref() != Some(fid.as_str())
            {
                attach_working_file(&mut tx, actor, fid, rid, now).await?;
                before.insert("fileId".into(), json!(rev_working_file));
                after.insert("fileId".into(), json!(fid));
                next_working_file = Some(fid.clone());
                file_replaced = true;
                rev_changed = true;

                // Draft file replaced before ever being submitted is cleaned up.
                if let Some(ref old_fid) = rev_working_file
                    && rev_submitted_at.is_none()
                {
                    let old_row = sqlx::query(
                        "SELECT id, storage_key FROM drawing_files WHERE id = $1 FOR UPDATE",
                    )
                    .bind(old_fid)
                    .fetch_optional(&mut *tx)
                    .await
                    .map_err(Err)?;
                    if let Some(orow) = old_row {
                        let old_id: String = orow.try_get("id").map_err(Err)?;
                        let old_key: String = orow.try_get("storage_key").map_err(Err)?;
                        sqlx::query(
                            "UPDATE drawing_files SET status = 'orphaned', orphaned_at = $2,
                             storage_cleanup_due_at = $2 WHERE id = $1",
                        )
                        .bind(&old_id)
                        .bind(now)
                        .execute(&mut *tx)
                        .await
                        .map_err(Err)?;
                        orphan_storage_key = Some(old_key);
                    }
                }
            }
            if stamp_placement.is_some() || file_replaced {
                let desired = stamp_placement.flatten();
                if desired.is_some() && next_working_file.is_none() {
                    return Err(Ok(AppError::bad_request_code(
                        "Unggah PDF sebelum mengatur posisi stamp.",
                        "FILE_REQUIRED",
                    )));
                }
                let same = match (&rev_stamp, &desired) {
                    (None, None) => true,
                    (Some(a), Some(b)) => a.x == b.x && a.y == b.y && a.scale == b.scale,
                    _ => false,
                };
                if !same {
                    before.insert("stampPlacement".into(), json!(rev_stamp));
                    after.insert("stampPlacement".into(), json!(desired));
                    next_stamp = desired;
                    rev_changed = true;
                }
            }
        }

        if after.is_empty() {
            return Ok(DrawingUpdateResultDto {
                id: d.id,
                version: d.version,
                changed: false,
            });
        }

        if let Some(ref rid) = rev_id
            && rev_changed
        {
            let (sx, sy, ss) = stamp_cols(next_stamp.as_ref());
            sqlx::query(
                r#"
                UPDATE drawing_revisions
                SET revision_no = $2, change_note = $3, working_file_id = $4,
                    stamp_x = $5, stamp_y = $6, stamp_scale = $7, updated_at = $8
                WHERE id = $1
                "#,
            )
            .bind(rid)
            .bind(&next_rev_no)
            .bind(&next_rev_note)
            .bind(next_working_file.as_deref())
            .bind(sx)
            .bind(sy)
            .bind(ss)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(Err)?;
        }

        let next_ver = d.version + 1;
        sqlx::query(
            r#"
            UPDATE drawings
            SET number = $2, title = $3, hac = $4, discipline_id = $5, description = $6,
                version = $7, updated_at = $8
            WHERE id = $1
            "#,
        )
        .bind(&d.id)
        .bind(next_number.as_deref())
        .bind(next_title.as_deref())
        .bind(&next_hac)
        .bind(next_disc.as_deref())
        .bind(&next_desc)
        .bind(next_ver)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(Err)?;

        if others_changed {
            replace_other_hacs(&mut tx, &d.id, &next_others)
                .await
                .map_err(Err)?;
        }
        enqueue_outbox_batch(&mut tx, &[("drawing", &d.id, "upsert")])
            .await
            .map_err(Err)?;

        let mut details = json!({
            "before": Value::Object(before),
            "after": Value::Object(after),
            "revisionId": rev_id,
        });
        if correction
            && let (Some(r), Some(m)) = (&reason, details.as_object_mut())
        {
            m.insert("reason".into(), json!(r));
        }
        write_audit(
            &mut tx,
            actor,
            if correction {
                "drawing.corrected"
            } else {
                "drawing.updated"
            },
            "drawing",
            &d.id,
            &details,
            Some(&d.id),
            now,
        )
        .await
        .map_err(Err)?;

        Ok(DrawingUpdateResultDto {
            id: d.id,
            version: next_ver,
            changed: true,
        })
    }
    .await;

    match tx_res {
        Ok(res) => {
            tx.commit().await.map_err(map_drawing_conflict)?;
            if let Some(key) = orphan_storage_key {
                let _ = storage.delete(&key).await;
            }
            Ok(res)
        }
        Err(Ok(app_err)) => Err(app_err),
        Err(Err(sql_err)) => Err(map_drawing_conflict(sql_err)),
    }
}

/// Closes an originating Drawing Request when its drawing is first released or voided.
pub async fn close_request_for_drawing(
    conn: &mut PgConnection,
    actor: &DrawingActor<'_>,
    drawing_id: &str,
    request_id: Option<&str>,
    drawing_number: Option<&str>,
    voided_reason: Option<&str>,
    now: DateTime<Utc>,
) -> Result<(), sqlx::Error> {
    let Some(req_id) = request_id else {
        return Ok(());
    };
    let row = sqlx::query(
        "SELECT id, number, requester_id, status, version FROM drawing_requests WHERE id = $1 FOR UPDATE",
    )
    .bind(req_id)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(r) = row else {
        return Ok(());
    };
    let status: String = r.try_get("status")?;
    if matches!(status.as_str(), "closed" | "review_rejected") {
        return Ok(());
    }
    let id: String = r.try_get("id")?;
    let number: String = r.try_get("number")?;
    let requester_id: String = r.try_get("requester_id")?;
    let version: i32 = r.try_get("version")?;

    let released = voided_reason.is_none();
    let close_reason = match voided_reason {
        None => "Drawing terbit".to_string(),
        Some(reason) => format!("Drawing dibatalkan: {reason}"),
    };
    sqlx::query(
        r#"
        UPDATE drawing_requests
        SET status = 'closed', closed_at = $2, close_reason = $3, version = $4, updated_at = $2
        WHERE id = $1
        "#,
    )
    .bind(&id)
    .bind(now)
    .bind(&close_reason)
    .bind(version + 1)
    .execute(&mut *conn)
    .await?;

    enqueue_outbox_batch(&mut *conn, &[("request", &id, "upsert")]).await?;
    write_audit(
        &mut *conn,
        actor,
        if released {
            "request.closed"
        } else {
            "request.closed_void"
        },
        "request",
        &id,
        &json!({ "number": number, "drawingId": drawing_id }),
        Some(drawing_id),
        now,
    )
    .await?;

    let (kind, title, body, href) = if released {
        (
            "request.completed",
            format!("{number} selesai: Released Drawing terbit"),
            format!("Drawing {} dapat dibuka.", drawing_number.unwrap_or("")),
            format!("/drawings/library/{drawing_id}"),
        )
    } else {
        (
            "request.closed",
            format!("{number} ditutup"),
            close_reason,
            format!("/drawings/requests/{id}"),
        )
    };
    notify_tx(
        &mut *conn,
        actor.id,
        &requester_id,
        kind,
        &title,
        &body,
        &href,
        &format!("request:{id}:closed"),
        now,
    )
    .await?;
    Ok(())
}

/// `POST /drawings/api/drawings/{id}/void`
pub async fn void_drawing(
    pool: &PgPool,
    actor: &DrawingActor<'_>,
    drawing_id: &str,
    raw: Value,
    idempotency_key: Option<&str>,
) -> Result<ReplayOutcome, AppError> {
    require_draw_permission(
        actor,
        "drawing.void",
        "Anda tidak dapat membatalkan drawing.",
    )?;
    let obj = as_strict_object(&raw, &["expectedVersion", "reason"])?;
    let expected_version = req_version(obj, "expectedVersion")?;
    let reason = req_trimmed(obj, "reason", "Alasan", 1, 500)?;
    let key = validate_idempotency_key(idempotency_key)?;
    let payload = json!({ "expectedVersion": expected_version, "reason": reason });
    let action = format!("drawing.void:{drawing_id}");
    let hash = idempotency_hash(&action, &payload);
    if let Some(prev) = check_idempotency_replay(pool, actor.id, key, &action, &hash).await? {
        return Ok(prev);
    }

    let mut tx = pool.begin().await.map_err(db_err)?;
    let tx_res: Result<Value, Result<AppError, sqlx::Error>> = async {
        let d = lock_drawing(&mut tx, actor, drawing_id, Some(expected_version), false).await?;
        if d.voided_at.is_some() {
            return Err(Ok(AppError::conflict_code(
                "Drawing sudah dibatalkan.",
                "INVALID_TRANSITION",
            )));
        }
        if !can_void_drawing(
            actor,
            &d.owner_id,
            false,
            d.released_revision_id.is_some(),
            d.ever_submitted,
        ) {
            return Err(Ok(AppError::forbidden(
                "Drawing ini tidak dapat dibatalkan oleh Anda.",
                "FORBIDDEN",
            )));
        }
        let now = Utc::now();
        let next_ver = d.version + 1;
        sqlx::query(
            r#"
            UPDATE drawings
            SET voided_at = $2, void_reason = $3, voided_by_id = $4, voided_by_name = $5,
                version = $6, updated_at = $2
            WHERE id = $1
            "#,
        )
        .bind(&d.id)
        .bind(now)
        .bind(&reason)
        .bind(actor.id)
        .bind(actor.name)
        .bind(next_ver)
        .execute(&mut *tx)
        .await
        .map_err(Err)?;

        enqueue_outbox_batch(&mut tx, &[("drawing", &d.id, "upsert")])
            .await
            .map_err(Err)?;
        write_audit(
            &mut tx,
            actor,
            "drawing.voided",
            "drawing",
            &d.id,
            &json!({ "reason": reason, "number": d.number }),
            Some(&d.id),
            now,
        )
        .await
        .map_err(Err)?;
        close_request_for_drawing(
            &mut tx,
            actor,
            &d.id,
            d.request_id.as_deref(),
            d.number.as_deref(),
            Some(&reason),
            now,
        )
        .await
        .map_err(Err)?;

        let body = json!({ "id": d.id, "version": next_ver });
        insert_idempotency(
            &mut tx, actor.id, key, &hash, &action, &d.id, 200, &body, now,
        )
        .await
        .map_err(Err)?;
        Ok(body)
    }
    .await;

    finish_idempotent(pool, tx, tx_res, actor.id, key, &action, &hash, 200).await
}

/// `POST /drawings/api/drawings/{id}/owner`
pub async fn transfer_owner(
    pool: &PgPool,
    actor: &DrawingActor<'_>,
    drawing_id: &str,
    raw: Value,
    idempotency_key: Option<&str>,
    directory: &[DirectoryPersonDto],
) -> Result<ReplayOutcome, AppError> {
    require_draw_permission(
        actor,
        "drawing.transfer_owner",
        "Anda tidak dapat mengalihkan owner.",
    )?;
    let obj = as_strict_object(&raw, &["expectedVersion", "ownerId", "reason"])?;
    let expected_version = req_version(obj, "expectedVersion")?;
    let owner_id = req_uuid(obj, "ownerId")?;
    let reason = opt_trimmed_default(obj, "reason", "Alasan", 500)?;
    let person = directory
        .iter()
        .find(|p| p.id == owner_id && matches!(p.role.as_str(), "drafter" | "admin"))
        .ok_or_else(|| {
            AppError::bad_request_code("Owner baru harus Drafter atau Admin aktif.", "VALIDATION")
        })?;

    let key = validate_idempotency_key(idempotency_key)?;
    let payload =
        json!({ "expectedVersion": expected_version, "ownerId": owner_id, "reason": reason });
    let action = format!("drawing.owner:{drawing_id}");
    let hash = idempotency_hash(&action, &payload);
    if let Some(prev) = check_idempotency_replay(pool, actor.id, key, &action, &hash).await? {
        return Ok(prev);
    }

    let mut tx = pool.begin().await.map_err(db_err)?;
    let tx_res: Result<Value, Result<AppError, sqlx::Error>> = async {
        let d = lock_drawing(&mut tx, actor, drawing_id, Some(expected_version), false).await?;
        if d.voided_at.is_some() {
            return Err(Ok(AppError::conflict_code(
                "Drawing sudah dibatalkan.",
                "INVALID_TRANSITION",
            )));
        }
        if d.owner_id == person.id {
            return Err(Ok(AppError::bad_request_code(
                "Pengguna tersebut sudah menjadi owner.",
                "VALIDATION",
            )));
        }
        let now = Utc::now();
        let next_ver = d.version + 1;
        sqlx::query(
            "UPDATE drawings SET owner_id = $2, owner_name = $3, version = $4, updated_at = $5 WHERE id = $1",
        )
        .bind(&d.id)
        .bind(&person.id)
        .bind(&person.name)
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
            "drawing.owner_transferred",
            "drawing",
            &d.id,
            &json!({
                "from": { "id": d.owner_id, "name": d.owner_name },
                "to": { "id": person.id, "name": person.name },
                "reason": reason,
            }),
            Some(&d.id),
            now,
        )
        .await
        .map_err(Err)?;

        let body = json!({ "id": d.id, "version": next_ver });
        insert_idempotency(&mut tx, actor.id, key, &hash, &action, &d.id, 200, &body, now)
            .await
            .map_err(Err)?;
        Ok(body)
    }
    .await;

    finish_idempotent(pool, tx, tx_res, actor.id, key, &action, &hash, 200).await
}

// --- Drawing Requests ---

struct LockedRequest {
    id: String,
    number: String,
    requester_id: String,
    hac: String,
    description: String,
    status: String,
    drafter_id: Option<String>,
    drawing_id: Option<String>,
    version: i32,
}

async fn lock_request(
    conn: &mut PgConnection,
    actor: &DrawingActor<'_>,
    id: &str,
    expected_version: i32,
) -> Result<LockedRequest, Result<AppError, sqlx::Error>> {
    if !is_uuid(id) {
        return Err(Ok(AppError::not_found("Request tidak ditemukan.")));
    }
    let row = sqlx::query(
        r#"
        SELECT id, number, requester_id, hac, description, status, drafter_id, drawing_id, version
        FROM drawing_requests
        WHERE id = $1
        FOR UPDATE
        "#,
    )
    .bind(id)
    .fetch_optional(conn)
    .await
    .map_err(Err)?;
    let Some(r) = row else {
        return Err(Ok(AppError::not_found("Request tidak ditemukan.")));
    };
    let req = LockedRequest {
        id: r.try_get("id").map_err(Err)?,
        number: r.try_get("number").map_err(Err)?,
        requester_id: r.try_get("requester_id").map_err(Err)?,
        hac: r.try_get("hac").map_err(Err)?,
        description: r.try_get("description").map_err(Err)?,
        status: r.try_get("status").map_err(Err)?,
        drafter_id: r.try_get("drafter_id").map_err(Err)?,
        drawing_id: r.try_get("drawing_id").map_err(Err)?,
        version: r.try_get("version").map_err(Err)?,
    };
    if !can_see_request(
        actor.id,
        actor.role,
        &req.requester_id,
        req.drafter_id.as_deref(),
    ) {
        return Err(Ok(AppError::not_found("Request tidak ditemukan.")));
    }
    if req.version != expected_version {
        return Err(Ok(AppError::conflict_code(
            "Data sudah diubah pengguna lain. Muat ulang lalu coba lagi.",
            "VERSION_CONFLICT",
        )));
    }
    Ok(req)
}

/// `POST /drawings/api/requests`
pub async fn create_request(
    pool: &PgPool,
    actor: &DrawingActor<'_>,
    raw: Value,
    idempotency_key: Option<&str>,
) -> Result<ReplayOutcome, AppError> {
    require_draw_permission(
        actor,
        "request.create",
        "Role Anda tidak dapat membuat Drawing Request.",
    )?;
    let obj = as_strict_object(&raw, &["hac", "description", "purpose", "imageIds"])?;
    let hac = req_hac(obj, "hac")?;
    let description = req_trimmed(obj, "description", "Deskripsi", 1, 2000)?;
    let purpose = req_trimmed(obj, "purpose", "Keperluan", 1, 1000)?;
    let image_ids = parse_uuid_array(
        obj,
        "imageIds",
        IMAGE_MAX_PER_ITEM,
        "Maksimal 10 gambar referensi.",
    )?;
    let key = validate_idempotency_key(idempotency_key)?;
    let payload = json!({
        "hac": hac,
        "description": description,
        "purpose": purpose,
        "imageIds": image_ids,
    });
    let action = "request.create";
    let hash = idempotency_hash(action, &payload);
    if let Some(prev) = check_idempotency_replay(pool, actor.id, key, action, &hash).await? {
        return Ok(prev);
    }

    let mut tx = pool.begin().await.map_err(db_err)?;
    let tx_res: Result<Value, Result<AppError, sqlx::Error>> = async {
        let now = Utc::now();
        let id = Uuid::new_v4().to_string();
        let year = now.with_timezone(&wib_offset()).year();
        let seq: i32 = sqlx::query_scalar(
            r#"
            INSERT INTO drawing_sequences (kind, year, last_value)
            VALUES ('request', $1, 1)
            ON CONFLICT (kind, year) DO UPDATE
              SET last_value = drawing_sequences.last_value + 1
            RETURNING last_value
            "#,
        )
        .bind(year)
        .fetch_one(&mut *tx)
        .await
        .map_err(Err)?;
        if !(1..=999_999).contains(&seq) {
            return Err(Ok(AppError::conflict_code(
                "Sekuens request di luar batas.",
                "CONFLICT",
            )));
        }
        let number = format!("DRQ-{year}-{seq:06}");

        sqlx::query(
            r#"
            INSERT INTO drawing_requests (
                id, number, requester_id, requester_name, hac, description, purpose,
                status, created_at, updated_at
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7,'pending_review',$8,$8)
            "#,
        )
        .bind(&id)
        .bind(&number)
        .bind(actor.id)
        .bind(actor.name)
        .bind(&hac)
        .bind(&description)
        .bind(&purpose)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(Err)?;

        if !image_ids.is_empty() {
            let uniq: HashSet<&str> = image_ids.iter().map(String::as_str).collect();
            if uniq.len() != image_ids.len() {
                return Err(Ok(AppError::bad_request_code(
                    "Gambar duplikat.",
                    "VALIDATION",
                )));
            }
            let rows = sqlx::query(
                "SELECT owner_id, status, kind FROM drawing_files WHERE id = ANY($1) FOR UPDATE",
            )
            .bind(&image_ids)
            .fetch_all(&mut *tx)
            .await
            .map_err(Err)?;
            let all_ok = rows.len() == image_ids.len()
                && rows.iter().all(|r| {
                    r.try_get::<String, _>("owner_id").ok().as_deref() == Some(actor.id)
                        && r.try_get::<String, _>("status").ok().as_deref() == Some("staged")
                        && r.try_get::<String, _>("kind").ok().as_deref() == Some("image")
                });
            if !all_ok {
                return Err(Ok(AppError::bad_request_code(
                    "Gambar referensi tidak ditemukan atau sudah dipakai. Unggah ulang.",
                    "FILE_INVALID",
                )));
            }
            sqlx::query(
                r#"
                UPDATE drawing_files
                SET status = 'attached', purpose = 'reference', parent_type = 'request',
                    parent_id = $2, attached_at = $3
                WHERE id = ANY($1)
                "#,
            )
            .bind(&image_ids)
            .bind(&id)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(Err)?;
        }

        enqueue_outbox_batch(&mut tx, &[("request", &id, "upsert")])
            .await
            .map_err(Err)?;
        write_audit(
            &mut tx,
            actor,
            "request.created",
            "request",
            &id,
            &json!({ "number": number, "hac": hac, "images": image_ids.len() }),
            None,
            now,
        )
        .await
        .map_err(Err)?;

        let body = json!({ "id": id, "number": number });
        insert_idempotency(&mut tx, actor.id, key, &hash, action, &id, 201, &body, now)
            .await
            .map_err(Err)?;
        Ok(body)
    }
    .await;

    finish_idempotent(pool, tx, tx_res, actor.id, key, action, &hash, 201).await
}

/// `POST /drawings/api/requests/{id}/review`
pub async fn review_request(
    pool: &PgPool,
    actor: &DrawingActor<'_>,
    id: &str,
    raw: Value,
    idempotency_key: Option<&str>,
    directory: &[DirectoryPersonDto],
) -> Result<ReplayOutcome, AppError> {
    require_draw_permission(
        actor,
        "request.review",
        "Hanya Drafting SPV atau Admin yang meninjau request.",
    )?;
    let obj = as_strict_object(&raw, &["expectedVersion", "decision", "drafterId", "note"])?;
    let expected_version = req_version(obj, "expectedVersion")?;
    let decision = obj
        .get("decision")
        .and_then(Value::as_str)
        .filter(|d| matches!(*d, "assign" | "reject"))
        .ok_or_else(|| AppError::bad_request_code("Keputusan tidak valid.", "VALIDATION"))?;
    let drafter_id = opt_uuid(obj, "drafterId")?;
    let note = opt_trimmed_default(obj, "note", "Catatan", 1000)?;
    if decision == "reject" && note.is_empty() {
        return Err(AppError::bad_request_code(
            "Alasan penolakan wajib diisi.",
            "VALIDATION",
        ));
    }
    if decision == "assign" && drafter_id.is_none() {
        return Err(AppError::bad_request_code(
            "Drafter wajib dipilih.",
            "VALIDATION",
        ));
    }
    let drafter = if decision == "assign" {
        let did = drafter_id.as_deref().unwrap();
        Some(
            directory
                .iter()
                .find(|p| p.id == did && p.role == "drafter")
                .ok_or_else(|| {
                    AppError::bad_request_code(
                        "Drafter harus pengguna aktif ber-role Drafter.",
                        "VALIDATION",
                    )
                })?,
        )
    } else {
        None
    };

    let key = validate_idempotency_key(idempotency_key)?;
    let mut payload = json!({
        "expectedVersion": expected_version,
        "decision": decision,
        "note": note,
    });
    if let (Some(did), Some(m)) = (&drafter_id, payload.as_object_mut()) {
        m.insert("drafterId".into(), json!(did));
    }
    let action = format!("request.review:{id}");
    let hash = idempotency_hash(&action, &payload);
    if let Some(prev) = check_idempotency_replay(pool, actor.id, key, &action, &hash).await? {
        return Ok(prev);
    }

    let mut tx = pool.begin().await.map_err(db_err)?;
    let tx_res: Result<Value, Result<AppError, sqlx::Error>> = async {
        let r = lock_request(&mut tx, actor, id, expected_version).await?;
        if !matches!(r.status.as_str(), "pending_review" | "drafter_rejected") {
            return Err(Ok(AppError::conflict_code(
                "Status request sudah berubah atau aksi ini tidak berlaku.",
                "INVALID_TRANSITION",
            )));
        }
        let now = Utc::now();
        let next_ver = r.version + 1;
        let body = if decision == "reject" {
            sqlx::query(
                r#"
                UPDATE drawing_requests
                SET status = 'review_rejected', reviewer_id = $2, reviewer_name = $3,
                    review_note = $4, closed_at = $5, close_reason = 'Ditolak Drafting SPV',
                    version = $6, updated_at = $5
                WHERE id = $1
                "#,
            )
            .bind(&r.id)
            .bind(actor.id)
            .bind(actor.name)
            .bind(&note)
            .bind(now)
            .bind(next_ver)
            .execute(&mut *tx)
            .await
            .map_err(Err)?;

            enqueue_outbox_batch(&mut tx, &[("request", &r.id, "upsert")])
                .await
                .map_err(Err)?;
            write_audit(
                &mut tx,
                actor,
                "request.review_rejected",
                "request",
                &r.id,
                &json!({ "number": r.number, "note": note }),
                r.drawing_id.as_deref(),
                now,
            )
            .await
            .map_err(Err)?;
            notify_tx(
                &mut tx,
                actor.id,
                &r.requester_id,
                "request.rejected",
                &format!("{} ditolak", r.number),
                &note,
                &format!("/drawings/requests/{}", r.id),
                &format!("request:{}:review_rejected", r.id),
                now,
            )
            .await
            .map_err(Err)?;
            json!({ "id": r.id, "status": "review_rejected", "version": next_ver })
        } else {
            let dr = drafter.unwrap();
            sqlx::query(
                r#"
                UPDATE drawing_requests
                SET status = 'waiting_drafter_acceptance', reviewer_id = $2, reviewer_name = $3,
                    review_note = $4, drafter_id = $5, drafter_name = $6, drafter_note = '',
                    version = $7, updated_at = $8
                WHERE id = $1
                "#,
            )
            .bind(&r.id)
            .bind(actor.id)
            .bind(actor.name)
            .bind(&note)
            .bind(&dr.id)
            .bind(&dr.name)
            .bind(next_ver)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(Err)?;

            enqueue_outbox_batch(&mut tx, &[("request", &r.id, "upsert")])
                .await
                .map_err(Err)?;
            write_audit(
                &mut tx,
                actor,
                "request.assigned",
                "request",
                &r.id,
                &json!({ "number": r.number, "drafter": dr.name, "note": note }),
                r.drawing_id.as_deref(),
                now,
            )
            .await
            .map_err(Err)?;
            notify_tx(
                &mut tx,
                actor.id,
                &dr.id,
                "request.assigned",
                &format!("{} ditugaskan kepada Anda", r.number),
                &r.description.chars().take(200).collect::<String>(),
                &format!("/drawings/requests/{}", r.id),
                &format!("request:{}:assigned:{}:v{next_ver}", r.id, dr.id),
                now,
            )
            .await
            .map_err(Err)?;
            json!({ "id": r.id, "status": "waiting_drafter_acceptance", "version": next_ver })
        };

        insert_idempotency(
            &mut tx, actor.id, key, &hash, &action, &r.id, 200, &body, now,
        )
        .await
        .map_err(Err)?;
        Ok(body)
    }
    .await;

    finish_idempotent(pool, tx, tx_res, actor.id, key, &action, &hash, 200).await
}

/// `POST /drawings/api/requests/{id}/drafter-decision`
pub async fn drafter_decision(
    pool: &PgPool,
    actor: &DrawingActor<'_>,
    id: &str,
    raw: Value,
    idempotency_key: Option<&str>,
) -> Result<ReplayOutcome, AppError> {
    require_draw_permission(
        actor,
        "request.drafter_decision",
        "Hanya Drafter yang ditugaskan dapat menjawab.",
    )?;
    let obj = as_strict_object(&raw, &["expectedVersion", "decision", "note"])?;
    let expected_version = req_version(obj, "expectedVersion")?;
    let decision = obj
        .get("decision")
        .and_then(Value::as_str)
        .filter(|d| matches!(*d, "accept" | "reject"))
        .ok_or_else(|| AppError::bad_request_code("Keputusan tidak valid.", "VALIDATION"))?;
    let note = opt_trimmed_default(obj, "note", "Catatan", 1000)?;
    if decision == "reject" && note.is_empty() {
        return Err(AppError::bad_request_code(
            "Alasan penolakan wajib diisi.",
            "VALIDATION",
        ));
    }

    let key = validate_idempotency_key(idempotency_key)?;
    let payload =
        json!({ "expectedVersion": expected_version, "decision": decision, "note": note });
    let action = format!("request.drafter:{id}");
    let hash = idempotency_hash(&action, &payload);
    if let Some(prev) = check_idempotency_replay(pool, actor.id, key, &action, &hash).await? {
        return Ok(prev);
    }

    let mut tx = pool.begin().await.map_err(db_err)?;
    let tx_res: Result<Value, Result<AppError, sqlx::Error>> = async {
        let r = lock_request(&mut tx, actor, id, expected_version).await?;
        if r.drafter_id.as_deref() != Some(actor.id) {
            return Err(Ok(AppError::forbidden(
                "Request ini tidak ditugaskan kepada Anda.",
                "NOT_ASSIGNEE",
            )));
        }
        if r.status != "waiting_drafter_acceptance" {
            return Err(Ok(AppError::conflict_code(
                "Status request sudah berubah atau aksi ini tidak berlaku.",
                "INVALID_TRANSITION",
            )));
        }
        let now = Utc::now();
        let next_ver = r.version + 1;
        let body = if decision == "reject" {
            sqlx::query(
                "UPDATE drawing_requests SET status = 'drafter_rejected', drafter_note = $2, version = $3, updated_at = $4 WHERE id = $1",
            )
            .bind(&r.id)
            .bind(&note)
            .bind(next_ver)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(Err)?;
            enqueue_outbox_batch(&mut tx, &[("request", &r.id, "upsert")])
                .await
                .map_err(Err)?;
            write_audit(
                &mut tx,
                actor,
                "request.drafter_rejected",
                "request",
                &r.id,
                &json!({ "number": r.number, "note": note }),
                r.drawing_id.as_deref(),
                now,
            )
            .await
            .map_err(Err)?;
            json!({ "id": r.id, "status": "drafter_rejected", "version": next_ver })
        } else {
            let drawing_id = Uuid::new_v4().to_string();
            let revision_id = Uuid::new_v4().to_string();
            sqlx::query(
                r#"
                INSERT INTO drawings (
                    id, number, title, hac, discipline_id, description,
                    owner_id, owner_name, uploader_id, uploader_name,
                    source, current_revision_id, work_status, request_id,
                    created_at, updated_at
                )
                VALUES ($1,NULL,NULL,$2,NULL,$3,$4,$5,$4,$5,'standard',$6,'draft',$7,$8,$8)
                "#,
            )
            .bind(&drawing_id)
            .bind(&r.hac)
            .bind(&r.description)
            .bind(actor.id)
            .bind(actor.name)
            .bind(&revision_id)
            .bind(&r.id)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(Err)?;

            sqlx::query(
                r#"
                INSERT INTO drawing_revisions (
                    id, drawing_id, revision_no, status, created_by_id, created_by_name,
                    created_at, updated_at
                )
                VALUES ($1,$2,'0','draft',$3,$4,$5,$5)
                "#,
            )
            .bind(&revision_id)
            .bind(&drawing_id)
            .bind(actor.id)
            .bind(actor.name)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(Err)?;

            sqlx::query(
                r#"
                UPDATE drawing_requests
                SET status = 'in_progress', drawing_id = $2, drafter_note = $3,
                    version = $4, updated_at = $5
                WHERE id = $1
                "#,
            )
            .bind(&r.id)
            .bind(&drawing_id)
            .bind(&note)
            .bind(next_ver)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(Err)?;

            enqueue_outbox_batch(
                &mut tx,
                &[
                    ("drawing", &drawing_id, "upsert"),
                    ("request", &r.id, "upsert"),
                ],
            )
            .await
            .map_err(Err)?;
            write_audit(
                &mut tx,
                actor,
                "drawing.created",
                "drawing",
                &drawing_id,
                &json!({ "fromRequest": r.number, "revisionId": revision_id }),
                Some(&drawing_id),
                now,
            )
            .await
            .map_err(Err)?;
            write_audit(
                &mut tx,
                actor,
                "request.accepted",
                "request",
                &r.id,
                &json!({ "number": r.number }),
                Some(&drawing_id),
                now,
            )
            .await
            .map_err(Err)?;
            notify_tx(
                &mut tx,
                actor.id,
                &r.requester_id,
                "request.accepted",
                &format!("{} sedang dikerjakan", r.number),
                &format!("Diterima {}.", actor.name),
                &format!("/drawings/requests/{}", r.id),
                &format!("request:{}:accepted", r.id),
                now,
            )
            .await
            .map_err(Err)?;
            json!({
                "id": r.id,
                "status": "in_progress",
                "drawingId": drawing_id,
                "version": next_ver,
            })
        };

        insert_idempotency(&mut tx, actor.id, key, &hash, &action, &r.id, 200, &body, now)
            .await
            .map_err(Err)?;
        Ok(body)
    }
    .await;

    finish_idempotent(pool, tx, tx_res, actor.id, key, &action, &hash, 200).await
}

/// `POST /drawings/api/requests/{id}/cancel`
pub async fn cancel_request(
    pool: &PgPool,
    actor: &DrawingActor<'_>,
    id: &str,
    raw: Value,
    idempotency_key: Option<&str>,
) -> Result<ReplayOutcome, AppError> {
    let obj = as_strict_object(&raw, &["expectedVersion", "reason"])?;
    let expected_version = req_version(obj, "expectedVersion")?;
    let reason = opt_trimmed_default(obj, "reason", "Alasan", 500)?;
    let key = validate_idempotency_key(idempotency_key)?;
    let payload = json!({ "expectedVersion": expected_version, "reason": reason });
    let action = format!("request.cancel:{id}");
    let hash = idempotency_hash(&action, &payload);
    if let Some(prev) = check_idempotency_replay(pool, actor.id, key, &action, &hash).await? {
        return Ok(prev);
    }

    let mut tx = pool.begin().await.map_err(db_err)?;
    let tx_res: Result<Value, Result<AppError, sqlx::Error>> = async {
        let r = lock_request(&mut tx, actor, id, expected_version).await?;
        if r.requester_id != actor.id {
            return Err(Ok(AppError::forbidden(
                "Hanya pemohon yang dapat membatalkan request.",
                "FORBIDDEN",
            )));
        }
        if r.status != "pending_review" {
            return Err(Ok(AppError::conflict_code(
                "Status request sudah berubah atau aksi ini tidak berlaku.",
                "INVALID_TRANSITION",
            )));
        }
        let now = Utc::now();
        let next_ver = r.version + 1;
        let close_reason = if reason.is_empty() {
            "Dibatalkan pemohon".to_string()
        } else {
            format!("Dibatalkan pemohon: {reason}")
        };
        sqlx::query(
            r#"
            UPDATE drawing_requests
            SET status = 'closed', closed_at = $2, close_reason = $3, version = $4, updated_at = $2
            WHERE id = $1
            "#,
        )
        .bind(&r.id)
        .bind(now)
        .bind(&close_reason)
        .bind(next_ver)
        .execute(&mut *tx)
        .await
        .map_err(Err)?;

        enqueue_outbox_batch(&mut tx, &[("request", &r.id, "upsert")])
            .await
            .map_err(Err)?;
        write_audit(
            &mut tx,
            actor,
            "request.cancelled",
            "request",
            &r.id,
            &json!({ "number": r.number, "reason": reason }),
            r.drawing_id.as_deref(),
            now,
        )
        .await
        .map_err(Err)?;
        let body = json!({ "id": r.id, "status": "closed", "version": next_ver });
        insert_idempotency(
            &mut tx, actor.id, key, &hash, &action, &r.id, 200, &body, now,
        )
        .await
        .map_err(Err)?;
        Ok(body)
    }
    .await;

    finish_idempotent(pool, tx, tx_res, actor.id, key, &action, &hash, 200).await
}

// --- Master Disciplines & Notifications ---

/// `POST /drawings/api/masters/disciplines`
pub async fn create_discipline(
    pool: &PgPool,
    actor: &DrawingActor<'_>,
    raw: Value,
) -> Result<MasterItemDto, AppError> {
    require_draw_permission(
        actor,
        "admin.manage",
        "Hanya Admin Drawing Control yang dapat mengelola master.",
    )?;
    let obj = as_strict_object(&raw, &["name", "sortOrder"])?;
    let name = req_trimmed(obj, "name", "Nama", 1, 100)?;
    let sort_order = match obj.get("sortOrder") {
        None => 0i32,
        Some(v) => v
            .as_i64()
            .and_then(|n| i32::try_from(n).ok())
            .filter(|&n| (0..=9999).contains(&n))
            .ok_or_else(|| AppError::bad_request_code("Urutan harus 0–9999.", "VALIDATION"))?,
    };
    let id = Uuid::new_v4().to_string();
    let now = Utc::now();
    let mut tx = pool.begin().await.map_err(db_err)?;
    let res = sqlx::query(
        r#"
        INSERT INTO disciplines (id, name, active, sort_order, version, created_at, updated_at)
        VALUES ($1,$2,true,$3,1,$4,$4)
        "#,
    )
    .bind(&id)
    .bind(&name)
    .bind(sort_order)
    .bind(now)
    .execute(&mut *tx)
    .await;
    if let Err(err) = res {
        if is_unique_violation(&err) {
            return Err(AppError::conflict_code(
                "Discipline dengan nama itu sudah ada.",
                "DUPLICATE",
            ));
        }
        return Err(db_err(err));
    }
    write_audit(
        &mut tx,
        actor,
        "master.disciplines.created",
        "discipline",
        &id,
        &json!({ "name": name, "sortOrder": sort_order }),
        None,
        now,
    )
    .await
    .map_err(db_err)?;
    tx.commit().await.map_err(|err| {
        if is_unique_violation(&err) {
            AppError::conflict_code("Discipline dengan nama itu sudah ada.", "DUPLICATE")
        } else {
            db_err(err)
        }
    })?;
    Ok(MasterItemDto {
        id,
        name,
        active: true,
        sort_order,
        version: 1,
    })
}

/// `PATCH /drawings/api/masters/disciplines/{id}`
pub async fn update_discipline(
    pool: &PgPool,
    actor: &DrawingActor<'_>,
    id: &str,
    raw: Value,
) -> Result<MasterItemDto, AppError> {
    require_draw_permission(
        actor,
        "admin.manage",
        "Hanya Admin Drawing Control yang dapat mengelola master.",
    )?;
    if !is_uuid(id) {
        return Err(AppError::not_found("Discipline tidak ditemukan."));
    }
    let obj = as_strict_object(&raw, &["expectedVersion", "name", "sortOrder", "active"])?;
    let expected_version = req_version(obj, "expectedVersion")?;
    let name_opt = opt_trimmed_present(obj, "name", "Nama", 1, 100)?;
    let sort_opt = match obj.get("sortOrder") {
        None => None,
        Some(v) => Some(
            v.as_i64()
                .and_then(|n| i32::try_from(n).ok())
                .filter(|&n| (0..=9999).contains(&n))
                .ok_or_else(|| AppError::bad_request_code("Urutan harus 0–9999.", "VALIDATION"))?,
        ),
    };
    let active_opt = match obj.get("active") {
        None => None,
        Some(v) => Some(v.as_bool().ok_or_else(|| {
            AppError::bad_request_code("Status aktif tidak valid.", "VALIDATION")
        })?),
    };

    let mut tx = pool.begin().await.map_err(db_err)?;
    let row = sqlx::query(
        "SELECT id, name, active, sort_order, version FROM disciplines WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_err)?
    .ok_or_else(|| AppError::not_found("Discipline tidak ditemukan."))?;

    let old_name: String = row.try_get("name").map_err(db_err)?;
    let old_active: bool = row.try_get("active").map_err(db_err)?;
    let old_sort: i32 = row.try_get("sort_order").map_err(db_err)?;
    let old_ver: i32 = row.try_get("version").map_err(db_err)?;

    if old_ver != expected_version {
        return Err(AppError::conflict_code(
            "Data sudah diubah pengguna lain. Muat ulang lalu coba lagi.",
            "VERSION_CONFLICT",
        ));
    }
    let next_name = name_opt.clone().unwrap_or_else(|| old_name.clone());
    let next_active = active_opt.unwrap_or(old_active);
    let next_sort = sort_opt.unwrap_or(old_sort);
    let next_ver = old_ver + 1;
    let now = Utc::now();

    let upd = sqlx::query(
        "UPDATE disciplines SET name = $2, active = $3, sort_order = $4, version = $5, updated_at = $6 WHERE id = $1",
    )
    .bind(id)
    .bind(&next_name)
    .bind(next_active)
    .bind(next_sort)
    .bind(next_ver)
    .bind(now)
    .execute(&mut *tx)
    .await;
    if let Err(err) = upd {
        if is_unique_violation(&err) {
            return Err(AppError::conflict_code(
                "Discipline dengan nama itu sudah ada.",
                "DUPLICATE",
            ));
        }
        return Err(db_err(err));
    }

    if next_name != old_name {
        let affected: Vec<String> =
            sqlx::query_scalar("SELECT id FROM drawings WHERE discipline_id = $1")
                .bind(id)
                .fetch_all(&mut *tx)
                .await
                .map_err(db_err)?;
        if !affected.is_empty() {
            let entries: Vec<(&str, &str, &str)> = affected
                .iter()
                .map(|did| ("drawing", did.as_str(), "upsert"))
                .collect();
            enqueue_outbox_batch(&mut tx, &entries)
                .await
                .map_err(db_err)?;
        }
    }

    let mut changes = Map::new();
    if let Some(ref v) = name_opt {
        changes.insert("name".into(), json!(v));
    }
    if let Some(v) = sort_opt {
        changes.insert("sortOrder".into(), json!(v));
    }
    if let Some(v) = active_opt {
        changes.insert("active".into(), json!(v));
    }
    write_audit(
        &mut tx,
        actor,
        "master.disciplines.updated",
        "discipline",
        id,
        &json!({
            "before": { "id": id, "name": old_name, "active": old_active, "sortOrder": old_sort, "version": old_ver },
            "changes": Value::Object(changes),
        }),
        None,
        now,
    )
    .await
    .map_err(db_err)?;
    tx.commit().await.map_err(db_err)?;

    Ok(MasterItemDto {
        id: id.to_string(),
        name: next_name,
        active: next_active,
        sort_order: next_sort,
        version: next_ver,
    })
}

/// `POST /drawings/api/notifications/read`
pub async fn mark_notifications_read(
    pool: &PgPool,
    actor: &DrawingActor<'_>,
    raw: Value,
) -> Result<NotificationReadResultDto, AppError> {
    if !can_draw(actor.role, "read") {
        return Err(AppError::forbidden(
            "Akses Drawing Control belum diberikan.",
            "FORBIDDEN",
        ));
    }
    let obj = as_strict_object(&raw, &["ids", "all"])?;
    let all = match obj.get("all") {
        None => false,
        Some(v) => v
            .as_bool()
            .ok_or_else(|| AppError::bad_request_code("Isian all tidak valid.", "VALIDATION"))?,
    };
    let ids = if obj.contains_key("ids") {
        parse_uuid_array(obj, "ids", 200, "Maksimal 200 notifikasi.")?
    } else {
        Vec::new()
    };
    if !all && ids.is_empty() {
        return Err(AppError::bad_request_code(
            "Pilih notifikasi yang dibaca.",
            "VALIDATION",
        ));
    }

    let now = Utc::now();
    let res = if all {
        sqlx::query(
            "UPDATE drawing_notifications SET read_at = $2 WHERE recipient_id = $1 AND read_at IS NULL",
        )
        .bind(actor.id)
        .bind(now)
        .execute(pool)
        .await
        .map_err(db_err)?
    } else {
        sqlx::query(
            "UPDATE drawing_notifications SET read_at = $2 WHERE recipient_id = $1 AND read_at IS NULL AND id = ANY($3)",
        )
        .bind(actor.id)
        .bind(now)
        .bind(&ids)
        .execute(pool)
        .await
        .map_err(db_err)?
    };
    Ok(NotificationReadResultDto {
        updated: res.rows_affected(),
    })
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn finish_idempotent(
    pool: &PgPool,
    tx: sqlx::Transaction<'_, sqlx::Postgres>,
    tx_res: Result<Value, Result<AppError, sqlx::Error>>,
    actor_id: &str,
    key: &str,
    action: &str,
    hash: &str,
    status: u16,
) -> Result<ReplayOutcome, AppError> {
    match tx_res {
        Ok(body) => {
            if let Err(err) = tx.commit().await {
                if is_unique_violation(&err)
                    && let Some(prev) =
                        check_idempotency_replay(pool, actor_id, key, action, hash).await?
                {
                    return Ok(prev);
                }
                return Err(map_drawing_conflict(err));
            }
            Ok(ReplayOutcome {
                status,
                body,
                replayed: false,
            })
        }
        Err(Ok(app_err)) => {
            drop(tx);
            if app_err.status_and_code().1 == "VERSION_CONFLICT"
                && let Some(prev) =
                    check_idempotency_replay(pool, actor_id, key, action, hash).await?
            {
                return Ok(prev);
            }
            Err(app_err)
        }
        Err(Err(sql_err)) => {
            drop(tx);
            if is_unique_violation(&sql_err)
                && let Some(prev) =
                    check_idempotency_replay(pool, actor_id, key, action, hash).await?
            {
                return Ok(prev);
            }
            Err(map_drawing_conflict(sql_err))
        }
    }
}
