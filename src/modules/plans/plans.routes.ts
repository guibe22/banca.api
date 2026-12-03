import { Router } from 'express';
import { apiRateLimit } from '../../middlewares/rate-limit.middleware.js';
import { listPublicPlansHandler } from './plans.controller.js';

export const plansRouter = Router();

plansRouter.get('/', apiRateLimit, listPublicPlansHandler);
