import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireBoundDevice } from '../../middlewares/device-binding.middleware.js';
import { requireRole } from '../../middlewares/permission.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { ROLE_CODES } from '../../shared/constants/permissions.constants.js';
import { lotteriesController } from './lotteries.controller.js';
import {
  correctResultBodySchema,
  correctResultParamSchema,
  drawsTodayQuerySchema,
  listResultsQuerySchema,
  manualResultSchema,
} from './lotteries.schema.js';

export const lotteriesRouter = Router();

lotteriesRouter.use(authenticate, requireBoundDevice);

lotteriesRouter.get('/companies', (req, res, next) =>
  lotteriesController.listCompanies(req, res, next),
);

lotteriesRouter.get(
  '/draws/today',
  validate({ query: drawsTodayQuerySchema }),
  (req, res, next) => lotteriesController.getDrawsToday(req, res, next),
);

export const resultsRouter = Router();

resultsRouter.use(authenticate, requireBoundDevice);

resultsRouter.get(
  '/',
  validate({ query: listResultsQuerySchema }),
  (req, res, next) => lotteriesController.listResults(req, res, next),
);

export const adminResultsRouter = Router();

adminResultsRouter.use(authenticate, requireRole(ROLE_CODES.SUPER_ADMIN));

adminResultsRouter.post(
  '/manual',
  validate({ body: manualResultSchema }),
  (req, res, next) => lotteriesController.createManualResult(req, res, next),
);

adminResultsRouter.patch(
  '/:id/correct',
  validate({ params: correctResultParamSchema, body: correctResultBodySchema }),
  (req, res, next) => lotteriesController.correctResult(req, res, next),
);
