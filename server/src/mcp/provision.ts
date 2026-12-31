import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { tables } from './tables';
import { reportingUrl, connectorOrigin, status } from './config';
import { POSTGRESQL } from '../env';

let readerUrl: string | undefined;
export function getReaderUrl() {
	return readerUrl;
}

async function verify(url: string, checkGrants: boolean) {
	const reader = postgres(url, { max: 1, connect_timeout: 4, fetch_types: false });
	try {
		const [role] =
			await reader`select current_user as name,current_setting('transaction_read_only') as readonly`;
		if (role['name'] !== 'oem3_agent' || role['readonly'] !== 'on')
			throw Error('Unexpected reader');
		if (checkGrants) {
			const visible = await reader`select c.relname as table_name
 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relkind in ('r','p','v','m','f')
 and has_table_privilege(c.oid,'SELECT')
 and not exists (select 1 from pg_catalog.pg_depend d
 where d.classid='pg_class'::regclass and d.objid=c.oid and d.deptype='e')`;
			const names = new Set(visible.map((r) => r['table_name']));
			if (names.size !== tables.length || tables.some((t) => !names.has(t)))
				throw Error('Unexpected grants');
			await reader`select id from public.qb limit 0`;
		}
	} finally {
		await reader.end({ timeout: 0 });
	}
}

// One probe per process, shared across tabs. Cache only after it settles.
let probe: Promise<boolean> | undefined;
let expires = 0;
export function readerHealthy() {
	if (!readerUrl) return Promise.resolve(false);
	if (!probe || Date.now() >= expires) {
		expires = Infinity;
		probe = verify(readerUrl, true)
			.then(
				() => true,
				() => false
			)
			.finally(() => {
				expires = Date.now() + 30000;
			});
	}
	return probe;
}

// PostgreSQL accepts this SCRAM verifier directly. Keep the cleartext password out of DDL.
// Input is restricted to base64url characters, so SASLprep leaves it unchanged.
function verifier(password: string) {
	const salt = randomBytes(16);
	const iterations = 4096;
	const salted = pbkdf2Sync(password, salt, iterations, 32, 'sha256');
	const key = (label: string) => createHmac('sha256', salted).update(label).digest();
	const stored = createHash('sha256').update(key('Client Key')).digest('base64');
	return [
		'SCRAM-SHA-256',
		iterations + ':' + salt.toString('base64'),
		stored + ':' + key('Server Key').toString('base64')
	].join('$');
}

async function provision(url: string, password: string) {
	const admin = postgres(POSTGRESQL, { max: 1, connect_timeout: 5, onnotice: () => {} });
	try {
		await admin.begin(async (tx) => {
			await tx`set local lock_timeout='4s'`;
			await tx`set local statement_timeout='8s'`;
			await tx`select pg_advisory_xact_lock(348238,148)`;
			const [role] =
				await tx`select shobj_description(oid,'pg_authid') as marker,rolsuper or rolcreaterole or rolcreatedb or rolbypassrls or rolreplication or not rolcanlogin or exists(select 1 from pg_auth_members where member=pg_roles.oid) as unsafe from pg_roles where rolname='oem3_agent'`;
			if (role?.['unsafe']) throw Error('Unexpected role privileges');
			// Do not change credentials of an unrelated role with the same name.
			const [database] = await tx`select current_database() as name`;
			const marker = 'OEM3 managed reader: ' + database['name'];
			if (role && role['marker'] !== marker) {
				if (role['marker'] !== null) throw Error('Unmanaged role');
				await verify(url, false);
			}
			// Password is restricted to base64url characters before any DDL.
			await tx.unsafe(
				`${role ? 'ALTER' : 'CREATE'} ROLE oem3_agent LOGIN PASSWORD '${verifier(password)}' CONNECTION LIMIT 6`
			);
			const [comment] = await tx`select quote_literal(${marker}::text) as value`;
			await tx.unsafe('COMMENT ON ROLE oem3_agent IS ' + comment['value']);
			await tx`ALTER ROLE oem3_agent SET default_transaction_read_only = on`;
			await tx`ALTER ROLE oem3_agent SET statement_timeout = '15s'`;
			await tx`ALTER ROLE oem3_agent SET idle_in_transaction_session_timeout = '20s'`;
			await tx`GRANT USAGE ON SCHEMA public TO oem3_agent`;
			await tx`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM oem3_agent`;
			await tx.unsafe(
				'GRANT SELECT ON ' + tables.map((t) => '"public"."' + t + '"').join(',') + ' TO oem3_agent'
			);
		});
	} finally {
		await admin.end({ timeout: 0 });
	}
}

async function attemptConnector() {
	const password = process.env['MCP_DATABASE_PASSWORD'];
	if (!password) return null;
	let detail = 'Check RAILWAY_PUBLIC_DOMAIN or set MCP_ORIGIN to a public HTTPS origin.';
	try {
		const origin = connectorOrigin(process.env);
		detail =
			'Use a random 32–128 character MCP_DATABASE_PASSWORD with letters, digits, underscores or hyphens.';
		const url = reportingUrl(POSTGRESQL, password);
		detail =
			'Could not configure oem3_agent. Check role ownership, existing credentials, CREATE ROLE and table grant permissions.';
		await provision(url, password);
		detail =
			'Could not verify reporting access. Check the reporting login, database reachability and business table grants.';
		await verify(url, true);
		detail = 'Could not load the MCP service. Check the server build and connector dependencies.';
		const api = (await import('./index')).connector(origin);
		readerUrl = url;
		status.endpoint = origin + '/mcp';
		status.state = 'ready';
		status.detail = 'Reporting access verified.';
		return api;
	} catch {
		// SQL errors can include credentials. Return only fixed, stage-specific messages.
		status.state = 'error';
		status.detail = detail;
		console.error('MCP unavailable.', detail);
		return null;
	}
}

export async function startConnector() {
	if (!process.env['MCP_DATABASE_PASSWORD']) return null;
	for (const delay of [0, 2000, 8000, 30000]) {
		if (delay) await Bun.sleep(delay);
		status.state = 'starting';
		status.detail = 'Checking the reporting connection.';
		const service = await attemptConnector();
		if (service) return service;
	}
	return null;
}
