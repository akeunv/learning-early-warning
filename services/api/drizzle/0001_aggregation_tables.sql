CREATE TYPE "public"."aggregation_run_status" AS ENUM('succeeded', 'failed');--> statement-breakpoint
CREATE TABLE "aggregation_run" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"activity_date" date NOT NULL,
	"status" "aggregation_run_status" NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL,
	"events_read" integer,
	"rows_written" integer,
	"events_skipped" integer
);
--> statement-breakpoint
CREATE TABLE "daily_activity" (
	"learner_id" uuid NOT NULL,
	"material_id" uuid NOT NULL,
	"activity_date" date NOT NULL,
	"click_count" integer NOT NULL,
	CONSTRAINT "daily_activity_learner_id_material_id_activity_date_pk" PRIMARY KEY("learner_id","material_id","activity_date")
);
--> statement-breakpoint
ALTER TABLE "daily_activity" ADD CONSTRAINT "daily_activity_learner_id_learner_id_fk" FOREIGN KEY ("learner_id") REFERENCES "public"."learner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_activity" ADD CONSTRAINT "daily_activity_material_id_material_id_fk" FOREIGN KEY ("material_id") REFERENCES "public"."material"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "aggregation_run_activity_date_started_at_index" ON "aggregation_run" USING btree ("activity_date","started_at");--> statement-breakpoint
CREATE INDEX "daily_activity_activity_date_index" ON "daily_activity" USING btree ("activity_date");