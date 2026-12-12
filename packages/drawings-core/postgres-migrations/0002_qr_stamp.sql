ALTER TABLE "drawing_revisions" ADD COLUMN "verify_token" varchar(64) COLLATE "C";--> statement-breakpoint
ALTER TABLE "drawing_revisions" ADD COLUMN "stamp_x" double precision;--> statement-breakpoint
ALTER TABLE "drawing_revisions" ADD COLUMN "stamp_y" double precision;--> statement-breakpoint
ALTER TABLE "drawing_revisions" ADD COLUMN "stamp_scale" varchar(8) COLLATE "public"."plant_ci";--> statement-breakpoint
CREATE UNIQUE INDEX "drawing_revisions_verify_token_uq" ON "drawing_revisions" USING btree ("verify_token") WHERE "drawing_revisions"."verify_token" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "drawing_revisions" ADD CONSTRAINT "drawing_revisions_stamp_x_ck" CHECK ("drawing_revisions"."stamp_x" BETWEEN 0 AND 1);--> statement-breakpoint
ALTER TABLE "drawing_revisions" ADD CONSTRAINT "drawing_revisions_stamp_y_ck" CHECK ("drawing_revisions"."stamp_y" BETWEEN 0 AND 1);--> statement-breakpoint
ALTER TABLE "drawing_revisions" ADD CONSTRAINT "drawing_revisions_stamp_scale_ck" CHECK ("drawing_revisions"."stamp_scale" IN ('sm','md','lg'));