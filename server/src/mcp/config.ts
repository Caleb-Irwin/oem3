export const clientId = 'oem3-claude';
export const allowedUsers = new Set(
	(process.env['MCP_USERS'] ?? '')
		.split(',')
		.map((u) => u.trim().toLowerCase())
		.filter(Boolean)
);
