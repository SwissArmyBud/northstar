ALTER TABLE "instruments" ADD COLUMN "market_source" text;--> statement-breakpoint
UPDATE "instruments" SET "market_source" = 'alpaca' WHERE "market_symbol" IS NOT NULL;
