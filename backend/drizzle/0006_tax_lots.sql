CREATE TABLE "tax_lots" (
	"id" serial PRIMARY KEY NOT NULL,
	"import_file_id" integer NOT NULL,
	"as_of_date" date NOT NULL,
	"account_id" integer NOT NULL,
	"instrument_id" integer NOT NULL,
	"quantity" numeric NOT NULL,
	"cost_basis" numeric NOT NULL,
	"original_investment" numeric,
	"price" numeric,
	"market_value" numeric,
	"open_date" date,
	"holding_term" text,
	"source_row" integer NOT NULL,
	"raw" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tax_lots" ADD CONSTRAINT "tax_lots_import_file_id_import_files_id_fk" FOREIGN KEY ("import_file_id") REFERENCES "public"."import_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_lots" ADD CONSTRAINT "tax_lots_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_lots" ADD CONSTRAINT "tax_lots_instrument_id_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "public"."instruments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tax_lots_as_of_idx" ON "tax_lots" USING btree ("as_of_date");--> statement-breakpoint
CREATE INDEX "tax_lots_import_idx" ON "tax_lots" USING btree ("import_file_id");