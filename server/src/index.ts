import polka from 'polka';
import * as trpcExpress from '@trpc/server/adapters/express';
import { createContext } from './trpc';
import { kit } from './kitMiddleware';
import { PORT, DEV } from './config';
import { startConnector } from './mcp/provision';
import { migrate } from './db';
import { WebSocketServer } from 'ws';
import { applyWSSHandler } from '@trpc/server/adapters/ws';

await migrate();

// Router initialization reads persisted worker state, so the schema must exist first.
const { appRouter } = await import('./appRouter');

const app = polka();
let mcp: Awaited<ReturnType<typeof startConnector>> = null;
const mcpPaths = new Set([
	'/mcp',
	'/authorize',
	'/token',
	'/revoke',
	'/.well-known/oauth-authorization-server',
	'/.well-known/oauth-protected-resource/mcp'
]);

app.use('/', (req, res, next) => {
	if (
		process.env['MCP_DATABASE_PASSWORD'] &&
		(mcpPaths.has(req.path) || req.path.startsWith('/mcp/files/'))
	) {
		if (mcp) mcp(req, res);
		else {
			res.writeHead(503, { 'Retry-After': '10', 'Cache-Control': 'no-store' });
			res.end('MCP is temporarily unavailable');
		}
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
	void startConnector().then((service) => {
		mcp = service;
	});
	console.log(`Running on port ${PORT} in ${DEV ? 'DEV' : 'PROD'} mode`);
});

const wss = new WebSocketServer({ server: app.server, path: '/trpc' });
applyWSSHandler<AppRouter>({
	wss,
	router: appRouter,
	createContext
});

console.log('Bun Version: ' + Bun.version);
