import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireBoundDevice } from '../../middlewares/device-binding.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { syncController, syncPullQuerySchema } from './sync.controller.js';

export const syncRouter = Router();

syncRouter.use(authenticate, requireBoundDevice);

syncRouter.get('/pull', validate({ query: syncPullQuerySchema }), (req, res, next) =>
  syncController.pull(req, res, next),
);
