CREATE TABLE "channel_identifiers" (
	"platform" text NOT NULL,
	"external_id" text NOT NULL,
	"clerk_user_id" text NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_identifiers_platform_check" CHECK ("channel_identifiers"."platform" = 'telegram')
);
--> statement-breakpoint
CREATE INDEX "channel_identifiers_platform_external_id_idx" ON "channel_identifiers" USING btree ("platform","external_id");