CREATE TABLE mcp_grants (
  id uuid PRIMARY KEY,
  username text NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  resource text NOT NULL,
  challenge text,
  code_hash text UNIQUE,
  access_hash text UNIQUE,
  refresh_hash text UNIQUE,
  access_until timestamptz,
  expires timestamptz NOT NULL
);
--> statement-breakpoint
CREATE TABLE mcp_actions (
  username text NOT NULL,
  request_id text NOT NULL,
  procedure text NOT NULL,
  input_hash text NOT NULL,
  started timestamptz DEFAULT now() NOT NULL,
  outcome text DEFAULT 'started' NOT NULL,
  PRIMARY KEY (username,request_id)
);
