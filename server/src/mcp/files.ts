import sharp from 'sharp';
import { randomBytes } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Request, Response as ExpressResponse } from 'express';
import { db } from '../db';
import { files, images } from '../utils/files.table';
import { getFileRefById, s3 } from '../utils/files.s3';
import { effectiveAccess } from './config';
import { AgentError } from './report';
import { storedEntry, type readTable, type TableOptions } from './table';

const MAX_IMAGE = 20_000_000;
// Claude web documents a limit of about 150,000 characters per tool result, base64 included.
const IMAGE_BUDGET = 130_000;

// Hosts that appear in OEM3 product data. An open proxy could reach internal services or
// carry data out in a URL supplied by untrusted content.
const imageHosts = new Set([
	'content.etilize.com',
	'shopofficeonline.com',
	'img.shopofficeonline.com',
	'img3.venxia.com',
	'cdn.shopify.com'
]);

export function imageUrl(value: string) {
	const url = URL.canParse(value) ? new URL(value) : null;
	if (
		!url ||
		url.protocol !== 'https:' ||
		url.port ||
		url.username ||
		url.password ||
		!imageHosts.has(url.hostname)
	)
		throw new AgentError('Use an https image URL on: ' + [...imageHosts].join(', '));
	return url;
}

async function readCapped(body: ReadableStream<Uint8Array> | null, max: number) {
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of body ?? []) {
		size += chunk.length;
		if (size > max) throw new AgentError('Image is too large.');
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}

async function loadImage(value: string) {
	let url = imageUrl(value);
	const saved = await db.query.images.findFirst({
		where: and(eq(images.sourceURL, value), eq(images.isThumbnail, false))
	});
	if (saved) {
		// Fall back to the source when the stored copy is missing or oversized.
		const copy = await readCapped(s3.file(saved.filePath).stream(), MAX_IMAGE).catch(() => null);
		if (copy?.length) return copy;
	}
	const signal = AbortSignal.timeout(15000);
	for (let hop = 0; hop < 4; hop++) {
		const res = await fetch(url, { redirect: 'manual', signal }).catch(() => {
			throw new AgentError('Image host did not respond.');
		});
		const next = res.headers.get('location');
		if (res.status >= 300 && res.status < 400 && next) {
			url = imageUrl(new URL(next, url).href);
			continue;
		}
		if (!res.ok) throw new AgentError('Image host returned ' + res.status + '.');
		return await readCapped(res.body, MAX_IMAGE);
	}
	throw new AgentError('Too many redirects.');
}

/** Shrinks until the base64 text fits, so a batch stays within the result limit. */
export async function fitImage(source: Buffer, maxChars: number) {
	for (const [size, quality] of [
		[1200, 80],
		[1000, 80],
		[800, 78],
		[640, 75],
		[520, 72],
		[400, 65],
		[256, 50]
	]) {
		const { data, info } = await sharp(source, { limitInputPixels: 60_000_000 })
			.rotate()
			.resize(size, size, { fit: 'inside', withoutEnlargement: true })
			.flatten({ background: '#ffffff' })
			.jpeg({ quality, mozjpeg: true })
			.toBuffer({ resolveWithObject: true })
			.catch(() => {
				throw new AgentError('Not a readable image.');
			});
		const text = data.toString('base64');
		if (text.length <= maxChars) return { data: text, width: info.width, height: info.height };
	}
	throw new AgentError('Image could not be reduced enough.');
}

export async function viewImages(urls: string[]) {
	const share = Math.floor(IMAGE_BUDGET / urls.length);
	const results = await Promise.all(
		urls.map(async (url) => {
			try {
				const { data, width, height } = await fitImage(await loadImage(url), share);
				return [
					{ type: 'text' as const, text: JSON.stringify({ url, width, height }) },
					{ type: 'image' as const, data, mimeType: 'image/jpeg' }
				];
			} catch (e) {
				const error = e instanceof AgentError ? e.message : 'Image could not be loaded.';
				return [{ type: 'text' as const, text: JSON.stringify({ url, error }) }];
			}
		})
	);
	return { content: results.flat() };
}

async function loadFile(fileId: number) {
	const row = await db.query.files.findFirst({
		columns: { name: true, type: true, uploadedTime: true },
		where: eq(files.id, fileId)
	});
	const ref = row?.name ? await getFileRefById(fileId).catch(() => null) : null;
	if (!row?.name || !ref) throw new AgentError('File not found.');
	const zip = await ref.arrayBuffer().catch(() => {
		throw new AgentError('File is missing from storage.');
	});
	return { name: row.name, type: row.type, uploadedTime: row.uploadedTime, zip };
}

/** Unzips and parses in a child process, which returns all of its memory on exit. */
export async function parseStored(name: string, zip: ArrayBuffer, options: TableOptions) {
	const child = Bun.spawn(
		[
			process.execPath,
			'--smol',
			'--no-env-file',
			new URL('./table.ts', import.meta.url).pathname,
			JSON.stringify({ name, options })
		],
		// The parser handles supplier content and needs no credentials.
		{ stdin: new Blob([zip]), stdout: 'pipe', stderr: 'ignore', env: {}, timeout: 60_000 }
	);
	const text = await new Response(child.stdout).text();
	await child.exited;
	if (!text) throw new AgentError('File could not be read in time. Use get_download_link.');
	const { value, error } = JSON.parse(text) as {
		value?: ReturnType<typeof readTable> & { bytes: number };
		error?: string;
	};
	if (!value) throw new AgentError(error ?? 'File could not be parsed.');
	return value;
}

// Parse one file at a time to bound memory.
let queue: Promise<unknown> = Promise.resolve();
export function readFile(fileId: number, options: TableOptions) {
	const run = queue.then(async () => {
		const { zip, ...file } = await loadFile(fileId);
		const value = await parseStored(file.name, zip, options);
		return { fileId, ...file, ...value };
	});
	queue = run.catch(() => {});
	return run;
}

type Link = {
	username: string;
	expires: number;
	name: string;
	load: () => Promise<NodeJS.ReadableStream>;
};
const links = new Map<string, Link>();

/** A short-lived link, so files can be saved without the connector's credentials. */
function createLink(origin: string, link: Omit<Link, 'expires'>) {
	const now = Date.now();
	for (const [key, { expires }] of links) if (expires < now) links.delete(key);
	const token = randomBytes(32).toString('base64url');
	const expires = now + 15 * 60_000;
	links.set(token, { ...link, expires });
	return {
		name: link.name,
		url: origin + '/mcp/files/' + token,
		expires: new Date(expires).toISOString()
	};
}

export async function linkFile(origin: string, username: string, fileId: number) {
	const row = await db.query.files.findFirst({
		columns: { name: true },
		where: eq(files.id, fileId)
	});
	if (!row?.name) throw new AgentError('File not found.');
	return createLink(origin, {
		username,
		name: row.name,
		load: async () => (await storedEntry((await loadFile(fileId)).zip)).nodeStream()
	});
}

export function linkText(origin: string, username: string, name: string, text: string) {
	return createLink(origin, {
		username,
		name,
		load: async () => Readable.from([Buffer.from(text)])
	});
}

/** Names the download after the URL, with the extension of the actual format. */
export function imageName(value: string, format: string) {
	const last = new URL(value).pathname.split('/').pop() ?? '';
	let base = last;
	try {
		base = decodeURIComponent(last);
	} catch {
		// Keep the encoded name.
	}
	return (base.replace(/\.[a-z0-9]{1,5}$/i, '') || 'image') + '.' + format.replace('jpeg', 'jpg');
}

/** Links to the original image, checked first so that an error page is never offered. */
export async function linkImage(origin: string, username: string, url: string) {
	const source = await loadImage(url);
	const { format, width, height } = await sharp(source)
		.metadata()
		.catch(() => {
			throw new AgentError('Not a readable image.');
		});
	const link = createLink(origin, {
		username,
		name: imageName(url, format),
		load: async () => Readable.from([await loadImage(url)])
	});
	return { source: url, width, height, bytes: source.length, ...link };
}

export async function sendLink(req: Request, res: ExpressResponse) {
	res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
	const link = links.get(String(req.params['token']));
	const [account] =
		link && link.expires > Date.now()
			? await db.execute(
					sql`select "permissionLevel",mcp_access from users where username=${link.username}`
				)
			: [];
	if (
		!link ||
		effectiveAccess(account?.['permissionLevel'], account?.['mcp_access']) === 'disabled'
	) {
		res.status(404).type('text').send('This download link has expired. Ask for a new one.');
		return;
	}
	try {
		const data = await link.load();
		res.attachment(link.name.replaceAll('/', ' '));
		await pipeline(data, res);
	} catch (e) {
		console.error('MCP download failed', e instanceof Error ? e.name : 'unknown');
		if (res.headersSent) return void res.destroy();
		res.removeHeader('Content-Disposition');
		res.status(502).type('text').send('The file could not be read from storage.');
	}
}
