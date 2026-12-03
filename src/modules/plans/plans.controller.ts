import type { NextFunction, Request, Response } from 'express';
import { sendSuccess } from '../../shared/responses/api.response.js';
import { plansService } from './plans.service.js';

export async function listPublicPlansHandler(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const plans = await plansService.listPublicPlans();
    sendSuccess(res, 'Planes disponibles obtenidos correctamente.', plans);
  } catch (err) {
    next(err);
  }
}
