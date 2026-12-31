import polka from 'polka';
import * as trpcExpress from '@trpc/server/adapters/express';
import { createContext } from './trpc';
import { kit } from './kitMiddleware';
import { PORT, DEV } from './config';
import { migrate } from './db';
import { WebSocketServer } from 'ws';
import { applyWSSHandler } from '@trpc/server/adapters/ws';

await migrate();

// Router initialization reads persisted worker state, so the schema must exist first.
const { appRouter } = await import('./appRouter');

const app = polka();
const origin = process.env['MCP_ORIGIN'];
const mcp = origin ? (await import('./mcp')).connector(origin) : null;
const mcpPaths = new Set([
	'/mcp',
	'/authorize',
	'/token',
	'/revoke',
	'/.well-known/oauth-authorization-server',
	'/.well-known/oauth-protected-resource/mcp'
]);

app.use('/', (req, res, next) => {
	if (mcp && mcpPaths.has(req.path)) {
		mcp(req, res);
		return;
	}
	if (req.path.startsWith('/trpc')) {
		next();
		return;
	}
	kit(req, res, next);
});

export type AppRouter = typeof appRouter;

app.use(
	'/trpc',
	trpcExpress.createExpressMiddleware({
		router: appRouter,
		createContext,
		allowBatching: true
	})
);

app.listen(PORT, () => {
	console.log(`Running on port ${PORT} in ${DEV ? 'DEV' : 'PROD'} mode`);
});

const wss = new WebSocketServer({ server: app.server, path: '/trpc' });
applyWSSHandler<AppRouter>({
	wss,
	router: appRouter,
	createContext
});

console.log('Bun Version: ' + Bun.version);
