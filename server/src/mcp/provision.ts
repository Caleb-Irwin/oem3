// Run once per database from server/. Never use the application connection for report queries.
import postgres from 'postgres';
import { tables } from './tables';
const main = new URL(process.env['POSTGRESQL']!);
const reader = new URL(process.env['MCP_DATABASE_URL']!);
if (
	reader.username !== 'oem3_agent' ||
	!/^[a-zA-Z0-9_-]{32,128}$/.test(reader.password) ||
	main.host !== reader.host ||
	(main.pathname.slice(1) || main.username) !== reader.pathname.slice(1)
)
	throw Error(
		'Set MCP_DATABASE_URL to the same database with oem3_agent and a random 32+ character base64url password'
	);
const sql = postgres(main.href, { max: 1 });
try {
	await sql.begin(async (tx) => {
		const [role] = await tx`select 1 from pg_roles where rolname='oem3_agent'`;
		if (!role)
			await tx.unsafe(
				`CREATE ROLE oem3_agent LOGIN PASSWORD '${reader.password}' CONNECTION LIMIT 3`
			);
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
	await sql.end();
}
