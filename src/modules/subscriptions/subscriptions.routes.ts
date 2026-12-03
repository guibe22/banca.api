import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireBoundDevice } from '../../middlewares/device-binding.middleware.js';
import { apiRateLimit } from '../../middlewares/rate-limit.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  getCurrentSubscriptionHandler,
  revenueCatWebhookHandler,
  verifyRevenueCatWebhook,
} from './subscriptions.controller.js';
import { revenueCatWebhookSchema } from './subscriptions.schema.js';

export const subscriptionsRouter = Router();

subscriptionsRouter.get('/current', apiRateLimit, authenticate, requireBoundDevice, getCurrentSubscriptionHandler);

subscriptionsRouter.post(
  '/webhooks/revenuecat',
  verifyRevenueCatWebhook,
  validate({ body: revenueCatWebhookSchema }),
  revenueCatWebhookHandler,
);
