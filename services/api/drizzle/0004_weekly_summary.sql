CREATE TABLE "weekly_summary" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"risk_prediction_id" uuid NOT NULL,
	"summary" text NOT NULL,
	"model" text NOT NULL,
	"prompt_version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "weekly_summary_risk_prediction_id_unique" UNIQUE("risk_prediction_id")
);
--> statement-breakpoint
ALTER TABLE "weekly_summary" ADD CONSTRAINT "weekly_summary_risk_prediction_id_risk_prediction_id_fk" FOREIGN KEY ("risk_prediction_id") REFERENCES "public"."risk_prediction"("id") ON DELETE no action ON UPDATE no action;