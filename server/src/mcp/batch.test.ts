import { expect, test } from 'bun:test';
import { batch, withUnifiers } from './batch';
import { AgentError } from './report';

test('an error stops ordered writes and still flushes one worker per table', async () => {
	const ran: string[] = [],
		queued: string[] = [];
	const response = await withUnifiers((pending) =>
		batch(
			['guild', 'guild', 'product', 'bad', 'spr'],
			async (table) => {
				ran.push(table);
				if (table === 'bad') throw new AgentError('Invalid input');
				pending.set(table, () => queued.push(table));
			},
			true
		)
	);
	expect(ran).toEqual(['guild', 'guild', 'product', 'bad']);
	expect(queued).toEqual(['guild', 'product']);
	expect(response.results.map((r) => r.status)).toEqual([
		'returned',
		'returned',
		'returned',
		'failed',
		'skipped'
	]);
});

test('independent requests continue and oversized results preserve status', async () => {
	const { results } = await batch([1, 2, 3], (i) => {
		if (i === 1) throw new Error('internal details');
		return i === 2 ? 'x'.repeat(120000) : i;
	});
	expect(results[0].error).not.toContain('internal details');
	expect(results[1]).toEqual({ index: 1, status: 'returned', truncated: true });
	expect(results[2].value).toBe(3);
});
