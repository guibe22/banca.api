import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireRole } from '../../middlewares/permission.middleware.js';
import { apiRateLimit } from '../../middlewares/rate-limit.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { ROLE_CODES } from '../../shared/constants/permissions.constants.js';
import {
  createAdminPlanHandler,
  deleteAdminPlanHandler,
  getAdminPlanHandler,
  getSystemConfigHandler,
  listAdminPlansHandler,
  overrideOrgSubscriptionHandler,
  updateAdminPlanHandler,
  updateSystemConfigHandler,
} from './admin.controller.js';
import {
  createPlanSchema,
  orgIdParamsSchema,
  overrideOrgSubscriptionSchema,
  planIdParamsSchema,
  updatePlanSchema,
  updateSystemConfigSchema,
} from './admin.schema.js';

export const adminRouter = Router();

adminRouter.use(apiRateLimit, authenticate, requireRole(ROLE_CODES.SUPER_ADMIN));

adminRouter.get('/plans', listAdminPlansHandler);
adminRouter.get('/plans/:id', validate({ params: planIdParamsSchema }), getAdminPlanHandler);
adminRouter.post('/plans', validate({ body: createPlanSchema }), createAdminPlanHandler);
adminRouter.patch(
  '/plans/:id',
  validate({ params: planIdParamsSchema, body: updatePlanSchema }),
  updateAdminPlanHandler,
);
adminRouter.delete('/plans/:id', validate({ params: planIdParamsSchema }), deleteAdminPlanHandler);

adminRouter.patch(
  '/organizations/:orgId/subscription',
  validate({ params: orgIdParamsSchema, body: overrideOrgSubscriptionSchema }),
  overrideOrgSubscriptionHandler,
);

adminRouter.get('/system-config', getSystemConfigHandler);
adminRouter.patch(
  '/system-config',
  validate({ body: updateSystemConfigSchema }),
  updateSystemConfigHandler,
);
