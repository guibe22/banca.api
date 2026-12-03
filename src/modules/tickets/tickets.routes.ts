import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireBoundDevice } from '../../middlewares/device-binding.middleware.js';
import { requirePermission } from '../../middlewares/permission.middleware.js';
import { requireActiveSubscription } from '../../middlewares/subscription.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { PERMISSIONS } from '../../shared/constants/permissions.constants.js';
import { ticketsController } from './tickets.controller.js';
import {
  claimTicketBodySchema,
  createTicketSchema,
  listTicketsQuerySchema,
  syncTicketsBatchSchema,
  ticketIdParamSchema,
  validateTicketSchema,
  voidTicketBodySchema,
} from './tickets.schema.js';

export const ticketsRouter = Router();

ticketsRouter.use(authenticate, requireBoundDevice);

ticketsRouter.post(
  '/',
  requireActiveSubscription,
  requirePermission(PERMISSIONS.TICKETS_CREATE),
  validate({ body: createTicketSchema }),
  (req, res, next) => ticketsController.create(req, res, next),
);

ticketsRouter.post(
  '/sync',
  requireActiveSubscription,
  requirePermission(PERMISSIONS.TICKETS_CREATE),
  validate({ body: syncTicketsBatchSchema }),
  (req, res, next) => ticketsController.syncBatch(req, res, next),
);

ticketsRouter.post(
  '/validate',
  requirePermission(PERMISSIONS.TICKETS_READ),
  validate({ body: validateTicketSchema }),
  (req, res, next) => ticketsController.validate(req, res, next),
);

ticketsRouter.get(
  '/',
  requirePermission(PERMISSIONS.TICKETS_READ),
  validate({ query: listTicketsQuerySchema }),
  (req, res, next) => ticketsController.list(req, res, next),
);

ticketsRouter.get(
  '/:id',
  requirePermission(PERMISSIONS.TICKETS_READ),
  validate({ params: ticketIdParamSchema }),
  (req, res, next) => ticketsController.getById(req, res, next),
);

ticketsRouter.post(
  '/:id/claim',
  requireActiveSubscription,
  requirePermission(PERMISSIONS.TICKETS_PAY),
  validate({ params: ticketIdParamSchema, body: claimTicketBodySchema }),
  (req, res, next) => ticketsController.claim(req, res, next),
);

ticketsRouter.post(
  '/:id/void',
  requireActiveSubscription,
  requirePermission(PERMISSIONS.TICKETS_VOID),
  validate({ params: ticketIdParamSchema, body: voidTicketBodySchema }),
  (req, res, next) => ticketsController.voidTicket(req, res, next),
);
