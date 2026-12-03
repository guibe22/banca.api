import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { env } from '../../config/env.js';
import { UnauthorizedError } from '../../shared/errors/custom.error.js';
import { sendSuccess } from '../../shared/responses/api.response.js';
import type { RevenueCatWebhookInput } from './subscriptions.schema.js';
import { subscriptionsService } from './subscriptions.service.js';

function timingSafeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyRevenueCatWebhook(req: Request, _res: Response, next: NextFunction): void {
  const expectedSecret = env.REVENUECAT_WEBHOOK_SECRET;
  if (!expectedSecret) {
    if (env.NODE_ENV === 'production') {
      return next(new UnauthorizedError('Webhook de RevenueCat no configurado.'));
    }
    return next();
  }

  const authHeader = req.headers.authorization ?? '';
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();

  if (!token || (!timingSafeCompare(token, expectedSecret) && !timingSafeCompare(authHeader.trim(), expectedSecret))) {
    return next(new UnauthorizedError('Credencial de webhook inválida.'));
  }

  return next();
}

export async function getCurrentSubscriptionHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await subscriptionsService.getCurrentSubscription(req.user?.organizationId ?? null);
    sendSuccess(res, 'Suscripción actual obtenida correctamente.', data);
  } catch (err) {
    next(err);
  }
}

export async function revenueCatWebhookHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const result = await subscriptionsService.handleRevenueCatWebhook(
      req.body as RevenueCatWebhookInput,
    );
    const message = result.duplicate
      ? 'Evento RevenueCat ya procesado previamente (idempotente).'
      : 'Evento RevenueCat procesado correctamente.';
    sendSuccess(res, message, result);
  } catch (err) {
    next(err);
  }
}
