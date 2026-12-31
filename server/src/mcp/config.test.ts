import { expect, test } from 'bun:test';
import { connectorOrigin, effectiveAccess, reportingUrl } from './config';

test('authorization never exceeds either permission', () => {
	for (const role of ['admin', 'general', 'viewer', 'public', null])
		expect(effectiveAccess(role, 'disabled')).toBe('disabled');
	expect(effectiveAccess('admin', 'read')).toBe('read');
	expect(effectiveAccess('general', 'write')).toBe('write');
	expect(effectiveAccess('viewer', 'write')).toBe('read');
	expect(effectiveAccess('public', 'read')).toBe('disabled');
	expect(effectiveAccess('general', undefined)).toBe('disabled');
});
test('Railway origin, local default and explicit override', () => {
	expect(connectorOrigin({ RAILWAY_PUBLIC_DOMAIN: 'app.example.com' })).toBe(
		'https://app.example.com'
	);
	expect(connectorOrigin({ DEV: 'TRUE' })).toBe('http://localhost:3000');
	expect(
		connectorOrigin({
			MCP_ORIGIN: 'https://other.example/',
			RAILWAY_PUBLIC_DOMAIN: 'app.example.com'
		})
	).toBe('https://other.example');
	expect(() => connectorOrigin({})).toThrow();
	expect(() => connectorOrigin({ MCP_ORIGIN: 'http://app.example' })).toThrow();
});
test('dedicated URL preserves database, host and TLS without application login options', () => {
	const password = 'a'.repeat(40);
	const url = new URL(
		reportingUrl(
			'postgres://app:example@db.internal:5544/?sslmode=require&user=app&options=test',
			password
		)
	);
	expect(url.href).toBe(
		'postgres://oem3_agent:' + password + '@db.internal:5544/app?sslmode=require'
	);
	expect(new URL(reportingUrl('postgres://app@db/store', password)).pathname).toBe('/store');
	expect(() => reportingUrl('postgres://app@db/store', 'short')).toThrow();
});
