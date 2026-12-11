CREATE TABLE "prediction_run" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"course_run_id" uuid NOT NULL,
	"as_of_date" date NOT NULL,
	"model_version" text NOT NULL,
	"learner_count" integer NOT NULL,
	"new_prediction_count" integer NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "risk_prediction" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"learner_id" uuid NOT NULL,
	"course_run_id" uuid NOT NULL,
	"as_of_date" date NOT NULL,
	"model_version" text NOT NULL,
	"risk_score" double precision NOT NULL,
	"features" jsonb NOT NULL,
	"risk_reasons" jsonb NOT NULL,
	"predicted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "risk_prediction_enrollment_id_as_of_date_model_version_unique" UNIQUE("enrollment_id","as_of_date","model_version"),
	CONSTRAINT "risk_prediction_risk_score_range" CHECK ("risk_prediction"."risk_score" >= 0 and "risk_prediction"."risk_score" <= 1)
);
--> statement-breakpoint
ALTER TABLE "prediction_run" ADD CONSTRAINT "prediction_run_course_run_id_course_run_id_fk" FOREIGN KEY ("course_run_id") REFERENCES "public"."course_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_prediction" ADD CONSTRAINT "risk_prediction_enrollment_id_enrollment_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_prediction" ADD CONSTRAINT "risk_prediction_learner_id_learner_id_fk" FOREIGN KEY ("learner_id") REFERENCES "public"."learner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_prediction" ADD CONSTRAINT "risk_prediction_course_run_id_course_run_id_fk" FOREIGN KEY ("course_run_id") REFERENCES "public"."course_run"("id") ON DELETE no action ON UPDATE no action;