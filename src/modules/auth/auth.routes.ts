import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireBoundDevice } from '../../middlewares/device-binding.middleware.js';
import { apiRateLimit, authRateLimit } from '../../middlewares/rate-limit.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  acceptInvitationHandler,
  getMeHandler,
  loginHandler,
  logoutHandler,
  refreshHandler,
  registerHandler,
} from './auth.controller.js';
import {
  acceptInvitationSchema,
  loginSchema,
  logoutSchema,
  refreshTokenSchema,
  registerSchema,
} from './auth.schema.js';

export const authRouter = Router();

authRouter.post('/register', authRateLimit, validate({ body: registerSchema }), registerHandler);
authRouter.post('/login', authRateLimit, validate({ body: loginSchema }), loginHandler);
authRouter.post('/refresh', authRateLimit, validate({ body: refreshTokenSchema }), refreshHandler);
authRouter.post(
  '/invitations/accept',
  authRateLimit,
  validate({ body: acceptInvitationSchema }),
  acceptInvitationHandler,
);

authRouter.post(
  '/logout',
  apiRateLimit,
  authenticate,
  requireBoundDevice,
  validate({ body: logoutSchema }),
  logoutHandler,
);
authRouter.get('/me', apiRateLimit, authenticate, requireBoundDevice, getMeHandler);
