import { describe, test, expect } from 'bun:test';
import { validateReport } from './report';
import { tables } from './tables';

describe('OEM3 reporting', () => {
	test('examples stay compatible with the reporting grammar', async () => {
		const guide = await Bun.file(new URL('./AGENT.md', import.meta.url)).text();
		const examples = [...guide.matchAll(/```sql\n([\s\S]*?)```/g)];
		expect(examples.length).toBeGreaterThanOrEqual(6);
		for (const [, query] of examples) await validateReport(query);
	});
	test('accepts CTEs, joins, window functions and mixed case', async () => {
		await validateReport(
			'WITH prices AS (SELECT "qbRow" FROM "unifiedProduct") SELECT q.id, rank() OVER (ORDER BY q.price_cents) FROM qb q JOIN prices p ON p."qbRow"=q.id'
		);
	});
	test('supports common report functions and nested CTEs', async () => {
		await validateReport(
			'WITH totals AS (SELECT count(*) AS n FROM qb), summary AS (SELECT n FROM totals) SELECT n, percent_rank() OVER (ORDER BY n), make_date(2026,1,1) FROM summary'
		);
	});
	test('keeps internal tables out of the reporting grants', () => {
		for (const name of ['users', 'kv', 'files', 'mcp_grants', 'mcp_actions'])
			expect(tables).not.toContain(name);
		expect(tables).toContain('labelSheets');
	});
	for (const query of [
		'SELECT 1; SELECT 2',
		'SELECT * FROM users',
		'SELECT * FROM outside_name WHERE EXISTS (WITH outside_name AS (SELECT 1) SELECT * FROM outside_name)',
		'WITH totals AS (SELECT 1) SELECT * FROM public.totals',
		'DELETE FROM qb',
		'SELECT * FROM qb FOR UPDATE',
		'SELECT 1 INTO scratch',
		'WITH changed AS (DELETE FROM qb RETURNING id) SELECT * FROM changed'
	]) {
		test('rejects ' + query, async () => {
			await expect(validateReport(query)).rejects.toThrow();
		});
	}
});
