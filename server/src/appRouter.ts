import { router } from './trpc';
import { userRouter } from './routers/user';
import { usersRouter } from './routers/users';
import { labelsRouter } from './routers/labels';
import { qbRouter } from './routers/qb';
import { resourcesRouter } from './routers/resources';
import { searchRouter } from './routers/search';
import { guildRouter } from './routers/guild';
import { shopifyRouter } from './routers/shopify';
import { sprRouter } from './routers/spr';
import { unifiedRouter } from './routers/unified';
import { summariesRouter } from './routers/summaries';
import { productRouter } from './routers/product';
import { orderPlannerRouter } from './routers/orderPlanner';
import { priceChangesRouter } from './routers/product/priceChanges';

import { integrationsRouter } from './routers/integrations';

export const appRouter = router({
	user: userRouter,
	integrations: integrationsRouter,
	users: usersRouter,
	labels: labelsRouter,
	resources: resourcesRouter,
	search: searchRouter,
	qb: qbRouter,
	guild: guildRouter,
	shopify: shopifyRouter,
	spr: sprRouter,
	unified: unifiedRouter,
	summaries: summariesRouter,
	product: productRouter,
	priceChanges: priceChangesRouter,
	orderPlanner: orderPlannerRouter
});
