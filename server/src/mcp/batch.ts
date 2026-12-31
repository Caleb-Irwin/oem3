import { AgentError } from './report';

// Preserve every outcome even when an individual result would fill the whole response.
export async function batch<T>(
	items: T[],
	run: (item: T) => Promise<unknown> | unknown,
	stopOnError = false
) {
	const results = [];
	let stopped = false;
	let remaining = 96000;
	for (const [index, item] of items.entries()) {
		if (stopped) {
			results.push({ index, status: 'skipped' });
			continue;
		}
		try {
			const value = (await run(item)) ?? null;
			const size = Buffer.byteLength(JSON.stringify(value));
			if (size > remaining) results.push({ index, status: 'returned', truncated: true });
			else {
				remaining -= size;
				results.push({ index, status: 'returned', value });
			}
		} catch (e) {
			const error =
				e instanceof AgentError ? e.message : 'OEM3 call failed. Check state before retrying.';
			results.push({ index, status: 'failed', error: error.slice(0, 180) });
			stopped = stopOnError;
		}
	}
	return { results };
}

// Earlier writes remain committed even if a later action fails.
export async function withUnifiers<T>(run: (pending: Map<string, () => void>) => Promise<T>) {
	const pending = new Map<string, () => void>();
	try {
		return await run(pending);
	} finally {
		for (const schedule of pending.values()) schedule();
	}
}
