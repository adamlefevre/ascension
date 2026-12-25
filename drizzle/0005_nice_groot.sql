CREATE TABLE "partner_access" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"code_hash" text,
	"code_expires_at" timestamp with time zone,
	"grant_id" uuid,
	"connected_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "partner_tokens" (
	"hash" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"grant_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"redirect_uri" text,
	"code_challenge" text,
	"expires_at" timestamp with time zone NOT NULL
);
