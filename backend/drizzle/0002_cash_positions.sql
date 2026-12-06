ALTER TABLE "position_snapshots" ALTER COLUMN "quantity" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "import_files" ADD COLUMN "removed_at" timestamp with time zone;