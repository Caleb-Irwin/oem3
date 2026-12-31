import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, depends }) => {
	depends('oem3:connections');
	return { integration: await locals.client.integrations.get.query() };
};
