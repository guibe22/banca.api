import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireBoundDevice } from '../../middlewares/device-binding.middleware.js';
import { requirePermission } from '../../middlewares/permission.middleware.js';
import { apiRateLimit } from '../../middlewares/rate-limit.middleware.js';
import { requireActiveSubscription } from '../../middlewares/subscription.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { PERMISSIONS } from '../../shared/constants/permissions.constants.js';
import {
  createCapitalMovementHandler,
  createCashCloseHandler,
  listCapitalMovementsHandler,
  previewCashCloseHandler,
  reopenCashCloseHandler,
} from './capital.controller.js';
import {
  capitalBancaParamsSchema,
  cashCloseIdParamsSchema,
  cashClosePreviewQuerySchema,
  createCapitalMovementSchema,
  createCashCloseSchema,
  listCapitalMovementsQuerySchema,
  reopenCashCloseSchema,
} from './capital.schema.js';

export const capitalRouter = Router();

const authDevice = [apiRateLimit, authenticate, requireBoundDevice];
const authDeviceSub = [...authDevice, requireActiveSubscription];

capitalRouter.get(
  '/:bancaId/capital/movements',
  ...authDevice,
  requirePermission(PERMISSIONS.CAPITAL_READ),
  validate({ params: capitalBancaParamsSchema, query: listCapitalMovementsQuerySchema }),
  listCapitalMovementsHandler,
);

capitalRouter.post(
  '/:bancaId/capital/movements',
  ...authDeviceSub,
  requirePermission(PERMISSIONS.CAPITAL_MANAGE),
  validate({ params: capitalBancaParamsSchema, body: createCapitalMovementSchema }),
  createCapitalMovementHandler,
);

capitalRouter.get(
  '/:bancaId/cash-closes/preview',
  ...authDevice,
  requirePermission(PERMISSIONS.CASH_CLOSE_READ),
  validate({ params: capitalBancaParamsSchema, query: cashClosePreviewQuerySchema }),
  previewCashCloseHandler,
);

capitalRouter.post(
  '/:bancaId/cash-closes',
  ...authDeviceSub,
  requirePermission(PERMISSIONS.CASH_CLOSE_MANAGE),
  validate({ params: capitalBancaParamsSchema, body: createCashCloseSchema }),
  createCashCloseHandler,
);

capitalRouter.post(
  '/:bancaId/cash-closes/:id/reopen',
  ...authDeviceSub,
  requirePermission(PERMISSIONS.CASH_CLOSE_REOPEN),
  validate({ params: cashCloseIdParamsSchema, body: reopenCashCloseSchema }),
  reopenCashCloseHandler,
);
