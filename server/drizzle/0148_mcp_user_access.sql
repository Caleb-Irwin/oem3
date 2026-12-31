CREATE TYPE "public"."mcp_access" AS ENUM('disabled', 'read', 'write');--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "mcp_access" "mcp_access" DEFAULT 'disabled' NOT NULL;--> statement-breakpoint
-- Existing grants were authorized by the former environment allowlist.
DELETE FROM mcp_grants;
