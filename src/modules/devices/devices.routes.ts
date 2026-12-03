import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireBoundDevice } from '../../middlewares/device-binding.middleware.js';
import { requirePermission } from '../../middlewares/permission.middleware.js';
import { apiRateLimit } from '../../middlewares/rate-limit.middleware.js';
import { requireActiveSubscription } from '../../middlewares/subscription.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { PERMISSIONS } from '../../shared/constants/permissions.constants.js';
import {
  blockDeviceHandler,
  listDevicesHandler,
  revokeDeviceHandler,
  updatePushTokenHandler,
} from './devices.controller.js';
import {
  deviceActionBodySchema,
  deviceIdParamsSchema,
  listDevicesQuerySchema,
  updatePushTokenSchema,
} from './devices.service.js';

export const devicesRouter = Router();

devicesRouter.use(apiRateLimit, authenticate, requireBoundDevice);

devicesRouter.get(
  '/',
  requireActiveSubscription,
  requirePermission(PERMISSIONS.DEVICES_READ),
  validate({ query: listDevicesQuerySchema }),
  listDevicesHandler,
);

devicesRouter.patch(
  '/push-token',
  validate({ body: updatePushTokenSchema }),
  updatePushTokenHandler,
);

devicesRouter.post(
  '/:id/revoke',
  requireActiveSubscription,
  requirePermission(PERMISSIONS.DEVICES_MANAGE),
  validate({ params: deviceIdParamsSchema, body: deviceActionBodySchema }),
  revokeDeviceHandler,
);

devicesRouter.post(
  '/:id/block',
  requireActiveSubscription,
  requirePermission(PERMISSIONS.DEVICES_MANAGE),
  validate({ params: deviceIdParamsSchema, body: deviceActionBodySchema }),
  blockDeviceHandler,
);
