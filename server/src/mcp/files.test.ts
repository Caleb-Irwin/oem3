import { expect, test } from 'bun:test';
import sharp from 'sharp';
import * as xlsx from 'xlsx';
import JSZip from 'jszip';
import { fitImage, imageName, imageUrl, parseStored } from './files';
import { readTable } from './table';

const all = { headerRow: 1, offset: 0, limit: 100 };

test('image URLs are limited to product image hosts over https', () => {
	expect(imageUrl('https://content.etilize.com/225/1.jpg').hostname).toBe('content.etilize.com');
	for (const url of [
		'http://content.etilize.com/1.jpg',
		'https://content.etilize.com:8443/1.jpg',
		'https://content.etilize.com@evil.example/1.jpg',
		'https://content.etilize.com.evil.example/1.jpg',
		'https://169.254.169.254/latest',
		'https://localhost/1.jpg',
		'file:///etc/passwd',
		'nope'
	])
		expect(() => imageUrl(url)).toThrow();
});

test('noisy images shrink to the text budget and bad data is rejected', async () => {
	const noise = await sharp(Buffer.from(crypto.getRandomValues(new Uint8Array(60000))), {
		raw: { width: 200, height: 100, channels: 3 }
	})
		.resize(2000, 1000, { kernel: 'nearest' })
		.png()
		.toBuffer();
	const image = await fitImage(noise, 21000);
	expect(image.data.length).toBeLessThanOrEqual(21000);
	expect(image.width).toBe(image.height * 2);
	expect(fitImage(Buffer.from('<html>'), 21000)).rejects.toThrow('Not a readable image');
});

test('CSV rows can be searched, projected and paged', () => {
	const csv = Buffer.from(
		'Item,Description,Price\n001,"Pen, blue",1.50\n002,Caf\xe9,2\n\n003,pen,3\n',
		'latin1'
	);
	expect(readTable('a.CSV', csv, all).rows[1]).toEqual(['002', 'Café', '2']);
	const found = readTable('a.CSV', csv, { ...all, search: 'PEN', columns: ['Item'], limit: 1 });
	expect(found).toMatchObject({ columns: ['Item'], rows: [['001']], total: 2, nextOffset: 1 });
	expect(readTable('a.csv', csv, { ...all, offset: 2 }).nextOffset).toBeNull();
	expect(() => readTable('a.csv', csv, { ...all, columns: ['Nope'] })).toThrow('Unknown column');
});

test('XLSX supports sheets, later header rows and wide results', () => {
	const book = xlsx.utils.book_new();
	xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([['Code'], ['00012']]), 'First');
	const rows = Array.from({ length: 60 }, (_, i) => [i, 'x'.repeat(3000)]);
	xlsx.utils.book_append_sheet(
		book,
		xlsx.utils.aoa_to_sheet([['Title'], ['Id', 'Text'], ...rows]),
		'Second'
	);
	const data = xlsx.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
	expect(readTable('b.xlsx', data, all)).toMatchObject({
		sheets: ['First', 'Second'],
		columns: ['Code'],
		rows: [['00012']]
	});
	const second = readTable('b.xlsx', data, { ...all, sheet: 'Second', headerRow: 2 });
	expect(second.columns).toEqual(['Id', 'Text']);
	expect(second.total).toBe(60);
	expect(second.nextOffset).toBe(second.rows.length);
	expect(second.rows.length).toBeLessThan(60);
	expect(() => readTable('b.xlsx', data, { ...all, sheet: 'Third' })).toThrow('Unknown sheet');
});

test('JSONL is returned by line', () => {
	expect(readTable('c.jsonl', Buffer.from('{"a":1}\n{"a":2}\n'), all)).toMatchObject({
		columns: ['line'],
		rows: [['{"a":1}'], ['{"a":2}']]
	});
});

test('header rows count blank rows in CSV and XLSX', () => {
	const csv = Buffer.from('Report\n\nItem,Price\n1,2\n');
	expect(readTable('a.csv', csv, { ...all, headerRow: 3 })).toMatchObject({
		columns: ['Item', 'Price'],
		rows: [['1', '2']],
		total: 1
	});
	expect(() => readTable('a.csv', csv, { ...all, headerRow: 2 })).toThrow('blank');
	expect(() => readTable('a.csv', csv, { ...all, headerRow: 50 })).toThrow('past the last row');
	const book = xlsx.utils.book_new();
	const sheet = xlsx.utils.aoa_to_sheet([]);
	xlsx.utils.sheet_add_aoa(sheet, [['Item'], ['1'], ['2']], { origin: 'A3' });
	sheet['!ref'] = 'A3:A5';
	xlsx.utils.book_append_sheet(book, sheet, 'S');
	const data = xlsx.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
	expect(readTable('a.xlsx', data, { ...all, headerRow: 3 })).toMatchObject({
		columns: ['Item'],
		rows: [['1'], ['2']]
	});
});

test('repeated and blank headings stay distinct', () => {
	const csv = Buffer.from('Item,Price,Price,\nA,1,2,3\n');
	expect(readTable('a.csv', csv, all).columns).toEqual(['Item', 'Price', 'Price (2)', 'Column 4']);
	expect(readTable('a.csv', csv, { ...all, columns: ['Price', 'Price (2)'] }).rows).toEqual([
		['1', '2']
	]);
});

test('malformed quotes are reported and oversized rows never stall paging', () => {
	const broken = readTable('a.csv', Buffer.from('Item,Text\n1,"open\n2,next\n'), all);
	expect((broken as { warning?: string }).warning).toContain('record 2');
	const wide = Buffer.from(
		Array.from({ length: 25 }, (_, i) => 'c' + i).join() +
			'\n' +
			Array(25).fill('x'.repeat(4000)).join()
	);
	expect(() => readTable('a.csv', wide, all)).toThrow('Select fewer columns');
	expect(readTable('a.csv', wide, { ...all, columns: ['c1'] }).nextOffset).toBeNull();
});

test('stored files are parsed in the child process and errors are passed back', async () => {
	const zip = new JSZip();
	zip.file('1 - a.csv', 'Item,Price\n' + '001,2\n'.repeat(50000));
	const stored = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
	expect(await parseStored('a.csv', stored, { ...all, limit: 1 })).toMatchObject({
		bytes: 300011,
		rows: [['001', '2']],
		total: 50000,
		nextOffset: 1
	});
	expect(parseStored('a.csv', stored, { ...all, columns: ['Nope'] })).rejects.toThrow(
		'Unknown column'
	);
});

test('image downloads are named after the URL and real format', () => {
	expect(imageName('https://content.etilize.com/2000/101.jpg', 'jpeg')).toBe('101.jpg');
	expect(imageName('https://cdn.shopify.com/files/A%20b_wp.png?v=1', 'webp')).toBe('A b_wp.webp');
	expect(imageName('https://cdn.shopify.com/files/%E0%A4%A.png', 'png')).toBe('%E0%A4%A.png');
	expect(imageName('https://cdn.shopify.com/', 'png')).toBe('image.png');
});
