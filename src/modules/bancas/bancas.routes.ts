import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireBoundDevice } from '../../middlewares/device-binding.middleware.js';
import { requireAnyPermission, requirePermission } from '../../middlewares/permission.middleware.js';
import { apiRateLimit } from '../../middlewares/rate-limit.middleware.js';
import { requireActiveSubscription } from '../../middlewares/subscription.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { PERMISSIONS } from '../../shared/constants/permissions.constants.js';
import {
  createBancaHandler,
  createBetLimitHandler,
  deleteBancaHandler,
  deleteBetLimitHandler,
  getBancaHandler,
  getEffectivePayoutConfigHandler,
  getExposureHandler,
  listBancasHandler,
  listBetLimitsHandler,
  listPayoutConfigsHandler,
  updateBancaHandler,
  updateBetLimitHandler,
  upsertPayoutConfigHandler,
} from './bancas.controller.js';
import {
  bancaIdParamSchema,
  bancaScopedParamSchema,
  betLimitParamsSchema,
  createBancaSchema,
  createBetLimitSchema,
  effectivePayoutQuerySchema,
  exposureQuerySchema,
  listBancasQuerySchema,
  listBetLimitsQuerySchema,
  updateBancaSchema,
  updateBetLimitSchema,
  upsertPayoutConfigSchema,
} from './bancas.schema.js';

export const bancasRouter = Router();

const authDeviceSub = [apiRateLimit, authenticate, requireBoundDevice, requireActiveSubscription];

// CRUD Bancas
bancasRouter.get(
  '/',
  ...authDeviceSub,
  requirePermission(PERMISSIONS.BANCAS_READ),
  validate({ query: listBancasQuerySchema }),
  listBancasHandler,
);
bancasRouter.post(
  '/',
  ...authDeviceSub,
  requirePermission(PERMISSIONS.BANCAS_CREATE),
  validate({ body: createBancaSchema }),
  createBancaHandler,
);
bancasRouter.get(
  '/:id',
  ...authDeviceSub,
  requirePermission(PERMISSIONS.BANCAS_READ),
  validate({ params: bancaIdParamSchema }),
  getBancaHandler,
);
bancasRouter.patch(
  '/:id',
  ...authDeviceSub,
  requirePermission(PERMISSIONS.BANCAS_UPDATE),
  validate({ params: bancaIdParamSchema, body: updateBancaSchema }),
  updateBancaHandler,
);
bancasRouter.delete(
  '/:id',
  ...authDeviceSub,
  requirePermission(PERMISSIONS.BANCAS_DELETE),
  validate({ params: bancaIdParamSchema }),
  deleteBancaHandler,
);

// Payout Configs
bancasRouter.get(
  '/:bancaId/payout-configs',
  ...authDeviceSub,
  requireAnyPermission(PERMISSIONS.PAYOUTS_READ, PERMISSIONS.PAYOUTS_MANAGE),
  validate({ params: bancaScopedParamSchema }),
  listPayoutConfigsHandler,
);
bancasRouter.put(
  '/:bancaId/payout-configs',
  ...authDeviceSub,
  requirePermission(PERMISSIONS.PAYOUTS_MANAGE),
  validate({ params: bancaScopedParamSchema, body: upsertPayoutConfigSchema }),
  upsertPayoutConfigHandler,
);
bancasRouter.get(
  '/:bancaId/payout-configs/effective',
  ...authDeviceSub,
  requireAnyPermission(PERMISSIONS.TICKETS_CREATE, PERMISSIONS.PAYOUTS_READ, PERMISSIONS.PAYOUTS_MANAGE),
  validate({ params: bancaScopedParamSchema, query: effectivePayoutQuerySchema }),
  getEffectivePayoutConfigHandler,
);

// Bet Limits
bancasRouter.get(
  '/:bancaId/bet-limits',
  ...authDeviceSub,
  requireAnyPermission(PERMISSIONS.LIMITS_READ, PERMISSIONS.LIMITS_MANAGE),
  validate({ params: bancaScopedParamSchema, query: listBetLimitsQuerySchema }),
  listBetLimitsHandler,
);
bancasRouter.post(
  '/:bancaId/bet-limits',
  ...authDeviceSub,
  requirePermission(PERMISSIONS.LIMITS_MANAGE),
  validate({ params: bancaScopedParamSchema, body: createBetLimitSchema }),
  createBetLimitHandler,
);
bancasRouter.patch(
  '/:bancaId/bet-limits/:limitId',
  ...authDeviceSub,
  requirePermission(PERMISSIONS.LIMITS_MANAGE),
  validate({ params: betLimitParamsSchema, body: updateBetLimitSchema }),
  updateBetLimitHandler,
);
bancasRouter.delete(
  '/:bancaId/bet-limits/:limitId',
  ...authDeviceSub,
  requirePermission(PERMISSIONS.LIMITS_MANAGE),
  validate({ params: betLimitParamsSchema }),
  deleteBetLimitHandler,
);

// Live Exposure
bancasRouter.get(
  '/:bancaId/exposure',
  ...authDeviceSub,
  requireAnyPermission(PERMISSIONS.LIMITS_READ, PERMISSIONS.LIMITS_MANAGE),
  validate({ params: bancaScopedParamSchema, query: exposureQuerySchema }),
  getExposureHandler,
);
