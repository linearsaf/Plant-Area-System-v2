-- Performance audit (docs/POSTGRES-PERFORMANCE-AUDIT.md). Drizzle runs every migration in one transaction,
-- so indexes are built without CONCURRENTLY; the tables are small (largest: 25k rows) and locks last well under 1 s on dev data.
SET LOCAL lock_timeout = '10s';
--> statement-breakpoint
ALTER TABLE "cas_breakdown_updates" ADD CONSTRAINT "cas_breakdown_updates_breakdown_id_cas_breakdowns_id_fk" FOREIGN KEY ("breakdown_id") REFERENCES "public"."cas_breakdowns"("id");
--> statement-breakpoint
ALTER TABLE "cas_breakdowns" ADD CONSTRAINT "cas_breakdowns_equipment_id_cas_equipment_id_fk" FOREIGN KEY ("equipment_id") REFERENCES "public"."cas_equipment"("id");
--> statement-breakpoint
ALTER TABLE "cas_equipment" ADD CONSTRAINT "cas_equipment_area_id_cas_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."cas_areas"("id");
--> statement-breakpoint
ALTER TABLE "cas_import_rows" ADD CONSTRAINT "cas_import_rows_batch_id_cas_import_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."cas_import_batches"("id");
--> statement-breakpoint
ALTER TABLE "cas_readings" ADD CONSTRAINT "cas_readings_session_id_cas_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."cas_sessions"("id");
--> statement-breakpoint
ALTER TABLE "cas_readings" ADD CONSTRAINT "cas_readings_equipment_id_cas_equipment_id_fk" FOREIGN KEY ("equipment_id") REFERENCES "public"."cas_equipment"("id");
--> statement-breakpoint
ALTER TABLE "cas_session_revisions" ADD CONSTRAINT "cas_session_revisions_session_id_cas_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."cas_sessions"("id");
--> statement-breakpoint
ALTER TABLE "cas_watchlist_updates" ADD CONSTRAINT "cas_watchlist_updates_watchlist_id_cas_watchlist_id_fk" FOREIGN KEY ("watchlist_id") REFERENCES "public"."cas_watchlist"("id");
