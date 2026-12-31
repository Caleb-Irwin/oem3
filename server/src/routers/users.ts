import { z } from 'zod';
import { db } from '../db';
import { adminProcedure, router } from '../trpc';
import { mcpAccessSchema, permissionLevelEnumZod, users } from './users.table';
import { TRPCError } from '@trpc/server';
import { eq, sql } from 'drizzle-orm';
import { eventSubscription } from '../utils/eventSubscription';
import { effectiveAccess } from '../mcp/config';
import { usersKv } from '../utils/kv';

const { update, createSub } = eventSubscription();

export const usersRouter = router({
	all: adminProcedure.query(async () => {
		return await db.query.users.findMany({ columns: { passwordHash: false } });
	}),
	allSub: createSub(async ({ ctx }) => {
		if (ctx.user.permissionLevel !== 'admin') throw new TRPCError({ code: 'UNAUTHORIZED' });
		return await db.query.users.findMany({ columns: { passwordHash: false } });
	}),
	setMcpAccess: adminProcedure
		.input(z.object({ username: z.string(), access: mcpAccessSchema }))
		.mutation(async ({ input: { username, access } }) => {
			await db.transaction(async (tx) => {
				const [account] = await tx
					.select()
					.from(users)
					.where(eq(users.username, username))
					.for('update');
				if (!account) throw new TRPCError({ code: 'NOT_FOUND' });
				if (effectiveAccess(account.permissionLevel, access) !== access)
					throw new TRPCError({ code: 'BAD_REQUEST', message: 'Access exceeds the account role.' });
				await tx.update(users).set({ mcpAccess: access }).where(eq(users.username, username));
				if (access === 'disabled')
					await tx.execute(sql`delete from mcp_grants where username=${username}`);
				if (access === 'read')
					await tx.execute(sql`update mcp_grants set can_write=false where username=${username}`);
			});
			update();
		}),
	create: adminProcedure
		.input(
			z.object({
				username: z.string().min(3, 'Username must be at least 3 characters').toLowerCase(),
				password: z.string().min(8, 'Password must be at least 8 characters'),
				permissionLevel: permissionLevelEnumZod
			})
		)
		.mutation(async (opts) => {
			const res = await db.query.users.findFirst({
				where: (users, { eq }) => eq(users.username, opts.input.username)
			});

			if (res || opts.input.username === 'admin')
				throw new TRPCError({
					code: 'BAD_REQUEST',
					message: 'Username Already Taken'
				});

			await db.insert(users).values({
				username: opts.input.username,
				passwordHash: await Bun.password.hash(opts.input.password),
				permissionLevel: opts.input.permissionLevel
			});
			update();
		}),
	changePassword: adminProcedure
		.input(
			z.object({
				username: z.string(),
				password: z.string().min(8, 'Password must be at least 8 characters')
			})
		)
		.mutation(async ({ input: { username, password } }) => {
			const user = await db.query.users.findFirst({
				where: (users, { eq }) => eq(users.username, username)
			});

			if (!user) throw new TRPCError({ code: 'NOT_FOUND', message: 'User not found' });

			await db.transaction(async (tx) => {
				await tx
					.update(users)
					.set({ passwordHash: await Bun.password.hash(password) })
					.where(eq(users.username, username));
				await tx.execute(sql`delete from mcp_grants where username=${username}`);
			});
		}),
	delete: adminProcedure
		.input(z.object({ username: z.string() }))
		.mutation(async ({ input: { username } }) => {
			await db.delete(users).where(eq(users.username, username));
			update();
		}),
	invalidateAll: adminProcedure.mutation(async () => {
		await db.execute(sql`delete from mcp_grants`);
		await usersKv.set('onlyValidAfterSeconds', Math.round(Date.now() / 1000).toString());
	})
});
