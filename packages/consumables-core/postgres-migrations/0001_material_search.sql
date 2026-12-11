-- Material search replaces five ICU (plant_ci) LIKE scans with one folded column and a trigram index.
-- pg_trgm on a plant_ci column would silently miss accented matches, so folding is explicit here.
-- The plain index build holds a SHARE lock on materials (dev: ~0.3 s for 15.6k rows).
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS unaccent;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.plant_fold(text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  RETURN lower(public.unaccent('public.unaccent'::regdictionary, $1) COLLATE "C");--> statement-breakpoint
ALTER TABLE "materials" ADD COLUMN "search_text" text COLLATE "C" GENERATED ALWAYS AS (plant_fold(mmid || ' ' || common_name || ' ' || aliases || ' ' || description || ' ' || category)) STORED;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "materials_search_trgm_idx" ON "materials" USING gin ("search_text" gin_trgm_ops);
