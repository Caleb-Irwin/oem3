import { sql } from 'drizzle-orm';
import { TRPCError } from '@trpc/server';
import { db } from '../db';
import { appRouter } from '../appRouter';
import type { jwtFields } from '../routers/user';
import { digest } from './auth';
import { AgentError } from './report';
import { docs } from './catalog';
import { registeredWorkersSummary } from '../utils/managedWorker';

export const workers = () =>
	[...registeredWorkersSummary.info.values()]
		.filter((w) => w.status.running || w.queueSize || w.status.error)
		.map((w) => ({
			name: w.name,
			queued: w.queueSize,
			running: w.status.running,
			progress: w.status.progress,
			error: w.status.error
		}));

export async function call(
	user: jwtFields,
	path: string,
	input: unknown,
	write?: { requestId: string; confirmed: boolean },
	pendingUnifiers?: Map<string, () => void>
) {
	const entry = docs(user.permissionLevel === 'general').get(path);
	if (entry.kind !== (write ? 'mutation' : 'query'))
		throw new AgentError('Wrong tool for this procedure');
	const caller = appRouter.createCaller({ user, pendingUnifiers });
	// Resolve only exact names from the live tRPC registry, never caller-supplied object properties.
	const invoke = () =>
		(caller as unknown as Record<string, (input: unknown) => Promise<unknown>>)[path](input);
	const run = async () => {
		try {
			return await invoke();
		} catch (e) {
			if (e instanceof TRPCError && e.code !== 'INTERNAL_SERVER_ERROR')
				throw new AgentError(e.code + ' ' + e.message.slice(0, 700));
			throw e;
		}
	};
	if (!write) return run();
	if (!write.confirmed)
		throw new AgentError('Ask the user to confirm this exact action before submitting it.');
	const username = user.username,
		id = write.requestId;
	const hash = digest(JSON.stringify([path, input]));
	const inserted =
		await db.execute(sql`insert into mcp_actions (username,request_id,procedure,input_hash)
   values (${username},${id},${path},${hash}) on conflict do nothing returning request_id`);
	if (!inserted.length) {
		const [row] = await db.execute(
			sql`select outcome,input_hash from mcp_actions where username=${username} and request_id=${id}`
		);
		if (row['input_hash'] !== hash)
			throw new AgentError('Request ID already used for different input.');
		return {
			duplicate: true,
			outcome: row['outcome'],
			instruction: 'No retry executed. Verify state before further action.'
		};
	}
	let outcome = 'failed';
	try {
		const result = await run();
		outcome = 'returned';
		return {
			requestId: id,
			result: result ?? null,
			workers: workers(),
			instruction: 'Call returned. Check downstream work per guide.freshness.'
		};
	} finally {
		await db.execute(
			sql`update mcp_actions set outcome=${outcome} where username=${username} and request_id=${id}`
		);
	}
}
