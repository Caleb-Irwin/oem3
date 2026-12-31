# Connect Claude web to OEM3

The connector runs inside the Bun backend. Claude web requires a public HTTPS endpoint.

## Setup on Railway

1. If upgrading a previously provisioned role, use its existing password for the first startup so OEM3 can verify it before managing it. For a new installation, generate a random password with `openssl rand -hex 32`. Add it as **MCP_DATABASE_PASSWORD** on the OEM3 service in Railway and deploy. Use 32–128 base64url characters. Leave it unset to keep MCP disabled.
2. After migrations, OEM3 reads RAILWAY_PUBLIC_DOMAIN and POSTGRESQL, configures the dedicated PostgreSQL login `oem3_agent`, synchronizes its reporting grants and verifies the connection. No provisioning command is needed. The application database login needs privileges to create and manage this role and grant table reads. Reserve the role for one OEM3 database per cluster. Changing the password and redeploying rotates the managed login.
3. Open **Workflows → AI & Integrations** to check the reporting connection. The website starts first. MCP retries startup after 2, 8 and 30 seconds. While unavailable the configured connector returns 503. Health checks share a 30-second cache. Admins see the failed step. Correct the configuration and restart. Requests to /mcp without a token return 401 when enabled. Railway must forward X-Real-IP through its public edge.
4. In **Admin Panel**, set each user's maximum MCP access and save. All users start disabled, including admins. Migration 0148 clears previous grants. MCP_USERS and MCP_DATABASE_URL are no longer used.
5. In [Claude's custom connector settings](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp), add the Web connector at `https://oem3.example.com/mcp` using your actual origin. Choose OAuth and **Your own OAuth client**, enter client ID `oem3-claude` and leave the secret blank. The fixed redirect is `https://claude.ai/api/mcp/auth_callback`. Each user signs in with their own OEM3 account and chooses access. Open Workflows → AI & Integrations in OEM3 for copyable settings, examples, and per-connection revocation.
6. Ask Claude to read guide.overview and guide.freshness and compare priceChanges.pendingCount to a full SQL count including flyers. Check the result against OEM3. Start with a small report to confirm file creation in your Claude plan. This connector returns JSON text. Large results need SQL aggregation or pagination. It does not transfer spreadsheets directly to Claude's code environment.

Outside Railway, set MCP_ORIGIN to the public HTTPS origin. It also overrides the Railway domain for custom domains. Forward /mcp, /authorize, /token, /revoke and /.well-known routes to the same backend. Local development defaults to http://localhost:3000 with DEV=TRUE.

## Access and operations

Disabling a user revokes their grants. Lowering the maximum to read only permanently downgrades existing grants. Increasing it does not upgrade existing connections. Viewer accounts have read tools only. General and admin users can opt into read and write during authorization. Read only is the default. Access is capped by both the current role and the choice stored on each grant. Refresh does not change the choice. Revoke and reconnect to change it. Public, missing and disabled accounts cannot use tools. All connected accounts can read every reporting table, including private label sheets. The [agent guide](src/mcp/AGENT.md) explains data semantics and update delays.

Removing MCP_DATABASE_PASSWORD stops the connector but preserves the database login. To retire that login too, run `ALTER ROLE oem3_agent NOLOGIN` as the database administrator. Restore LOGIN before re-enabling the connector.

The five tools are search_docs, get_docs, trpc_query, trpc_mutate and query_db. The live router and its access metadata determine procedure exposure. New viewer and general procedures are exposed by default. Review side effects when adding queries. Subscriptions, admin and login routes, navigation state queries and the image cache fetch are omitted. The application remains responsible for procedure validation and business rules. The MCP route never accepts application session tokens.

Mutations include live Shopify changes, file deletion and bulk price approval. Keep Claude's tool approval prompt enabled. The confirmed field is an assertion by the client. OEM3 has no separate human approval screen. The mcp_actions table records username, UUID, procedure, input digest, start time and outcome. A duplicate request ID never re-runs the operation. A started record after interruption requires reconciliation. A returned worker request does not guarantee that work completed. Check worker status and resulting records.

OAuth uses a public client with S256 PKCE. Access tokens last one hour. Refresh rotates both tokens and renews the 30-day expiry. Only digests are stored. Revoke from AI & Integrations or via /revoke, delete the account, change its password through OEM3 user management, or use invalidateAll to revoke all grants. To revoke one account directly, delete its rows from mcp_grants by username. When rotating ADMIN_PASSWORD in the environment, also revoke the admin account’s existing connections.

Reporting uses a separate connection per call, up to two concurrent calls. Only listed business tables are granted. Each entry accepts one SELECT with common report functions. A batch of up to ten named queries shares one repeatable-read snapshot and one result and time budget. PostgreSQL enforces read-only transactions. The statement timeout is 15 seconds with an 18-second client deadline. Results stop at 5,000 rows or approximately 96 KB and mark truncation. The general tool reply limit is 120 KB. Data from separate calls may change during refresh.

The existing tools accept up to 20 documentation searches or lookups, 20 ordered tRPC queries, or 50 ordered mutations. Writes use one confirmation and unique request ID per action. By default a failure skips the remaining actions. Earlier commits persist. Set stopOnError to false for independent operations. See guide.batches for payloads and limits.

## Local verification

Run `bun test` and `bunx tsc --noEmit` in server. For local verification set MCP_DATABASE_PASSWORD in the ignored server/.env.local, start development on localhost:3000 with the Compose database on localhost:5555, then run `bun src/mcp/smoke.ts` from server. The smoke test creates disposable general and admin users and draft orders, verifies permission changes, reports, batches, OAuth and revocation, then cleans up. It intercepts the OAuth redirect locally and never contacts Claude or triggers a Shopify action.
