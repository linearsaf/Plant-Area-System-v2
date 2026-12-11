-- Performance audit (docs/POSTGRES-PERFORMANCE-AUDIT.md). Drizzle runs every migration in one transaction,
-- so indexes are built without CONCURRENTLY; the tables are small (largest: 25k rows) and locks last well under 1 s on dev data.
SET LOCAL lock_timeout = '10s';
--> statement-breakpoint
-- H2: IDs, keys, hashes and tokens compare byte-wise under "C" instead of ICU plant_ci.
-- PG 18 refuses an FK whose sides differ in collation when either is nondeterministic, so FKs touching
-- these columns are dropped, the columns changed (one ALTER per table: indexes rebuilt, no table rewrite),
-- and the FKs restored; restoring fails, and the migration rolls back, if only one side of an FK was listed.
DO $$
DECLARE
  cols text[] := ARRAY[
    'equipment.code',
    'coordinates.equipment_code',
    'coordinates.side',
    'replacement_batches.id',
    'replacement_batches.equipment_code',
    'replacement_batches.actor_id',
    'replacement_batches.idempotency_key',
    'replacement_batches.request_hash',
    'installations.batch_id',
    'installations.equipment_code',
    'installations.side',
    'batch_cancellations.batch_id',
    'batch_cancellations.actor_id',
    'batch_cancellations.idempotency_key',
    'batch_cancellations.request_hash',
    'bag_audit.id',
    'bag_audit.batch_id',
    'bag_audit.equipment_code',
    'bag_audit.actor_id',
    'data_migrations.id'];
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
DROP INDEX "installation_position_time_idx";
--> statement-breakpoint
CREATE INDEX "bag_audit_batch_idx" ON "bag_audit" USING btree ("batch_id") WHERE "bag_audit"."batch_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "installation_latest_idx" ON "installations" USING btree ("equipment_code","side","compartment","col","row_no","installed_at" DESC NULLS FIRST,"id" DESC NULLS FIRST) INCLUDE ("batch_id");
--> statement-breakpoint
ANALYZE installations;
