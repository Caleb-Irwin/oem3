# Connect Claude web to OEM3

The connector runs inside the Bun backend. Leave MCP_ORIGIN unset to disable the connector. Use the public HTTPS origin of OEM3 in production. Local development uses http://localhost:3000 through the backend, not the Vite port. Claude web needs a remotely reachable HTTPS endpoint.

## Setup

1. Install dependencies in server with `bun install --frozen-lockfile`. Start the backend once to migrate the database through 0147. Existing grants become read-only until explicitly reauthorized. No connector credentials are seeded.
2. Set the three variables below in the server environment. Specify the database name even if the application URL omitted it. Use the same database host, port, TLS settings and database as POSTGRESQL. Generate the reporting password locally, for example with `openssl rand -hex 32`. Keep the credentials in the deployment secret store or ignored server/.env.local.
3. From server run `bun src/mcp/provision.ts` with both database URLs available. The provisioning login needs permission to create the dedicated role and grant table reads. On subsequent runs the script refreshes grants on this dedicated role and leaves its password unchanged. Use a dedicated role per database cluster. Re-run after changing the reporting table list. Never share this role with other applications.
4. Restart the backend with the connector environment. Check `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server` on the same origin. A request to `/mcp` without a token should receive HTTP 401. On Railway the OAuth rate limiter uses the edge’s X-Real-IP header. Ensure all public traffic comes through that proxy. Forward the Authorization header and the root OAuth routes /authorize, /token and /revoke through the deployment proxy.
5. In [Claude's custom connector settings](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp), add the Web connector at `https://oem3.example.com/mcp` using your actual origin. Choose OAuth and **Your own OAuth client**, enter client ID `oem3-claude` and leave the secret blank. The fixed redirect is `https://claude.ai/api/mcp/auth_callback`. Each user signs in with their own OEM3 account and chooses access. Open Workflows → AI & Integrations in OEM3 for copyable settings, examples, and per-connection revocation.
6. Ask Claude to read guide.overview and guide.freshness and compare priceChanges.pendingCount to a full SQL count including flyers. Check the result against OEM3. Start with a small report to confirm file creation in your Claude plan. This connector returns JSON text. Large results need SQL aggregation or pagination. It does not transfer spreadsheets directly to Claude's code environment.

```env
MCP_ORIGIN=https://oem3.example.com
MCP_USERS=admin,owner
MCP_DATABASE_URL=postgres://oem3_agent:REPLACE_WITH_RANDOM_PASSWORD@db:5432/postgres
```

## Access and operations

MCP_USERS is a comma-separated list of trusted OEM3 usernames. Viewer accounts have read tools only. General and admin users can opt into read and write during authorization. Read only is the default. Access is capped by both the current role and the choice stored on each grant. Refresh does not change the choice. Revoke and reconnect to change it. Public, missing and unlisted accounts cannot use tools. All connected accounts can read every reporting table, including private label sheets. The [agent guide](src/mcp/AGENT.md) explains data semantics and update delays.

The five tools are search_docs, get_docs, trpc_query, trpc_mutate and query_db. The live router and its access metadata determine procedure exposure. New viewer and general procedures are exposed by default. Review side effects when adding queries. Subscriptions, admin and login routes, navigation state queries and the image cache fetch are omitted. The application remains responsible for procedure validation and business rules. The MCP route never accepts application session tokens.

Mutations include live Shopify changes, file deletion and bulk price approval. Keep Claude's tool approval prompt enabled. The confirmed field is an assertion by the client. OEM3 has no separate human approval screen. The mcp_actions table records username, UUID, procedure, input digest, start time and outcome. A duplicate request ID never re-runs the operation. A started record after interruption requires reconciliation. A returned worker request does not guarantee that work completed. Check worker status and resulting records.

OAuth uses a public client with S256 PKCE. Access tokens last one hour. Refresh rotates both tokens and renews the 30-day expiry. Only digests are stored. Revoke from AI & Integrations or via /revoke, delete the account, change its password through OEM3 user management, or use invalidateAll to revoke all grants. To revoke one account directly, delete its rows from mcp_grants by username. When rotating ADMIN_PASSWORD in the environment, also revoke the admin account’s existing connections. Restart after changing the allowlist. Removing a name blocks access while absent. Delete old grants before re-enabling it.

Reporting uses a separate connection per call, up to two concurrent calls. Only listed business tables are granted. Each entry accepts one SELECT with common report functions. A batch of up to ten named queries shares one repeatable-read snapshot and one result and time budget. PostgreSQL enforces read-only transactions. The statement timeout is 15 seconds with an 18-second client deadline. Results stop at 5,000 rows or approximately 96 KB and mark truncation. The general tool reply limit is 120 KB. Data from separate calls may change during refresh.

The existing tools accept up to 20 documentation searches or lookups, 20 ordered tRPC queries, or 50 ordered mutations. Writes use one confirmation and unique request ID per action. By default a failure skips the remaining actions. Earlier commits persist. Set stopOnError to false for independent operations. See guide.batches for payloads and limits.

## Local verification

Run `bun test` and `bunx tsc --noEmit` in server. To exercise OAuth and all tools, temporarily add `oem3-mcp-test` to MCP_USERS on the localhost:3000 development server with the Compose database on localhost:5555. Restart and run `bun src/mcp/smoke.ts` from server. It inserts a disposable account and draft orders, checks the reader's actual column access against the generated docs, runs every guide query, checks refresh and revocation and cleans up. Remove the test name and restart afterwards. The test intercepts the OAuth redirect locally. It never contacts Claude or triggers a Shopify action.
