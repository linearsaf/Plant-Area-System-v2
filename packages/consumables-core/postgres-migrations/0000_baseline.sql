CREATE COLLATION "public"."plant_ci" (provider = icu, locale = 'und-u-ks-level1', deterministic = false);
--> statement-breakpoint
CREATE TABLE "consumables_audit" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"actor_id" varchar(64) COLLATE "public"."plant_ci" NOT NULL,
	"actor_name" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"action" varchar(64) COLLATE "public"."plant_ci" NOT NULL,
	"target_id" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"details" text COLLATE "public"."plant_ci" NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock_document_sequences" (
	"type" varchar(16) COLLATE "public"."plant_ci" NOT NULL,
	"year" integer NOT NULL,
	"last_value" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "stock_document_sequences_type_year_pk" PRIMARY KEY("type","year")
);
--> statement-breakpoint
CREATE TABLE "stock_documents" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"number" varchar(30) COLLATE "public"."plant_ci" NOT NULL,
	"type" varchar(16) COLLATE "public"."plant_ci" NOT NULL,
	"location_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"location_name" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"hec" varchar(20) COLLATE "public"."plant_ci" DEFAULT '' NOT NULL,
	"wo" varchar(100) COLLATE "public"."plant_ci" DEFAULT '' NOT NULL,
	"note" varchar(500) COLLATE "public"."plant_ci" DEFAULT '' NOT NULL,
	"channel" varchar(10) COLLATE "public"."plant_ci" NOT NULL,
	"requester_name" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"requester_nik" varchar(30) COLLATE "public"."plant_ci" DEFAULT '' NOT NULL,
	"source_ref" varchar(100) COLLATE "public"."plant_ci" DEFAULT '' NOT NULL,
	"reservation_no" varchar(30) COLLATE "public"."plant_ci" DEFAULT '' NOT NULL,
	"equipment_no" varchar(100) COLLATE "public"."plant_ci" DEFAULT '' NOT NULL,
	"functional_location" varchar(100) COLLATE "public"."plant_ci" DEFAULT '' NOT NULL,
	"cost_center" varchar(40) COLLATE "public"."plant_ci" DEFAULT '' NOT NULL,
	"required_date" date,
	"line_count" integer NOT NULL,
	"actor_id" varchar(64) COLLATE "public"."plant_ci" NOT NULL,
	"actor_name" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "stock_documents_number_unique" UNIQUE("number")
);
--> statement-breakpoint
CREATE TABLE "stock_idempotency" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"actor_id" varchar(64) COLLATE "public"."plant_ci" NOT NULL,
	"request_key" varchar(128) COLLATE "public"."plant_ci" NOT NULL,
	"payload_hash" varchar(64) COLLATE "public"."plant_ci" NOT NULL,
	"movement_id" varchar(36) COLLATE "public"."plant_ci",
	"document_id" varchar(36) COLLATE "public"."plant_ci",
	CONSTRAINT "stock_idempotency_one_target" CHECK (("stock_idempotency"."movement_id" IS NOT NULL) <> ("stock_idempotency"."document_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "catalog_imports" (
	"id" varchar(100) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"checksum" varchar(64) COLLATE "public"."plant_ci" NOT NULL,
	"row_count" integer NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"material_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"location_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"rack" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"quantity" numeric(18, 6) DEFAULT '0' NOT NULL,
	"initialized" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "inventory_quantity_nonnegative" CHECK ("inventory"."quantity" >= 0)
);
--> statement-breakpoint
CREATE TABLE "locations" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"name" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "locations_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "materials" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"mmid" varchar(80) COLLATE "public"."plant_ci" NOT NULL,
	"description" varchar(160) COLLATE "public"."plant_ci" NOT NULL,
	"common_name" varchar(160) COLLATE "public"."plant_ci" NOT NULL,
	"unit" varchar(30) COLLATE "public"."plant_ci" NOT NULL,
	"sap_unit" varchar(30) COLLATE "public"."plant_ci" DEFAULT '' NOT NULL,
	"aliases" varchar(500) COLLATE "public"."plant_ci" DEFAULT '' NOT NULL,
	"decimal_allowed" boolean DEFAULT true NOT NULL,
	"conversion_reviewed" boolean DEFAULT true NOT NULL,
	"category" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"mrp_type" varchar(30) COLLATE "public"."plant_ci" NOT NULL,
	"critical" boolean NOT NULL,
	"pack_size" numeric(18, 6),
	"active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"source_batch" varchar(100) COLLATE "public"."plant_ci",
	"source_date" varchar(10) COLLATE "public"."plant_ci",
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "materials_mmid_unique" UNIQUE("mmid")
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"document_id" varchar(36) COLLATE "public"."plant_ci",
	"line_no" integer,
	"common_name" varchar(160) COLLATE "public"."plant_ci",
	"sap_unit" varchar(30) COLLATE "public"."plant_ci",
	"sap_quantity" numeric(18, 6),
	"inventory_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"material_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"location_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"mmid" varchar(80) COLLATE "public"."plant_ci" NOT NULL,
	"description" varchar(160) COLLATE "public"."plant_ci" NOT NULL,
	"unit" varchar(30) COLLATE "public"."plant_ci" NOT NULL,
	"location_name" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"type" varchar(16) COLLATE "public"."plant_ci" NOT NULL,
	"quantity" numeric(18, 6) NOT NULL,
	"balance_after" numeric(18, 6) NOT NULL,
	"packs" integer,
	"pack_size" numeric(18, 6),
	"reference" varchar(200) COLLATE "public"."plant_ci" NOT NULL,
	"wo" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"job" varchar(500) COLLATE "public"."plant_ci" NOT NULL,
	"reason" varchar(500) COLLATE "public"."plant_ci" NOT NULL,
	"actor_id" varchar(64) COLLATE "public"."plant_ci" NOT NULL,
	"actor_name" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "stock_documents" ADD CONSTRAINT "stock_documents_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_idempotency" ADD CONSTRAINT "stock_idempotency_movement_id_stock_movements_id_fk" FOREIGN KEY ("movement_id") REFERENCES "public"."stock_movements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_idempotency" ADD CONSTRAINT "stock_idempotency_document_id_stock_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."stock_documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory" ADD CONSTRAINT "inventory_material_id_materials_id_fk" FOREIGN KEY ("material_id") REFERENCES "public"."materials"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory" ADD CONSTRAINT "inventory_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_document_id_stock_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."stock_documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_inventory_id_inventory_id_fk" FOREIGN KEY ("inventory_id") REFERENCES "public"."inventory"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_material_id_materials_id_fk" FOREIGN KEY ("material_id") REFERENCES "public"."materials"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "consumables_audit_time_idx" ON "consumables_audit" USING btree ("created_at","id");--> statement-breakpoint
CREATE INDEX "document_location_time_idx" ON "stock_documents" USING btree ("location_id","created_at","id");--> statement-breakpoint
CREATE INDEX "document_type_time_idx" ON "stock_documents" USING btree ("type","created_at","id");--> statement-breakpoint
CREATE INDEX "document_hec_idx" ON "stock_documents" USING btree ("hec");--> statement-breakpoint
CREATE INDEX "document_wo_idx" ON "stock_documents" USING btree ("wo");--> statement-breakpoint
CREATE INDEX "document_reservation_idx" ON "stock_documents" USING btree ("reservation_no");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_idempotency_actor_key_uq" ON "stock_idempotency" USING btree ("actor_id","request_key");--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_material_location_uq" ON "inventory" USING btree ("material_id","location_id");--> statement-breakpoint
CREATE INDEX "inventory_location_idx" ON "inventory" USING btree ("location_id","id");--> statement-breakpoint
CREATE INDEX "material_category_idx" ON "materials" USING btree ("category","id");--> statement-breakpoint
CREATE INDEX "movement_location_time_idx" ON "stock_movements" USING btree ("location_id","created_at","id");--> statement-breakpoint
CREATE INDEX "movement_material_idx" ON "stock_movements" USING btree ("material_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "movement_document_line_uq" ON "stock_movements" USING btree ("document_id","line_no");