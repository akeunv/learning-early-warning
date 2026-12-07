CREATE TYPE "public"."assessment_type" AS ENUM('TMA', 'CMA', 'Exam');--> statement-breakpoint
CREATE TABLE "assessment" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"course_run_id" uuid NOT NULL,
	"assessment_type" "assessment_type" NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"weight" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "course" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"code" text NOT NULL,
	CONSTRAINT "course_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "course_run" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"course_id" uuid NOT NULL,
	"code" text NOT NULL,
	"start_date" date NOT NULL,
	"length_days" integer NOT NULL,
	CONSTRAINT "course_run_course_id_code_unique" UNIQUE("course_id","code")
);
--> statement-breakpoint
CREATE TABLE "enrollment" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"learner_id" uuid NOT NULL,
	"course_run_id" uuid NOT NULL,
	"registered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"unregistered_at" timestamp with time zone,
	CONSTRAINT "enrollment_learner_id_course_run_id_unique" UNIQUE("learner_id","course_run_id")
);
--> statement-breakpoint
CREATE TABLE "learner" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "material" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"course_run_id" uuid NOT NULL,
	"activity_type" text NOT NULL,
	"title" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "submission" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"assessment_id" uuid NOT NULL,
	"learner_id" uuid NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"score" integer,
	CONSTRAINT "submission_assessment_id_learner_id_unique" UNIQUE("assessment_id","learner_id")
);
--> statement-breakpoint
ALTER TABLE "assessment" ADD CONSTRAINT "assessment_course_run_id_course_run_id_fk" FOREIGN KEY ("course_run_id") REFERENCES "public"."course_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_run" ADD CONSTRAINT "course_run_course_id_course_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."course"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrollment" ADD CONSTRAINT "enrollment_learner_id_learner_id_fk" FOREIGN KEY ("learner_id") REFERENCES "public"."learner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrollment" ADD CONSTRAINT "enrollment_course_run_id_course_run_id_fk" FOREIGN KEY ("course_run_id") REFERENCES "public"."course_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material" ADD CONSTRAINT "material_course_run_id_course_run_id_fk" FOREIGN KEY ("course_run_id") REFERENCES "public"."course_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission" ADD CONSTRAINT "submission_assessment_id_assessment_id_fk" FOREIGN KEY ("assessment_id") REFERENCES "public"."assessment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission" ADD CONSTRAINT "submission_learner_id_learner_id_fk" FOREIGN KEY ("learner_id") REFERENCES "public"."learner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assessment_course_run_id_index" ON "assessment" USING btree ("course_run_id");--> statement-breakpoint
CREATE INDEX "enrollment_course_run_id_index" ON "enrollment" USING btree ("course_run_id");--> statement-breakpoint
CREATE INDEX "material_course_run_id_index" ON "material" USING btree ("course_run_id");--> statement-breakpoint
CREATE INDEX "submission_learner_id_index" ON "submission" USING btree ("learner_id");