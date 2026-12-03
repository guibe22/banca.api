import { SubscriptionStatus } from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../config/database.js';
import { ForbiddenError, UnauthorizedError } from '../shared/errors/custom.error.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export async function requireActiveSubscription(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new UnauthorizedError('Sesión no autenticada.');
    }

    // SUPER_ADMIN global opera fuera de suscripción tenant
    if (req.user.role === 'SUPER_ADMIN' && !req.user.organizationId) {
      return next();
    }

    const organizationId = req.user.organizationId;
    if (!organizationId) {
      throw new UnauthorizedError('Contexto de organización inválido.');
    }

    const sysConfig = await prisma.systemConfig.findUnique({
      where: { id: 'default' },
      select: {
        subscriptionsEnforcementEnabled: true,
        subscriptionGraceDays: true,
        upgradeUrl: true,
      },
    });

    if (!sysConfig?.subscriptionsEnforcementEnabled) {
      return next();
    }

    const subscription = await prisma.subscription.findUnique({
      where: { organizationId },
      include: { plan: { select: { name: true, code: true } } },
    });

    if (!subscription) {
      throw new ForbiddenError('La organización no cuenta con una suscripción activa.', {
        code: 'SUBSCRIPTION_EXPIRED',
        details: {
          status: 'NONE',
          planName: null,
          expiredAt: null,
          upgradeUrl: sysConfig.upgradeUrl,
        },
      });
    }

    const now = Date.now();
    const graceDays = subscription.graceDaysBeforeSuspend ?? sysConfig.subscriptionGraceDays ?? 7;
    const graceMs = Math.max(0, graceDays) * MS_PER_DAY;

    const failExpired = (expiredAt: Date | null) => {
      throw new ForbiddenError('Tu suscripción ha vencido o está suspendida. Renueva para continuar.', {
        code: 'SUBSCRIPTION_EXPIRED',
        details: {
          status: subscription.status,
          planName: subscription.plan.name,
          expiredAt: expiredAt ? expiredAt.toISOString() : null,
          upgradeUrl: sysConfig.upgradeUrl,
        },
      });
    };

    switch (subscription.status) {
      case SubscriptionStatus.TRIAL: {
        if (subscription.trialEndsAt && now > subscription.trialEndsAt.getTime() + graceMs) {
          failExpired(subscription.trialEndsAt);
        }
        return next();
      }
      case SubscriptionStatus.ACTIVE: {
        if (
          subscription.currentPeriodEnd &&
          now > subscription.currentPeriodEnd.getTime() + graceMs
        ) {
          failExpired(subscription.currentPeriodEnd);
        }
        return next();
      }
      case SubscriptionStatus.PAST_DUE: {
        if (
          !subscription.currentPeriodEnd ||
          now > subscription.currentPeriodEnd.getTime() + graceMs
        ) {
          failExpired(subscription.currentPeriodEnd);
        }
        return next();
      }
      case SubscriptionStatus.SUSPENDED:
      case SubscriptionStatus.CANCELLED:
      case SubscriptionStatus.EXPIRED:
      default: {
        failExpired(subscription.currentPeriodEnd ?? subscription.trialEndsAt ?? subscription.cancelledAt);
      }
    }
  } catch (err) {
    return next(err);
  }
}
