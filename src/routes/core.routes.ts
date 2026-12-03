import { Router } from 'express';
import { adminRouter } from '../modules/admin/admin.routes.js';
import { authRouter } from '../modules/auth/auth.routes.js';
import { bancasRouter } from '../modules/bancas/bancas.routes.js';
import { capitalRouter } from '../modules/capital/capital.routes.js';
import { customersRouter } from '../modules/customers/customers.routes.js';
import { devicesRouter } from '../modules/devices/devices.routes.js';
import { plansRouter } from '../modules/plans/plans.routes.js';
import { subscriptionsRouter } from '../modules/subscriptions/subscriptions.routes.js';

export const coreRouter = Router();

coreRouter.use('/auth', authRouter);
coreRouter.use('/devices', devicesRouter);
coreRouter.use('/plans', plansRouter);
coreRouter.use('/subscriptions', subscriptionsRouter);
coreRouter.use('/admin', adminRouter);
coreRouter.use('/bancas', bancasRouter);
coreRouter.use('/bancas', capitalRouter);
coreRouter.use('/customers', customersRouter);
