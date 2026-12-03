import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireBoundDevice } from '../../middlewares/device-binding.middleware.js';
import { requirePermission } from '../../middlewares/permission.middleware.js';
import { apiRateLimit } from '../../middlewares/rate-limit.middleware.js';
import { requireActiveSubscription } from '../../middlewares/subscription.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { PERMISSIONS } from '../../shared/constants/permissions.constants.js';
import {
  createCustomerHandler,
  createCustomerPaymentHandler,
  deleteCustomerHandler,
  getCustomerHandler,
  getCustomerStatementHandler,
  importContactsHandler,
  listCustomersHandler,
  markPaymentReceiptSharedHandler,
  updateCustomerHandler,
} from './customers.controller.js';
import {
  createCustomerPaymentSchema,
  createCustomerSchema,
  customerIdParamSchema,
  customerPaymentReceiptParamsSchema,
  customerStatementQuerySchema,
  importContactsSchema,
  listCustomersQuerySchema,
  updateCustomerSchema,
} from './customers.schema.js';

export const customersRouter = Router();

const authDevice = [apiRateLimit, authenticate, requireBoundDevice];
const authDeviceSub = [...authDevice, requireActiveSubscription];

customersRouter.get(
  '/',
  ...authDevice,
  requirePermission(PERMISSIONS.CUSTOMERS_READ),
  validate({ query: listCustomersQuerySchema }),
  listCustomersHandler,
);

customersRouter.post(
  '/import-contacts',
  ...authDeviceSub,
  requirePermission(PERMISSIONS.CUSTOMERS_CREATE),
  validate({ body: importContactsSchema }),
  importContactsHandler,
);

customersRouter.post(
  '/',
  ...authDeviceSub,
  requirePermission(PERMISSIONS.CUSTOMERS_CREATE),
  validate({ body: createCustomerSchema }),
  createCustomerHandler,
);

customersRouter.get(
  '/:id',
  ...authDevice,
  requirePermission(PERMISSIONS.CUSTOMERS_READ),
  validate({ params: customerIdParamSchema }),
  getCustomerHandler,
);

customersRouter.patch(
  '/:id',
  ...authDeviceSub,
  requirePermission(PERMISSIONS.CUSTOMERS_UPDATE),
  validate({ params: customerIdParamSchema, body: updateCustomerSchema }),
  updateCustomerHandler,
);

customersRouter.delete(
  '/:id',
  ...authDeviceSub,
  requirePermission(PERMISSIONS.CUSTOMERS_DELETE),
  validate({ params: customerIdParamSchema }),
  deleteCustomerHandler,
);

customersRouter.post(
  '/:id/payments',
  ...authDeviceSub,
  requirePermission(PERMISSIONS.CUSTOMERS_COLLECT),
  validate({ params: customerIdParamSchema, body: createCustomerPaymentSchema }),
  createCustomerPaymentHandler,
);

customersRouter.get(
  '/:id/statement',
  ...authDevice,
  requirePermission(PERMISSIONS.CUSTOMERS_READ),
  validate({ params: customerIdParamSchema, query: customerStatementQuerySchema }),
  getCustomerStatementHandler,
);

customersRouter.patch(
  '/:id/payments/:paymentId/receipt-shared',
  ...authDeviceSub,
  requirePermission(PERMISSIONS.CUSTOMERS_COLLECT),
  validate({ params: customerPaymentReceiptParamsSchema }),
  markPaymentReceiptSharedHandler,
);
