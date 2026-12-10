CREATE COLLATION "public"."plant_ci" (provider = icu, locale = 'und-u-ks-level1', deterministic = false);
--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"account_id" varchar(255) COLLATE "public"."plant_ci" NOT NULL,
	"provider_id" varchar(255) COLLATE "public"."plant_ci" NOT NULL,
	"user_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"access_token" text COLLATE "public"."plant_ci",
	"refresh_token" text COLLATE "public"."plant_ci",
	"id_token" text COLLATE "public"."plant_ci",
	"access_token_expires_at" timestamp (3) with time zone,
	"refresh_token_expires_at" timestamp (3) with time zone,
	"scope" text COLLATE "public"."plant_ci",
	"password" text COLLATE "public"."plant_ci",
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "applications" (
	"id" varchar(64) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"name" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"status" varchar(16) COLLATE "public"."plant_ci" NOT NULL,
	"path" varchar(100) COLLATE "public"."plant_ci"
);
--> statement-breakpoint
CREATE TABLE "auth_audit" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"actor_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"actor_name" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"action" varchar(64) COLLATE "public"."plant_ci" NOT NULL,
	"target_id" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"details" text COLLATE "public"."plant_ci" NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "data_migrations" (
	"id" varchar(100) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"completed_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_grants" (
	"user_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"app_id" varchar(64) COLLATE "public"."plant_ci" NOT NULL,
	"role" varchar(16) COLLATE "public"."plant_ci" NOT NULL,
	"equipment" text COLLATE "public"."plant_ci" NOT NULL,
	"scope" text COLLATE "public"."plant_ci",
	CONSTRAINT "app_grants_user_id_app_id_pk" PRIMARY KEY("user_id","app_id")
);
--> statement-breakpoint
CREATE TABLE "login_attempts" (
	"attempt_key" varchar(64) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"attempts" integer NOT NULL,
	"reset_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"token" varchar(255) COLLATE "public"."plant_ci" NOT NULL,
	"user_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	"ip_address" varchar(64) COLLATE "public"."plant_ci",
	"user_agent" text COLLATE "public"."plant_ci",
	CONSTRAINT "sessions_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"name" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"email" varchar(254) COLLATE "public"."plant_ci" NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text COLLATE "public"."plant_ci",
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	"position" varchar(100) COLLATE "public"."plant_ci" DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"portal_admin" boolean DEFAULT false NOT NULL,
	"must_change_password" boolean DEFAULT true NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verifications" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"identifier" varchar(255) COLLATE "public"."plant_ci" NOT NULL,
	"value" text COLLATE "public"."plant_ci" NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_grants" ADD CONSTRAINT "app_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_grants" ADD CONSTRAINT "app_grants_app_id_applications_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."applications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_user_idx" ON "accounts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "auth_audit_time_idx" ON "auth_audit" USING btree ("created_at","id");--> statement-breakpoint
CREATE INDEX "session_user_idx" ON "sessions" USING btree ("user_id");