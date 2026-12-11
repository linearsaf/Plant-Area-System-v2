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
    'catalog_imports.checksum',
    'locations.id',
    'materials.id',
    'inventory.id',
    'inventory.material_id',
    'inventory.location_id',
    'stock_documents.id',
    'stock_documents.location_id',
    'stock_documents.actor_id',
    'stock_movements.id',
    'stock_movements.document_id',
    'stock_movements.inventory_id',
    'stock_movements.material_id',
    'stock_movements.location_id',
    'stock_movements.actor_id',
    'stock_idempotency.id',
    'stock_idempotency.actor_id',
    'stock_idempotency.request_key',
    'stock_idempotency.payload_hash',
    'stock_idempotency.movement_id',
    'stock_idempotency.document_id',
    'consumables_audit.id',
    'consumables_audit.actor_id',
    'consumables_audit.target_id'];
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
DROP INDEX "document_hec_idx";
--> statement-breakpoint
DROP INDEX "document_wo_idx";
--> statement-breakpoint
CREATE INDEX "stock_idempotency_movement_idx" ON "stock_idempotency" USING btree ("movement_id") WHERE "stock_idempotency"."movement_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "stock_idempotency_document_idx" ON "stock_idempotency" USING btree ("document_id") WHERE "stock_idempotency"."document_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "stock_movements_inventory_idx" ON "stock_movements" USING btree ("inventory_id");
--> statement-breakpoint
ALTER TABLE "stock_documents" ADD CONSTRAINT "stock_documents_type_ck" CHECK ("stock_documents"."type" IN ('consume','return','picklist'));
--> statement-breakpoint
ALTER TABLE "stock_documents" ADD CONSTRAINT "stock_documents_channel_ck" CHECK ("stock_documents"."channel" IN ('self','cashier'));
--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_type_ck" CHECK ("stock_movements"."type" IN ('opening','receipt','issue','return','adjustment'));
--> statement-breakpoint
ANALYZE stock_movements, stock_idempotency;
