ALTER TABLE "channel_identifiers" ADD COLUMN "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL;
--> statement-breakpoint
ALTER TABLE "channel_identifiers" RENAME COLUMN "external_id" TO "external_user_id";
--> statement-breakpoint
ALTER TABLE "channel_identifiers" DROP CONSTRAINT "channel_identifiers_platform_check";
--> statement-breakpoint
DROP INDEX "channel_identifiers_platform_external_id_idx";
--> statement-breakpoint
CREATE UNIQUE INDEX "channel_identifiers_platform_external_user_id_idx" ON "channel_identifiers" USING btree ("platform","external_user_id");
