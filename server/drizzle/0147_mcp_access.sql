ALTER TABLE mcp_grants
  ADD COLUMN can_write boolean NOT NULL DEFAULT false,
  ADD COLUMN connected_at timestamptz;
--> statement-breakpoint
CREATE INDEX mcp_grants_username_idx ON mcp_grants (username);
