-- Performance audit (docs/POSTGRES-PERFORMANCE-AUDIT.md). Drizzle runs every migration in one transaction,
-- so indexes are built without CONCURRENTLY; the tables are small (largest: 25k rows) and locks last well under 1 s on dev data.
SET LOCAL lock_timeout = '10s';
--> statement-breakpoint
-- Same case- and accent-folding as plant_consumables (0001_material_search) for the library search.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS unaccent;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.plant_fold(text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  RETURN lower(public.unaccent('public.unaccent'::regdictionary, $1) COLLATE "C");--> statement-breakpoint
-- H2: IDs, keys, hashes and tokens compare byte-wise under "C" instead of ICU plant_ci.
-- PG 18 refuses an FK whose sides differ in collation when either is nondeterministic, so FKs touching
-- these columns are dropped, the columns changed (one ALTER per table: indexes rebuilt, no table rewrite),
-- and the FKs restored; restoring fails, and the migration rolls back, if only one side of an FK was listed.
DO $$
DECLARE
  cols text[] := ARRAY[
    'drawings.id',
    'drawings.discipline_id',
    'drawings.owner_id',
    'drawings.uploader_id',
    'drawings.current_revision_id',
    'drawings.released_revision_id',
    'drawings.request_id',
    'drawings.voided_by_id',
    'disciplines.id',
    'drawing_hacs.drawing_id',
    'drawing_revisions.id',
    'drawing_revisions.drawing_id',
    'drawing_revisions.working_file_id',
    'drawing_revisions.issued_file_id',
    'drawing_revisions.created_by_id',
    'drawing_revisions.submitted_by_id',
    'drawing_revisions.cancelled_by_id',
    'drawing_files.id',
    'drawing_files.storage_key',
    'drawing_files.thumb_storage_key',
    'drawing_files.owner_id',
    'drawing_files.parent_id',
    'approval_actions.id',
    'approval_actions.revision_id',
    'approval_actions.drawing_id',
    'approval_actions.actor_id',
    'approval_actions.reviewed_file_id',
    'revision_approval_steps.id',
    'revision_approval_steps.revision_id',
    'revision_approval_steps.assignee_id',
    'revision_approval_steps.assigned_by_id',
    'drawing_requests.id',
    'drawing_requests.requester_id',
    'drawing_requests.reviewer_id',
    'drawing_requests.drafter_id',
    'drawing_requests.drawing_id',
    'drawing_notifications.id',
    'drawing_notifications.recipient_id',
    'drawing_notifications.source_key',
    'drawing_idempotency.id',
    'drawing_idempotency.actor_id',
    'drawing_idempotency.request_key',
    'drawing_idempotency.target_id',
    'drawing_audit.id',
    'drawing_audit.actor_id',
    'drawing_audit.target_id',
    'drawing_audit.drawing_id'];
  fk record;
  stmt text;
  restore text[] := '{}';
  missing text;
BEGIN
  SELECT string_agg(c, ', ') INTO missing FROM unnest(cols) c
  WHERE NOT EXISTS (SELECT 1 FROM pg_attribute a
                    WHERE a.attrelid = to_regclass(split_part(c, '.', 1))
                      AND a.attname = split_part(c, '.', 2) AND NOT a.attisdropped);
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'Columns not found: %', missing; END IF;

  FOR fk IN
    SELECT k.conrelid::regclass AS tbl, k.conname, pg_get_constraintdef(k.oid) AS def
    FROM pg_constraint k
    WHERE k.contype = 'f' AND k.connamespace = 'public'::regnamespace
      AND EXISTS (
        SELECT 1 FROM unnest(k.conkey || k.confkey) WITH ORDINALITY AS u(attnum, n)
        JOIN pg_attribute a
          ON a.attrelid = CASE WHEN u.n <= cardinality(k.conkey) THEN k.conrelid ELSE k.confrelid END
         AND a.attnum = u.attnum
        WHERE a.attrelid::regclass::text || '.' || a.attname = ANY (cols))
  LOOP
    restore := restore || format('ALTER TABLE %s ADD CONSTRAINT %I %s', fk.tbl, fk.conname, fk.def);
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', fk.tbl, fk.conname);
  END LOOP;

  FOR stmt IN
    SELECT format('ALTER TABLE %I %s', split_part(c, '.', 1),
                  string_agg(format('ALTER COLUMN %I TYPE %s COLLATE "C"', a.attname,
                                    format_type(a.atttypid, a.atttypmod)), ', '))
    FROM unnest(cols) c
    JOIN pg_attribute a ON a.attrelid = split_part(c, '.', 1)::regclass AND a.attname = split_part(c, '.', 2)
    GROUP BY split_part(c, '.', 1)
  LOOP
    EXECUTE stmt;
  END LOOP;

  FOREACH stmt IN ARRAY restore LOOP EXECUTE stmt; END LOOP;
END $$;
--> statement-breakpoint
DROP INDEX "drawing_hacs_hac_idx";
--> statement-breakpoint
DROP INDEX "drawings_released_idx";
--> statement-breakpoint
DROP INDEX "drawings_hac_idx";
--> statement-breakpoint
ALTER TABLE "drawing_hacs" ADD COLUMN "hac_search" text COLLATE "C" GENERATED ALWAYS AS (plant_fold(hac)) STORED;
--> statement-breakpoint
ALTER TABLE "drawings" ADD COLUMN "search_text" text COLLATE "C" GENERATED ALWAYS AS (plant_fold(coalesce(number, '') || ' ' || coalesce(title, '') || ' ' || hac)) STORED;
--> statement-breakpoint
ALTER TABLE "approval_actions" ADD CONSTRAINT "approval_actions_revision_id_drawing_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."drawing_revisions"("id");
--> statement-breakpoint
ALTER TABLE "revision_approval_steps" ADD CONSTRAINT "revision_approval_steps_revision_id_drawing_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."drawing_revisions"("id");
--> statement-breakpoint
ALTER TABLE "drawing_hacs" ADD CONSTRAINT "drawing_hacs_drawing_id_drawings_id_fk" FOREIGN KEY ("drawing_id") REFERENCES "public"."drawings"("id");
--> statement-breakpoint
ALTER TABLE "drawings" ADD CONSTRAINT "drawings_discipline_id_disciplines_id_fk" FOREIGN KEY ("discipline_id") REFERENCES "public"."disciplines"("id");
--> statement-breakpoint
ALTER TABLE "drawings" ADD CONSTRAINT "drawings_current_revision_id_drawing_revisions_id_fk" FOREIGN KEY ("current_revision_id") REFERENCES "public"."drawing_revisions"("id") DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "drawings" ADD CONSTRAINT "drawings_released_revision_id_drawing_revisions_id_fk" FOREIGN KEY ("released_revision_id") REFERENCES "public"."drawing_revisions"("id") DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "drawing_revisions" ADD CONSTRAINT "drawing_revisions_drawing_id_drawings_id_fk" FOREIGN KEY ("drawing_id") REFERENCES "public"."drawings"("id");
--> statement-breakpoint
CREATE INDEX "drawing_hacs_search_trgm_idx" ON "drawing_hacs" USING gin ("hac_search" gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "drawing_hacs_hac_search_idx" ON "drawing_hacs" USING btree ("hac_search");
--> statement-breakpoint
CREATE INDEX "drawings_released_list_idx" ON "drawings" USING btree ("released_at" DESC NULLS FIRST,"id" DESC NULLS FIRST) WHERE "drawings"."voided_at" IS NULL AND "drawings"."released_revision_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "drawings_current_revision_idx" ON "drawings" USING btree ("current_revision_id");
--> statement-breakpoint
CREATE INDEX "drawings_released_revision_idx" ON "drawings" USING btree ("released_revision_id") WHERE "drawings"."released_revision_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "drawings_search_trgm_idx" ON "drawings" USING gin ("search_text" gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "drawings_hac_search_idx" ON "drawings" USING btree ((plant_fold("hac") COLLATE "C"));
--> statement-breakpoint
CREATE INDEX "drawing_notifications_unread_idx" ON "drawing_notifications" USING btree ("recipient_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST) WHERE "drawing_notifications"."read_at" IS NULL;
--> statement-breakpoint
ALTER TABLE "drawings" ADD CONSTRAINT "drawings_work_status_ck" CHECK ("drawings"."work_status" IN ('draft','waiting_check','check_rejected','waiting_approval_1','approval_1_rejected','waiting_approval_2','approval_2_rejected','completed','obsolete','cancelled'));
--> statement-breakpoint
ALTER TABLE "drawing_revisions" ADD CONSTRAINT "drawing_revisions_status_ck" CHECK ("drawing_revisions"."status" IN ('draft','waiting_check','check_rejected','waiting_approval_1','approval_1_rejected','waiting_approval_2','approval_2_rejected','completed','obsolete','cancelled'));
--> statement-breakpoint
ANALYZE drawings, drawing_hacs, drawing_notifications;
