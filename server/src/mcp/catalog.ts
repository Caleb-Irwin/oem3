import { z } from 'zod';
import { db } from '../db';
import { sql, getTableName, is } from 'drizzle-orm';
import { PgTable, getTableConfig } from 'drizzle-orm/pg-core';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { appRouter } from '../appRouter';
import * as schema from '../db.schema';
import { tables } from './tables';
import { AgentError } from './report';
import type { AnyProcedure } from '@trpc/server';
const guide = await Bun.file(new URL('./AGENT.md', import.meta.url)).text();

type Entry = {
	kind: 'query' | 'mutation' | 'table' | 'guide';
	access: 'viewer' | 'general';
	detail: unknown;
};
const catalog = new Map<string, Entry>();
for (const section of guide.split(/^## /m).slice(1)) {
	const [name, ...body] = section.split('\n');
	catalog.set('guide.' + name.trim(), {
		kind: 'guide',
		access: 'viewer',
		detail: body.join('\n').trim()
	});
}
// Some long-lived databases retain columns that are no longer mapped by Drizzle.
const liveColumns = await db.execute<{
	table_name: string;
	column_name: string;
	udt_name: string;
	is_nullable: string;
}>(sql`
 select table_name,column_name,udt_name,is_nullable from information_schema.columns
 where table_schema='public' order by ordinal_position`);
for (const table of Object.values(schema)) {
	if (!is(table, PgTable)) continue;
	const { name, columns, foreignKeys } = getTableConfig(table);
	if (!tables.includes(name)) continue;
	const joins = foreignKeys.flatMap((f) => {
		const ref = f.reference();
		return ref.columns.map((col, i) => [
			col.name,
			getTableName(ref.foreignTable) + '.' + ref.foreignColumns[i].name
		]);
	});
	catalog.set('table.' + name, {
		kind: 'table',
		access: 'viewer',
		detail: {
			columns: Object.fromEntries(
				liveColumns
					.filter((col) => col.table_name === name)
					.map((col) => {
						const c = columns.find((c) => c.name === col.column_name);
						return [
							col.column_name,
							{
								type: col.udt_name,
								nullable: col.is_nullable === 'YES',
								primary: c?.primary || undefined,
								values: c?.enumValues?.length ? c.enumValues : undefined,
								warning: c ? undefined : 'Unmapped column. Do not rely on it for application state.'
							}
						];
					})
			),
			references: Object.fromEntries(joins)
		}
	});
}

// Some UI queries update navigation state or populate remote image caches.
const omit = new Set([
	'labels.all',
	'unified.getErrorUrl',
	'unified.getUnmatchedUrl',
	'resources.getImageUrl'
]);
const routeNotes = new Map([
	['unified.get', 'See guide.errors for active errors, cell details and history.'],
	['unified.updateError', 'Read guide.errors to choose an action valid for the active error type.'],
	[
		'unified.updateSetting',
		'Read guide.errors before using custom settingData. The setting refId and col must match the selected cell. Prefer typed price routes.'
	],
	[
		'unified.updateUnmatched',
		'See guide.errors. Allowing an unmatched source does not link it to another item.'
	],
	[
		'unified.refresh',
		'Recomputes one row from stored sources. See guide.freshness for import schedules.'
	]
]);
for (const [path, proc] of Object.entries(
	appRouter._def.procedures as unknown as Record<string, AnyProcedure>
)) {
	const { type, meta, inputs } = proc._def;
	const access = (meta as { access?: Entry['access'] } | undefined)?.access;
	if (
		(inputs.length && !(inputs[0] instanceof z.ZodType)) ||
		!access ||
		path.startsWith('integrations.') ||
		type === 'subscription' ||
		omit.has(path)
	)
		continue;
	catalog.set(path, {
		kind: type,
		access,
		detail: {
			input: inputs.length
				? zodToJsonSchema(inputs[0] as z.ZodType, { target: 'jsonSchema7' })
				: null,
			notes: routeNotes.get(path)
		}
	});
}

export function docs(general: boolean) {
	const entries = new Map([...catalog].filter(([, e]) => general || e.access === 'viewer'));
	function get(name: string) {
		const entry = entries.get(name);
		if (!entry) throw new AgentError('Unknown or unavailable. Use search_docs.');
		return entry;
	}
	function search(query: string) {
		const terms = query.toLowerCase().split(/\s+/);
		return [...entries]
			.filter(([name, e]) => {
				const text = (name + ' ' + e.kind + ' ' + JSON.stringify(e.detail)).toLowerCase();
				return terms.every((t) => text.includes(t));
			})
			.map(([name, e]) => ({ name, kind: e.kind, access: e.access }));
	}
	return { get, search };
}
