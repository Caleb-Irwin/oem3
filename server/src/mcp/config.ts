export const clientId = 'oem3-claude';
export type Access = 'disabled' | 'read' | 'write';
export function effectiveAccess(role: unknown, access: unknown): Access {
	if (access !== 'write' && access !== 'read') return 'disabled';
	if (role === 'viewer') return 'read';
	return role === 'general' || role === 'admin' ? access : 'disabled';
}

export function reportingUrl(main: string, password: string) {
	if (!/^[a-zA-Z0-9_-]{32,128}$/.test(password))
		throw new Error('Invalid reporting password format');
	const url = new URL(main);
	if (!url.pathname.slice(1)) url.pathname = url.username;
	url.username = 'oem3_agent';
	url.password = password;
	// Do not inherit an application login or role override from the query string.
	for (const key of Array.from(url.searchParams.keys())) {
		if (!['ssl', 'sslmode', 'sslrootcert', 'sslcert', 'sslkey'].includes(key))
			url.searchParams.delete(key);
	}
	return url.href;
}

export function connectorOrigin(env: Record<string, string | undefined>) {
	const origin =
		env['MCP_ORIGIN'] ||
		(env['RAILWAY_PUBLIC_DOMAIN']
			? 'https://' + env['RAILWAY_PUBLIC_DOMAIN']
			: env['DEV'] === 'TRUE'
				? 'http://localhost:' + (env['PORT'] || '3000')
				: '');
	const url = new URL(origin);
	if (
		url.origin !== origin.replace(/\/$/, '') ||
		(url.protocol !== 'https:' &&
			!(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))
	)
		throw new Error('Invalid public origin');
	return url.origin;
}

export const status: {
	endpoint: string | null;
	state: 'disabled' | 'starting' | 'error' | 'ready';
	detail: string;
} = {
	endpoint: null,
	state: 'disabled',
	detail: 'Set MCP_DATABASE_PASSWORD in the server environment to enable MCP.'
};
