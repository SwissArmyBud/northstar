CREATE TABLE "corporate_actions" (
	"id" serial PRIMARY KEY NOT NULL,
	"instrument_id" integer NOT NULL,
	"source" text DEFAULT 'alpaca' NOT NULL,
	"source_id" text NOT NULL,
	"type" text NOT NULL,
	"cusip" text,
	"ex_date" date NOT NULL,
	"record_date" date,
	"payable_date" date,
	"process_date" date,
	"rate" numeric,
	"special" boolean,
	"old_rate" numeric,
	"new_rate" numeric,
	"raw" jsonb NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "market_data_status" (
	"instrument_id" integer PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"message" text,
	"feed" text,
	"history_from" date,
	"first_bar_date" date,
	"last_bar_date" date,
	"bar_count" integer DEFAULT 0 NOT NULL,
	"last_attempt_at" timestamp with time zone NOT NULL,
	"last_success_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "market_prices" (
	"id" serial PRIMARY KEY NOT NULL,
	"instrument_id" integer NOT NULL,
	"price_date" date NOT NULL,
	"open" numeric NOT NULL,
	"high" numeric NOT NULL,
	"low" numeric NOT NULL,
	"close" numeric NOT NULL,
	"volume" numeric NOT NULL,
	"vwap" numeric,
	"trade_count" integer,
	"source" text DEFAULT 'alpaca' NOT NULL,
	"feed" text NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "corporate_actions" ADD CONSTRAINT "corporate_actions_instrument_id_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "public"."instruments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_data_status" ADD CONSTRAINT "market_data_status_instrument_id_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "public"."instruments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_prices" ADD CONSTRAINT "market_prices_instrument_id_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "public"."instruments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "corporate_actions_source_uq" ON "corporate_actions" USING btree ("source","source_id");--> statement-breakpoint
CREATE INDEX "corporate_actions_instrument_ex_idx" ON "corporate_actions" USING btree ("instrument_id","ex_date");--> statement-breakpoint
CREATE UNIQUE INDEX "market_prices_instrument_date_uq" ON "market_prices" USING btree ("instrument_id","price_date");