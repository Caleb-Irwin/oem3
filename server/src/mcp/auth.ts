import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import {
	InvalidGrantError,
	InvalidTokenError,
	InvalidRequestError
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { sql } from 'drizzle-orm';
import { db } from '../db';
import { appRouter } from '../appRouter';
import type { jwtFields } from '../routers/user';

import { clientId, effectiveAccess } from './config';
const redirect = 'https://claude.ai/api/mcp/auth_callback';
const secret = () => randomBytes(32).toString('base64url');
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export function oauth(resource: URL): OAuthServerProvider {
	function check(target?: URL, scopes?: string[]) {
		if ((target && target.href !== resource.href) || scopes?.some((s) => s !== 'oem3'))
			throw new InvalidRequestError('Invalid OEM3 resource or scope');
	}
	async function rotate(key: 'code_hash' | 'refresh_hash', value: string) {
		const access = secret(),
			refresh = secret();
		const rows =
			await db.execute(sql`UPDATE mcp_grants SET code_hash=null,challenge=null, connected_at=case when code_hash is not null then now() else connected_at end,
   access_hash=${digest(access)}, refresh_hash=${digest(refresh)},
   access_until=now()+interval '1 hour', expires=now()+interval '30 days'
   WHERE ${sql.identifier(key)}=${digest(value)} AND resource=${resource.href} AND expires>now() RETURNING username`);
		if (!rows.length) throw new InvalidGrantError('Expired or consumed grant');
		return {
			access_token: access,
			refresh_token: refresh,
			expires_in: 3600,
			token_type: 'Bearer',
			scope: 'oem3'
		};
	}
	return {
		clientsStore: {
			async getClient(id) {
				return id === clientId
					? {
							client_id: clientId,
							redirect_uris: [redirect],
							token_endpoint_auth_method: 'none',
							grant_types: ['authorization_code', 'refresh_token'],
							response_types: ['code']
						}
					: undefined;
			}
		},
		async authorize(_, params, res) {
			check(params.resource, params.scopes);
			if (!/^[\w-]{43}$/.test(params.codeChallenge)) throw new InvalidRequestError('S256 required');
			const req = res.req;
			res.set({
				'Cache-Control': 'no-store',
				'Referrer-Policy': 'same-origin',
				'Content-Security-Policy':
					"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"
			});
			if (req.method === 'GET') {
				const fields = {
					client_id: clientId,
					redirect_uri: redirect,
					response_type: 'code',
					code_challenge_method: 'S256',
					code_challenge: params.codeChallenge,
					resource: resource.href,
					state: params.state ?? ''
				};
				res.type('html')
					.send(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Connect Claude to OEM3</title>
     <style>body{font:17px/1.5 system-ui;max-width:28rem;margin:10vh auto;padding:1rem;color:#182636}fieldset{border:1px solid #b8c5d2;border-radius:.5rem;margin:1rem 0}fieldset label{display:block;padding:.6rem;cursor:pointer}input:not([type=radio]),button{box-sizing:border-box;width:100%;padding:.75rem;margin:.25rem 0 1rem;font:inherit}button{color:white;background:#154477;border:none;border-radius:.4rem}</style>
     <h1>Connect Claude to OEM3</h1><p>Allow Claude to read business data including private label sheets. Your OEM3 account sets the maximum access. Administration is always excluded.</p>
     <p>Only continue if you started this connection in Claude. Close this tab to cancel.</p>
     <form method="post" action="/authorize">${Object.entries(fields)
				.map(([k, v]) => `<input type="hidden" name="${k}" value="${Bun.escapeHTML(v)}">`)
				.join('')}
     <label>OEM3 username<input required name="username" autocomplete="username"></label>
     <label>Password<input type="password" required name="password" autocomplete="current-password"></label>
     <fieldset><legend>Access for this connection</legend>
     <label><input type="radio" name="access" value="read" checked> <strong>Read only</strong><br>Search, inspect items and run reports.</label>
     <label><input type="radio" name="access" value="write"> <strong>Read and write</strong><br>Also allow changes, including deletion, pricing and live Shopify updates. Requires write access from your administrator.</label></fieldset>
     <button>Sign in and authorize Claude</button></form>`);
				return;
			}
			if (req.headers.origin !== resource.origin) {
				res.sendStatus(403);
				return;
			}
			const username = String(req.body.username).toLowerCase();
			const login = await appRouter
				.createCaller({ user: null })
				.user.login({ username, password: req.body.password })
				.catch(() => null);
			if (!login) {
				res.status(403).send('Sign-in failed or account not enabled. Go back and try again.');
				return;
			}
			const canWrite = req.body.access === 'write';
			const code = secret();
			const granted = await db.transaction(async (tx) => {
				const [account] = await tx.execute(
					sql`select "permissionLevel",mcp_access from users where username=${username} for update`
				);
				const access = effectiveAccess(account?.['permissionLevel'], account?.['mcp_access']);
				if (access === 'disabled' || (canWrite && access !== 'write')) return false;
				await tx.execute(sql`delete from mcp_grants where expires<=now()`);
				await tx.execute(sql`insert into mcp_grants(id,username,resource,challenge,code_hash,expires,can_write)
     values(${randomUUID()},${username},${resource.href},${params.codeChallenge},${digest(code)},now()+interval '3 minutes',${canWrite})`);
				return true;
			});
			if (!granted) {
				res
					.status(403)
					.send(
						'This account cannot grant that access. Check AI & Integrations for your access level.'
					);
				return;
			}
			const url = new URL(redirect);
			url.searchParams.set('code', code);
			if (params.state) url.searchParams.set('state', params.state);
			res.redirect(303, url.href);
		},
		async challengeForAuthorizationCode(_, code) {
			const [row] = await db.execute(
				sql`select challenge from mcp_grants where code_hash=${digest(code)} and resource=${resource.href} and expires>now()`
			);
			if (!row) throw new InvalidGrantError('Invalid code');
			return String(row['challenge']);
		},
		async exchangeAuthorizationCode(_, code, _verifier, uri, target) {
			check(target);
			if (uri !== redirect) throw new InvalidGrantError('Invalid callback');
			return rotate('code_hash', code);
		},
		async exchangeRefreshToken(_, token, scopes, target) {
			check(target, scopes);
			return rotate('refresh_hash', token);
		},
		async revokeToken(_, { token }) {
			const hash = digest(token);
			await db.execute(
				sql`delete from mcp_grants where access_hash=${hash} or refresh_hash=${hash}`
			);
		},
		async verifyAccessToken(token) {
			const [row] =
				await db.execute(sql`select username,"permissionLevel",mcp_access,can_write,extract(epoch from access_until) as exp
    from mcp_grants join users using(username) where access_hash=${digest(token)}
    and resource=${resource.href} and access_until>now() and expires>now()`);
			const access = effectiveAccess(row?.['permissionLevel'], row?.['mcp_access']);
			if (access === 'disabled') throw new InvalidTokenError('Reconnect OEM3');
			const user: jwtFields = {
				username: String(row['username']),
				permissionLevel: access !== 'write' || !row['can_write'] ? 'viewer' : 'general',
				exp: Number(row['exp']),
				iat: Number(row['exp']) - 3600
			};
			return { token, clientId, resource, scopes: ['oem3'], expiresAt: user.exp, extra: { user } };
		}
	};
}
