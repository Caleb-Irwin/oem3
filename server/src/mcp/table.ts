// Reads rows of one saved file. Also the entry point of a short-lived child process, because
// large supplier files would otherwise block the server and hold hundreds of megabytes.
// Keep this free of database and storage imports.
import { Readable } from 'node:stream';
import JSZip from 'jszip';
import Papa from 'papaparse';
import * as xlsx from 'xlsx';

const MAX_FILE = 300_000_000;
const ROW_BUDGET = 90_000;
const MAX_CELL = 4000;
// A JSONL record is one cell and is only useful whole.
const MAX_LINE = 40_000;

export class TableError extends Error {}

export type TableOptions = {
	sheet?: string;
	headerRow: number;
	columns?: string[];
	search?: string;
	offset: number;
	limit: number;
};

function decode(data: Buffer) {
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(data);
	} catch {
		return new TextDecoder('windows-1252').decode(data);
	}
}

/** Every column gets a distinct name, so selecting by name is never ambiguous. */
function nameColumns(row: unknown[]) {
	const used = new Set<string>();
	return Array.from(row, (cell, i) => {
		const base = String(cell ?? '').trim() || 'Column ' + (i + 1);
		let name = base;
		for (let n = 2; used.has(name); n++) name = base + ' (' + n + ')';
		used.add(name);
		return name;
	});
}

/** Keeps only the requested page while counting every matching row. */
function collector(options: TableOptions, maxCell = MAX_CELL) {
	const term = options.search?.toLowerCase();
	const rows: string[][] = [];
	let line = 0;
	let header: string[] = [];
	let picked: number[] = [];
	let total = 0;
	let size = 0;
	let full = false;
	return {
		add(row: unknown[]) {
			line++;
			if (line < options.headerRow) return;
			if (line === options.headerRow) {
				if (!row.some((c) => String(c ?? '').trim()))
					throw new TableError(
						'Row ' + line + ' is blank. Set headerRow to the row with headings.'
					);
				header = nameColumns(row);
				picked = options.columns
					? options.columns.map((c) => {
							const index = header.indexOf(c.trim());
							if (index < 0)
								throw new TableError('Unknown column "' + c + '". Read without columns first.');
							return index;
						})
					: header.map((_, i) => i);
				return;
			}
			if (!row.some((c) => c !== '' && c != null)) return;
			if (
				term &&
				!row.some((c) =>
					String(c ?? '')
						.toLowerCase()
						.includes(term)
				)
			)
				return;
			total++;
			if (full || total <= options.offset || rows.length >= options.limit) return;
			const cells = picked.map((i) => {
				const cell = String(row[i] ?? '');
				return cell.length > maxCell ? cell.slice(0, maxCell) + ' [cell truncated]' : cell;
			});
			size += Buffer.byteLength(JSON.stringify(cells));
			if (size > ROW_BUDGET) full = true;
			else rows.push(cells);
		},
		result() {
			if (line < options.headerRow)
				throw new TableError('headerRow is past the last row (' + line + ').');
			// Never return an unchanged nextOffset, which a caller would follow forever.
			if (full && !rows.length)
				throw new TableError(
					'The row at offset ' + options.offset + ' is too wide. Select fewer columns.'
				);
			const next = options.offset + rows.length;
			return {
				columns: picked.map((i) => header[i]),
				rows,
				total,
				offset: options.offset,
				nextOffset: next < total ? next : null
			};
		}
	};
}

export function readTable(name: string, data: Buffer, options: TableOptions) {
	const extension = name.split('.').pop()?.toLowerCase();
	if (extension === 'xlsx' || extension === 'xls') {
		const book = xlsx.read(data, { dense: true, sheets: options.sheet ?? 0 });
		const sheets = book.SheetNames;
		const sheet = book.Sheets[options.sheet ?? sheets[0]];
		if (!sheet) throw new TableError('Unknown sheet. Available: ' + sheets.join(', '));
		const table = collector(options);
		// Count rows from the top of the sheet, as Excel numbers them, not from the first used cell.
		const range = xlsx.utils.decode_range(sheet['!ref'] ?? 'A1');
		range.s.r = 0;
		// Formatted text keeps dates, codes and leading zeros as people see them in Excel.
		for (const row of xlsx.utils.sheet_to_json<unknown[]>(sheet, {
			header: 1,
			range,
			raw: false,
			defval: '',
			blankrows: true
		}))
			table.add(row);
		return { sheets, ...table.result() };
	}
	if (extension === 'csv') {
		const table = collector(options);
		let record = 0;
		let malformed = 0;
		let first = 0;
		Papa.parse<string[]>(decode(data), {
			step: ({ data, errors }) => {
				record++;
				if (errors.some((e) => e.type === 'Quotes')) {
					malformed++;
					first ||= record;
				}
				table.add(data);
			}
		});
		return {
			...table.result(),
			warning: malformed
				? `Malformed quotes in ${malformed} record(s), first at record ${first}. Rows there may be merged or missing, so totals are unreliable.`
				: undefined
		};
	}
	const table = collector(options, MAX_LINE);
	table.add(['line']);
	for (const line of decode(data).split('\n')) if (line) table.add([line]);
	return table.result();
}

/** Stored files are zips holding a single entry. */
export async function storedEntry(zip: ArrayBuffer) {
	const entry = Object.values((await JSZip.loadAsync(zip)).files).find((f) => !f.dir);
	if (!entry) throw new TableError('Stored archive is empty.');
	return entry;
}

if (import.meta.main) {
	const { name, options } = JSON.parse(process.argv[2]) as { name: string; options: TableOptions };
	try {
		const entry = await storedEntry(await Bun.stdin.arrayBuffer());
		const chunks: Buffer[] = [];
		let size = 0;
		// JSZip returns an old-style stream that cannot be iterated directly.
		for await (const chunk of new Readable().wrap(entry.nodeStream()) as AsyncIterable<Buffer>) {
			size += chunk.length;
			if (size > MAX_FILE) throw new TableError('File is too large.');
			chunks.push(chunk);
		}
		const data = Buffer.concat(chunks);
		await Bun.write(
			Bun.stdout,
			JSON.stringify({ value: { bytes: data.length, ...readTable(name, data, options) } })
		);
	} catch (e) {
		const error = e instanceof TableError ? e.message : 'File could not be parsed.';
		await Bun.write(Bun.stdout, JSON.stringify({ error }));
	}
}
