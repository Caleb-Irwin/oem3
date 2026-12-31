import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db';
import { clientId, allowedUsers } from '../mcp/config';
import { router, viewerProcedure } from '../trpc';

// Account controls are available in the web app only. Never return grant secrets.
export const integrationsRouter = router({
	get: viewerProcedure.query(async ({ ctx: { user } }) => {
		const endpoint = process.env['MCP_ORIGIN']
			? new URL('/mcp', process.env['MCP_ORIGIN']).href
			: null;
		const grants = await db.execute<{
			id: string;
			resource: string;
			can_write: boolean;
			connected: string | null;
			expires: string;
		}>(sql`
 select id,resource,can_write,connected_at::text as connected,expires::text as expires
 from mcp_grants where username=${user.username} and refresh_hash is not null and expires>now()
 order by connected_at desc nulls last`);
		return {
			endpoint,
			clientId,
			allowed: allowedUsers.has(user.username),
			connections: grants.map((row) => ({
				id: row.id,
				resource: row.resource,
				write: row.can_write,
				connected: row.connected ? Date.parse(row.connected) : null,
				expires: Date.parse(row.expires)
			}))
		};
	}),
	revoke: viewerProcedure
		.input(z.object({ id: z.string().uuid() }))
		.mutation(async ({ ctx, input }) => {
			await db.execute(
				sql`delete from mcp_grants where id=${input.id} and username=${ctx.user.username}`
			);
		})
});
