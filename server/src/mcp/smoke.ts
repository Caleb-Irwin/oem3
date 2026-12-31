// Opt-in integration test against the running local development stack.
import postgres from 'postgres';
import { createTRPCClient, httpLink } from '@trpc/client';
import type { AppRouter } from '../index';
import { strict as assert } from 'node:assert';
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { reportingUrl } from './config';
import { tables } from './tables';
const origin = 'http://localhost:3000';
const username = 'oem3-mcp-test';
const adminName = 'mcp-admin-' + randomUUID();
const password = randomBytes(32).toString('hex');
const database = process.env['POSTGRESQL']!;
assert.equal(new URL(database).host, 'localhost:5555');
assert.ok(process.env['MCP_DATABASE_PASSWORD']);
const db = postgres(database, { max: 1 });
const verifier = randomBytes(32).toString('base64url');
const client_id = 'oem3-claude';
const resource = origin + '/mcp';
const redirect_uri = 'https://claude.ai/api/mcp/auth_callback';
const params = {
	response_type: 'code',
	client_id,
	redirect_uri,
	resource,
	state: 'test',
	code_challenge: createHash('sha256').update(verifier).digest('base64url'),
	code_challenge_method: 'S256'
};
const post = (path: string, body: Record<string, string>) =>
	fetch(origin + path, {
		method: 'POST',
		body: new URLSearchParams(body),
		headers: { origin },
		redirect: 'manual'
	});
let token = '';
let seq = 0;
const rpc = async (method: string, params: object = {}) => {
	const res = await fetch(resource, {
		method: 'POST',
		headers: {
			authorization: 'Bearer ' + token,
			'content-type': 'application/json',
			accept: 'application/json, text/event-stream'
		},
		body: JSON.stringify({ jsonrpc: '2.0', id: ++seq, method, params })
	});
	assert.equal(res.status, 200);
	const data = (await res.json()) as { error?: { message: string }; result: any };
	assert.ok(!data.error, data.error?.message ?? 'RPC error');
	return data.result;
};
const tool = async (name: string, args: object, fail = false) => {
	const r = await rpc('tools/call', { name, arguments: args });
	assert.equal(!!r.isError, fail, r.isError ? r.content[0].text : name);
	if (!fail) return JSON.parse(r.content[0].text);
};
const orderName = 'MCP smoke ' + randomUUID();
await db`insert into users(username,password_hash,"permissionLevel") values(${username},${await Bun.password.hash(password)},'general'),(${adminName},${await Bun.password.hash(password)},'admin')`;
try {
	const form = await fetch(origin + '/authorize?' + new URLSearchParams(params), {
		redirect: 'manual'
	});
	assert.equal(form.status, 200);
	assert.ok((await form.text()).includes('Sign in and authorize'));
	async function connect(write = false) {
		const auth = await post('/authorize', {
			...params,
			username,
			password,
			...(write ? { access: 'write' } : {})
		});
		assert.equal(auth.status, 303);
		const callback = new URL(auth.headers.get('location')!);
		assert.equal(callback.searchParams.get('state'), 'test');
		const code = callback.searchParams.get('code')!;
		const exchange = {
			grant_type: 'authorization_code',
			client_id,
			redirect_uri,
			resource,
			code,
			code_verifier: verifier
		};
		const response = await post('/token', exchange);
		assert.equal(response.status, 200);
		const tokens = (await response.json()) as { access_token: string; refresh_token: string };

		assert.equal((await post('/token', exchange)).status, 400);

		return tokens;
	}
	assert.equal((await post('/authorize', { ...params, username, password })).status, 403);
	let adminJwt = '';
	const admin = createTRPCClient<AppRouter>({
		links: [httpLink({ url: origin + '/trpc', headers: () => ({ authorization: adminJwt }) })]
	});
	adminJwt = (await admin.user.login.mutate({ username: adminName, password })).token;
	assert.ok((await admin.integrations.get.query()).detail);
	const setAccess = (access: 'read' | 'write' | 'disabled') =>
		admin.users.setMcpAccess.mutate({ username, access });
	await setAccess('read');
	assert.equal(
		(await post('/authorize', { ...params, username, password, access: 'write' })).status,
		403
	);
	const readOnly = await connect();
	token = readOnly.access_token;
	assert.equal((await rpc('tools/list')).tools.length, 7);
	const refresh = await post('/token', {
		client_id,
		grant_type: 'refresh_token',
		refresh_token: readOnly.refresh_token,
		resource
	});
	assert.equal(refresh.status, 200);
	token = ((await refresh.json()) as { access_token: string }).access_token;
	assert.equal((await rpc('tools/list')).tools.length, 7);
	assert.ok(
		(await tool('search_docs', { query: '' })).matches.every(
			(e: { kind: string }) => e.kind !== 'mutation'
		)
	);
	const readToken = token;
	await setAccess('write');
	const tokens = await connect(true);
	token = tokens.access_token;
	let jwt = '';
	const web = createTRPCClient<AppRouter>({
		links: [httpLink({ url: origin + '/trpc', headers: () => ({ authorization: jwt }) })]
	});
	jwt = (await web.user.login.mutate({ username, password })).token;
	await assert.rejects(
		web.unified.updateSetting.mutate({
			compoundId: 'unifiedProduct:2147483647',
			col: 'title',
			settingData: {
				refId: 2147483646,
				col: 'title',
				confType: 'setting:custom',
				created: Date.now(),
				value: 'test'
			}
		}),
		/must match the selected cell/
	);
	await assert.rejects(web.users.setMcpAccess.mutate({ username, access: 'write' }));
	const settings = await web.integrations.get.query();
	assert.equal(settings.state, 'ready');
	assert.equal(settings.access, 'write');
	assert.equal(settings.detail, null);
	assert.equal(settings.connections.length, 2);
	const readGrant = settings.connections.find((c) => !c.write);
	assert.ok(readGrant);
	assert.ok(settings.connections.some((c) => c.write));
	const page = await fetch(origin + '/app/integrations', { headers: { cookie: 'jwt=' + jwt } });
	assert.equal(page.status, 200);
	const html = await page.text();
	assert.ok(
		html.includes('Your connections') && html.includes('Revoke') && html.includes('oem3-claude')
	);
	await web.integrations.revoke.mutate({ id: readGrant.id });
	assert.equal((await web.integrations.get.query()).connections.length, 1);
	assert.equal(
		(await fetch(resource, { headers: { authorization: 'Bearer ' + readToken } })).status,
		401
	);
	const init = await rpc('initialize', {
		protocolVersion: '2025-06-18',
		capabilities: {},
		clientInfo: { name: 'test', version: '1' }
	});
	assert.equal(init.serverInfo.name, 'OEM3');
	assert.equal((await rpc('tools/list')).tools.length, 8);
	const { matches }: { matches: { kind: string; name: string }[] } = await tool('search_docs', {
		query: ''
	});
	console.log(
		'Catalog',
		Object.entries(Object.groupBy(matches, (e) => e.kind)).map(([k, v]) => [k, v?.length])
	);
	const names = new Set(matches.map((e) => e.name));
	assert.ok(!names.has('integrations.get') && !names.has('integrations.revoke'));
	const docsBatch = await tool('get_docs', { names: ['guide.freshness', 'table.qb'] });
	assert.equal(docsBatch.results[1].value.kind, 'table');
	assert.equal((await tool('search_docs', { queries: ['qb', 'priceChanges'] })).results.length, 2);
	const sqlBatch = await tool('query_db', {
		queries: [
			{ name: 'first', sql: 'SELECT now() AS t' },
			{ name: 'second', sql: 'SELECT now() AS t' }
		]
	});
	assert.equal(sqlBatch.results[0].rows[0].t, sqlBatch.results[1].rows[0].t);
	assert.equal(sqlBatch.results[1].name, 'second');
	await tool(
		'query_db',
		{
			queries: [
				{ name: 'a', sql: 'SELECT 1' },
				{ name: 'a', sql: 'SELECT 2' }
			]
		},
		true
	);
	await tool(
		'trpc_query',
		{ requests: Array.from({ length: 21 }, () => ({ procedure: 'product.worker.status' })) },
		true
	);
	const reads = await tool('trpc_query', {
		requests: [{ procedure: 'priceChanges.pendingCount' }, { procedure: 'product.worker.status' }]
	});
	assert.equal(reads.results[1].status, 'returned');
	const pictures = await rpc('tools/call', {
		name: 'view_images',
		arguments: {
			urls: ['https://content.etilize.com/900/1068572548.jpg', 'https://localhost/private.jpg']
		}
	});
	assert.deepEqual(
		pictures.content.map((c: { type: string }) => c.type),
		['text', 'image', 'text']
	);
	assert.ok(pictures.content[2].text.includes('error'));
	const originals = await tool('get_download_link', {
		imageUrls: ['https://content.etilize.com/900/1068572548.jpg', 'https://localhost/private.jpg']
	});
	assert.deepEqual(
		originals.results.map((r: { status: string }) => r.status),
		['returned', 'failed']
	);
	const original = originals.results[0].value;
	const image = await fetch(original.url);
	assert.equal(image.headers.get('content-type'), 'image/jpeg');
	assert.equal((await image.arrayBuffer()).byteLength, original.bytes);
	// A 900 pixel image can already fit in a small batch, so the reduced copy may be the same size.
	assert.ok(original.width === 900 && JSON.parse(pictures.content[0].text).width <= 900);
	for (const type of ['qb', 'priceFile', 'flatFile']) {
		const [file] =
			await db`select id from files where type=${type} and content like '@%' order by id desc limit 1`;
		assert.ok(file, 'No saved ' + type + ' file');
		const sheet = await tool('read_file', { fileId: file['id'], limit: 3 });
		assert.ok(sheet.columns.length > 3 && sheet.rows.length === 3 && sheet.total > 1000);
		const link = await tool('get_download_link', { fileId: file['id'] });
		const download = await fetch(link.url);
		assert.equal(download.status, 200);
		assert.ok(download.headers.get('content-disposition')?.startsWith('attachment'));
		assert.equal((await download.arrayBuffer()).byteLength, sheet.bytes);
	}
	assert.equal((await fetch(origin + '/mcp/files/unknown')).status, 404);
	await tool('read_file', { fileId: 2147483647 }, true);
	const reader = postgres(reportingUrl(database, process.env['MCP_DATABASE_PASSWORD']!), {
		max: 1
	});
	try {
		const visible =
			await reader`select table_name,column_name from information_schema.columns where table_schema='public'`;
		assert.deepEqual(new Set(visible.map((c) => c['table_name'])), new Set(tables));
		for (const table of tables) {
			const doc = await tool('get_docs', { name: 'table.' + table });
			assert.deepEqual(
				new Set(Object.keys(doc.detail.columns)),
				new Set(visible.filter((c) => c['table_name'] === table).map((c) => c['column_name'])),
				table
			);
		}
	} finally {
		await reader.end();
	}
	for (const name of ['user.login', 'users.all', 'shopify.pushSync.setAutoPush'])
		assert.ok(!names.has(name));
	for (const name of [
		'guide.overview',
		'guide.freshness',
		'table.unifiedProduct',
		'orderPlanner.order.create',
		'shopify.pushSync.overview'
	])
		assert.ok((await tool('get_docs', { name })).detail);
	const orderDoc = await tool('get_docs', { name: 'orderPlanner.order.create' });
	assert.equal(orderDoc.detail.input.properties.name.type, 'string');
	const examples = await tool('get_docs', { name: 'guide.examples' });
	assert.ok(examples.detail.includes('SELECT'));
	for (const [, sql] of examples.detail.matchAll(/```sql\n([\s\S]*?)```/g))
		assert.equal((await tool('query_db', { sql })).truncated, false);
	assert.equal(
		(await tool('query_db', { sql: 'select n from generate_series(1,5010) as n' })).truncated,
		true
	);
	const { pending } = await tool('trpc_query', { procedure: 'priceChanges.pendingCount' });
	const { rows } = await tool('query_db', {
		sql: "select count(*) as n from price_changes where status='pending'"
	});
	assert.equal(pending, Number(rows[0].n));
	console.log('SQL and API pending counts agree', pending);
	await tool('trpc_query', { procedure: 'product.worker.status' });
	assert.equal(
		(
			await tool('trpc_query', {
				procedure: 'priceChanges.pendingCount',
				page: { path: ['pending'], limit: 1 }
			})
		).result,
		pending
	);
	const sample = await tool('trpc_query', {
		procedure: 'search.search',
		input: { query: 'paper', type: 'all' },
		page: { path: ['results'], limit: 1 }
	});
	assert.ok(Array.isArray(sample.result) && sample.result.length <= 1);
	await tool('trpc_query', { procedure: 'shopify.pushSync.overview', input: { historyLimit: 5 } });
	await tool('trpc_query', { procedure: 'orderPlanner.order.create' }, true);
	const action = {
		procedure: 'orderPlanner.order.create',
		input: { name: orderName },
		confirmed: true,
		requestId: randomUUID()
	};
	await tool('trpc_mutate', { ...action, confirmed: false }, true);
	const invalid = { ...action, input: { name: '' }, requestId: randomUUID() };
	const second = { ...action, input: { name: orderName + ' 2' }, requestId: randomUUID() };
	const requests = [action, invalid, second];
	await tool('trpc_mutate', { requests: [action, action] }, true);
	await tool('trpc_mutate', { requests: [action, { ...second, confirmed: false }] }, true);
	assert.equal((await db`select * from mcp_actions where username=${username}`).length, 0);
	const statuses = (r: { results: { status: string }[] }) => r.results.map((x) => x.status);
	assert.deepEqual(statuses(await tool('trpc_mutate', { requests })), [
		'returned',
		'failed',
		'skipped'
	]);
	assert.deepEqual(statuses(await tool('trpc_mutate', { requests, stopOnError: false })), [
		'returned',
		'failed',
		'returned'
	]);
	assert.equal(
		(await db`select id from order_planner_orders where name=${second.input.name}`).length,
		1
	);
	assert.equal((await db`select * from mcp_actions where username=${username}`).length, 3);
	assert.equal((await tool('trpc_mutate', action)).duplicate, true);
	assert.equal((await db`select id from order_planner_orders where name=${orderName}`).length, 1);
	await setAccess('read');
	assert.equal((await rpc('tools/list')).tools.length, 7);
	await setAccess('write');
	assert.equal((await rpc('tools/list')).tools.length, 7);
	const replacement = await connect(true);
	token = replacement.access_token;
	assert.equal((await rpc('tools/list')).tools.length, 8);
	await db`update users set "permissionLevel" ='viewer' where username=${username}`;
	assert.equal((await rpc('tools/list')).tools.length, 7);
	assert.equal(
		(await post('/authorize', { ...params, username, password, access: 'write' })).status,
		403
	);
	const fresh = await post('/token', {
		client_id,
		grant_type: 'refresh_token',
		refresh_token: replacement.refresh_token,
		resource
	});
	assert.equal(fresh.status, 200);
	assert.equal(
		(await fetch(resource, { headers: { authorization: 'Bearer ' + token } })).status,
		401
	);
	token = ((await fresh.json()) as { access_token: string }).access_token;
	assert.equal((await rpc('tools/list')).tools.length, 7);
	await assert.rejects(setAccess('write'));
	assert.equal((await post('/revoke', { client_id, token })).status, 200);
	await setAccess('disabled');
	assert.equal((await web.integrations.get.query()).connections.length, 0);
	assert.equal(
		(
			await post('/token', {
				client_id,
				grant_type: 'refresh_token',
				refresh_token: tokens.refresh_token,
				resource
			})
		).status,
		400
	);
	assert.equal(
		(await fetch(resource, { headers: { authorization: 'Bearer ' + token } })).status,
		401
	);
	console.log(
		'Connection controls, OAuth, guide examples, batch limits, retries, role changes and revocation passed'
	);
} finally {
	await db`delete from order_planner_orders where created_by=${username} and name in (${orderName},${orderName + ' 2'})`;
	await db`delete from mcp_actions where username=${username}`;
	await db`delete from users where username in (${username},${adminName})`;
	await db.end();
}
