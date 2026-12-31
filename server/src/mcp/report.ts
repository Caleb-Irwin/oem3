import postgres from 'postgres';
import { parse } from 'libpg-query';
import { tables } from './tables';

export class AgentError extends Error {}
const allowedFunctions = new Set(
	`abs age cardinality initcap lpad make_date percent_rank position avg array_agg array_length bool_and bool_or btrim ceil ceiling char_length
 concat concat_ws count date_part date_trunc date_bin dense_rank exp extract first_value floor format
 generate_series greatest json_agg json_build_object json_object_agg jsonb_agg jsonb_array_elements
 jsonb_array_elements_text jsonb_array_length jsonb_build_object jsonb_object_agg lag last_value lead least left
 length ln log lower ltrim max min mod now nth_value ntile nullif percentile_cont percentile_disc power rank
 regexp_match regexp_replace replace right round row_number rtrim split_part sqrt stddev string_agg
 string_to_array substr substring sum timezone to_char to_date to_timestamp trim trunc unnest upper variance`.split(
		/\s+/
	)
);

// PostgreSQL privileges and a READ ONLY transaction are mandatory regardless of parsing.
export async function validateReport(query: string) {
	const result = await parse(query).catch(() => {
		throw new AgentError('Invalid PostgreSQL syntax');
	});
	if (result.stmts?.length !== 1 || !('SelectStmt' in (result.stmts[0].stmt ?? {})))
		throw new AgentError('Use one SELECT or WITH … SELECT');
	// Each SELECT inherits its parent's CTE names. A nested WITH cannot
	// authorize a relation in a sibling or enclosing query.
	function visit(node: unknown, visible: ReadonlySet<string>) {
		if (!node || typeof node !== 'object') return;
		for (const [key, obj] of Object.entries(node)) {
			if (key === 'withClause') {
				// CTE bodies were checked in declaration order below.
				continue;
			}
			if (key === 'SelectStmt') {
				const local = new Set(visible);
				const ctes = obj.withClause?.ctes ?? [];
				if (obj.withClause?.recursive)
					for (const { CommonTableExpr: cte } of ctes) local.add(cte.ctename);
				for (const { CommonTableExpr: cte } of ctes) {
					visit(cte, local);
					local.add(cte.ctename);
				}
				visit(obj, local);
				continue;
			}
			if (key === 'RangeVar') {
				if (
					obj.catalogname ||
					(obj.schemaname && obj.schemaname !== 'public') ||
					(!tables.includes(obj.relname) && (obj.schemaname || !visible.has(obj.relname)))
				)
					throw new AgentError('Use search_docs for available tables');
			}
			if (key === 'FuncCall') {
				const name = obj.funcname.at(-1).String.sval;
				if (
					(obj.funcname.length !== 1 &&
						!(obj.funcname.length === 2 && obj.funcname[0].String.sval === 'pg_catalog')) ||
					!allowedFunctions.has(name)
				)
					throw new AgentError('Unsupported reporting function: ' + name);
			}
			if (
				(key.endsWith('Stmt') && key !== 'SelectStmt') ||
				key === 'intoClause' ||
				key === 'lockingClause'
			)
				throw new AgentError('Only read-only SELECTs are supported');
			visit(obj, visible);
		}
	}
	visit(result.stmts, new Set());
}

let active = 0;
export async function reports(queries: { name: string; sql: string }[]) {
	const url = (await import('./provision')).getReaderUrl();
	if (!url || new URL(url).username !== 'oem3_agent')
		throw new AgentError('Reporting role not configured');
	if (
		!queries.length ||
		queries.length > 10 ||
		new Set(queries.map((q) => q.name)).size !== queries.length
	)
		throw new AgentError('Use 1–10 uniquely named queries.');
	for (const query of queries) await validateReport(query.sql);
	if (active >= 2) throw new AgentError('Both report slots are busy. Try later.');
	// Discard the session after each request, including any session-local state.
	const client = postgres(url, {
		max: 1,
		connect_timeout: 5,
		fetch_types: false,
		onnotice: () => {}
	});
	active++;
	let expired = false;
	const timer = setTimeout(() => {
		expired = true;
		void client.end({ timeout: 0 });
	}, 18000);
	try {
		return await client.begin('isolation level repeatable read read only', async (tx) => {
			const [role] =
				await tx`select current_user as name,rolsuper,rolcreaterole,rolbypassrls from pg_roles where rolname=current_user`;
			if (
				role['name'] !== 'oem3_agent' ||
				role['rolsuper'] ||
				role['rolcreaterole'] ||
				role['rolbypassrls']
			)
				throw new AgentError('Invalid reporting role');
			await tx`set local statement_timeout='15s'`;
			await tx`set local search_path=pg_catalog,public`;
			const results = [];
			let bytesLeft = 96000,
				rowsLeft = 5000;
			for (const { name, sql } of queries) {
				const rows: unknown[] = [];
				let truncated = false;
				read: for await (const batch of tx.unsafe(sql).cursor(16)) {
					for (const row of batch) {
						const bytes = Buffer.byteLength(JSON.stringify(row)) + 1;
						if (rowsLeft === 0 || bytes > bytesLeft) {
							truncated = true;
							break read;
						}
						bytesLeft -= bytes;
						rowsLeft--;
						rows.push(row);
					}
				}
				results.push({ name, rows, truncated });
			}
			return results;
		});
	} catch (err) {
		if (expired) throw new AgentError('Report deadline exceeded');
		if (err instanceof postgres.PostgresError) throw new AgentError(err.message.slice(0, 300));
		throw err;
	} finally {
		clearTimeout(timer);
		await client.end({ timeout: 0 });
		active--;
	}
}
