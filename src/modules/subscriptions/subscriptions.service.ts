import {
  DeviceStatus,
  PaymentProvider,
  Prisma,
  SubscriptionStatus,
  type Plan,
  type Subscription,
} from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../config/database.js';
import { emitToOrg } from '../../config/socket.js';
import { NotFoundError, UnauthorizedError } from '../../shared/errors/custom.error.js';
import type { RevenueCatWebhookInput } from './subscriptions.schema.js';

const customLimitsSchema = z
  .object({
    maxDevices: z.number().int().positive().optional(),
    maxBancas: z.number().int().positive().optional(),
    maxUsers: z.number().int().positive().optional(),
  })
  .passthrough();

export interface EffectivePlanLimits {
  maxDevices: number;
  maxBancas: number;
  maxUsers: number;
  features: Record<string, unknown>;
}

export function resolveEffectiveLimits(
  subscription: Pick<Subscription, 'customLimits'>,
  plan: Pick<Plan, 'maxDevices' | 'maxBancas' | 'maxUsers' | 'limits'>,
): EffectivePlanLimits {
  const baseLimits =
    plan.limits && typeof plan.limits === 'object' && !Array.isArray(plan.limits)
      ? { ...(plan.limits as Record<string, unknown>) }
      : {};

  const customRaw =
    subscription.customLimits &&
    typeof subscription.customLimits === 'object' &&
    !Array.isArray(subscription.customLimits)
      ? (subscription.customLimits as Record<string, unknown>)
      : {};

  const parsedCustom = customLimitsSchema.safeParse(customRaw);

  const maxDevices =
    parsedCustom.success && parsedCustom.data.maxDevices != null
      ? parsedCustom.data.maxDevices
      : plan.maxDevices;

  const maxBancas =
    parsedCustom.success && parsedCustom.data.maxBancas != null
      ? parsedCustom.data.maxBancas
      : plan.maxBancas;

  const maxUsers =
    parsedCustom.success && parsedCustom.data.maxUsers != null
      ? parsedCustom.data.maxUsers
      : plan.maxUsers;

  const {
    maxDevices: _cd,
    maxBancas: _cb,
    maxUsers: _cu,
    ...customExtra
  } = customRaw;

  return {
    maxDevices,
    maxBancas,
    maxUsers,
    features: {
      ...baseLimits,
      ...customExtra,
    },
  };
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function extractOrganizationIdFromRevenueCat(event: RevenueCatWebhookInput['event']): string | null {
  const attrOrgId =
    event.subscriber_attributes?.organizationId?.value ??
    event.subscriber_attributes?.organization_id?.value;

  const candidates = [
    attrOrgId,
    event.app_user_id,
    event.original_app_user_id,
    ...(event.aliases ?? []),
  ];

  for (const raw of candidates) {
    if (!raw) continue;
    const trimmed = raw.trim();
    const cleaned = trimmed.startsWith('org:') ? trimmed.slice(4) : trimmed;
    if (UUID_REGEX.test(cleaned)) {
      return cleaned;
    }
  }
  return null;
}

function mapRevenueCatEventToStatus(
  eventType: string,
  expirationAt: Date | null,
): { status: SubscriptionStatus | null; setCancelledAt: boolean; setLastPaymentAt: boolean } {
  const normalized = eventType.toUpperCase();
  const now = new Date();

  switch (normalized) {
    case 'INITIAL_PURCHASE':
    case 'RENEWAL':
    case 'UNCANCELLATION':
    case 'PRODUCT_CHANGE':
    case 'NON_RENEWING_PURCHASE':
      return {
        status: SubscriptionStatus.ACTIVE,
        setCancelledAt: false,
        setLastPaymentAt: normalized === 'INITIAL_PURCHASE' || normalized === 'RENEWAL',
      };
    case 'CANCELLATION':
      return {
        status:
          expirationAt && expirationAt.getTime() > now.getTime()
            ? SubscriptionStatus.ACTIVE
            : SubscriptionStatus.CANCELLED,
        setCancelledAt: true,
        setLastPaymentAt: false,
      };
    case 'EXPIRATION':
      return {
        status: SubscriptionStatus.EXPIRED,
        setCancelledAt: false,
        setLastPaymentAt: false,
      };
    case 'BILLING_ISSUE':
      return {
        status: SubscriptionStatus.PAST_DUE,
        setCancelledAt: false,
        setLastPaymentAt: false,
      };
    case 'SUBSCRIPTION_PAUSED':
      return {
        status: SubscriptionStatus.SUSPENDED,
        setCancelledAt: false,
        setLastPaymentAt: false,
      };
    default:
      return {
        status: null,
        setCancelledAt: false,
        setLastPaymentAt: false,
      };
  }
}

export class SubscriptionsService {
  async getCurrentSubscription(organizationId: string | null) {
    if (!organizationId) {
      throw new UnauthorizedError('Contexto de organización requerido para consultar la suscripción.');
    }

    const [subscription, sysConfig, activeDevices, activeBancas, activeUsers] = await Promise.all([
      prisma.subscription.findUnique({
        where: { organizationId },
        include: { plan: true },
      }),
      prisma.systemConfig.findUnique({
        where: { id: 'default' },
        select: {
          subscriptionsEnforcementEnabled: true,
          deviceBindingEnforcementEnabled: true,
          subscriptionGraceDays: true,
          upgradeUrl: true,
        },
      }),
      prisma.userDevice.count({
        where: { organizationId, status: DeviceStatus.ACTIVE },
      }),
      prisma.banca.count({
        where: { organizationId, isActive: true, deletedAt: null },
      }),
      prisma.user.count({
        where: { organizationId, isActive: true, deletedAt: null },
      }),
    ]);

    if (!subscription) {
      throw new NotFoundError('La organización no tiene una suscripción registrada.');
    }

    const effectiveLimits = resolveEffectiveLimits(subscription, subscription.plan);

    return {
      subscription: {
        id: subscription.id,
        organizationId: subscription.organizationId,
        provider: subscription.provider,
        status: subscription.status,
        trialEndsAt: subscription.trialEndsAt,
        currentPeriodStart: subscription.currentPeriodStart,
        currentPeriodEnd: subscription.currentPeriodEnd,
        cancelledAt: subscription.cancelledAt,
        lastPaymentAt: subscription.lastPaymentAt,
        graceDaysBeforeSuspend:
          subscription.graceDaysBeforeSuspend ?? sysConfig?.subscriptionGraceDays ?? 7,
        customLimits: subscription.customLimits,
        updatedAt: subscription.updatedAt,
      },
      plan: {
        id: subscription.plan.id,
        code: subscription.plan.code,
        name: subscription.plan.name,
        description: subscription.plan.description,
        monthlyPrice: subscription.plan.monthlyPrice.toFixed(2),
        currency: subscription.plan.currency,
        maxDevices: subscription.plan.maxDevices,
        maxBancas: subscription.plan.maxBancas,
        maxUsers: subscription.plan.maxUsers,
        limits: subscription.plan.limits,
        revenueCatEntitlementId: subscription.plan.revenueCatEntitlementId,
        trialDays: subscription.plan.trialDays,
      },
      effectiveLimits,
      usage: {
        devices: {
          used: activeDevices,
          max: effectiveLimits.maxDevices,
          remaining: Math.max(0, effectiveLimits.maxDevices - activeDevices),
        },
        bancas: {
          used: activeBancas,
          max: effectiveLimits.maxBancas,
          remaining: Math.max(0, effectiveLimits.maxBancas - activeBancas),
        },
        users: {
          used: activeUsers,
          max: effectiveLimits.maxUsers,
          remaining: Math.max(0, effectiveLimits.maxUsers - activeUsers),
        },
      },
      enforcement: {
        subscriptionsEnabled: sysConfig?.subscriptionsEnforcementEnabled ?? false,
        deviceBindingEnabled: sysConfig?.deviceBindingEnforcementEnabled ?? true,
        upgradeUrl: sysConfig?.upgradeUrl ?? null,
      },
    };
  }

  async handleRevenueCatWebhook(payload: RevenueCatWebhookInput) {
    const { event } = payload;
    const externalEventId = event.id;

    // Idempotencia rápida antes de abrir transacción
    const existingEvent = await prisma.subscriptionEvent.findUnique({
      where: { externalEventId },
      select: { id: true, subscriptionId: true, processedAt: true },
    });

    if (existingEvent) {
      return {
        duplicate: true,
        eventId: existingEvent.id,
        externalEventId,
        processedAt: existingEvent.processedAt,
      };
    }

    const organizationId = extractOrganizationIdFromRevenueCat(event);
    const entitlementIds = [
      ...(event.entitlement_ids ?? []),
      ...(event.entitlement_id ? [event.entitlement_id] : []),
    ].filter(Boolean);

    const periodStart = event.purchased_at_ms ? new Date(event.purchased_at_ms) : null;
    const periodEnd = event.expiration_at_ms ? new Date(event.expiration_at_ms) : null;
    const { status: mappedStatus, setCancelledAt, setLastPaymentAt } = mapRevenueCatEventToStatus(
      event.type,
      periodEnd,
    );

    let realtimeUpdate: {
      organizationId: string;
      status: SubscriptionStatus;
      planCode: string;
      maxDevices: number;
      currentPeriodEnd: Date | null;
    } | null = null;

    try {
      const result = await prisma.$transaction(async (tx) => {
        const subscription = organizationId
          ? await tx.subscription.findUnique({
              where: { organizationId },
              include: { plan: true },
            })
          : null;

        let targetPlan = subscription?.plan ?? null;
        if (entitlementIds.length > 0) {
          const matchedPlan = await tx.plan.findFirst({
            where: {
              revenueCatEntitlementId: { in: entitlementIds },
              isActive: true,
            },
            orderBy: { sortOrder: 'desc' },
          });
          if (matchedPlan) {
            targetPlan = matchedPlan;
          }
        }

        let updatedSubscription = subscription;

        if (subscription) {
          const updateData: Prisma.SubscriptionUpdateInput = {
            provider: PaymentProvider.REVENUE_CAT,
          };

          if (targetPlan && targetPlan.id !== subscription.planId) {
            updateData.plan = { connect: { id: targetPlan.id } };
          }
          if (mappedStatus) {
            updateData.status = mappedStatus;
          }
          if (periodStart) {
            updateData.currentPeriodStart = periodStart;
          }
          if (periodEnd) {
            updateData.currentPeriodEnd = periodEnd;
          }
          if (setCancelledAt) {
            updateData.cancelledAt = new Date();
          } else if (
            mappedStatus === SubscriptionStatus.ACTIVE &&
            subscription.cancelledAt !== null
          ) {
            updateData.cancelledAt = null;
          }
          if (setLastPaymentAt) {
            updateData.lastPaymentAt = periodStart ?? new Date();
          }

          updatedSubscription = await tx.subscription.update({
            where: { id: subscription.id },
            data: updateData,
            include: { plan: true },
          });

          const effectiveLimits = resolveEffectiveLimits(
            updatedSubscription,
            updatedSubscription.plan,
          );

          realtimeUpdate = {
            organizationId: updatedSubscription.organizationId,
            status: updatedSubscription.status,
            planCode: updatedSubscription.plan.code,
            maxDevices: effectiveLimits.maxDevices,
            currentPeriodEnd: updatedSubscription.currentPeriodEnd,
          };
        }

        const createdEvent = await tx.subscriptionEvent.create({
          data: {
            subscriptionId: updatedSubscription?.id ?? null,
            provider: PaymentProvider.REVENUE_CAT,
            externalEventId,
            eventType: event.type,
            payload: payload as unknown as Prisma.InputJsonValue,
          },
        });

        return {
          duplicate: false,
          eventId: createdEvent.id,
          externalEventId,
          subscriptionId: updatedSubscription?.id ?? null,
          status: updatedSubscription?.status ?? null,
        };
      });

      if (realtimeUpdate) {
        const update = realtimeUpdate as {
          organizationId: string;
          status: SubscriptionStatus;
          planCode: string;
          maxDevices: number;
          currentPeriodEnd: Date | null;
        };
        emitToOrg(update.organizationId, 'subscription:updated', {
          status: update.status,
          planCode: update.planCode,
          maxDevices: update.maxDevices,
          currentPeriodEnd: update.currentPeriodEnd,
        });
      }

      return result;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return {
          duplicate: true,
          externalEventId,
        };
      }
      throw err;
    }
  }
}

export const subscriptionsService = new SubscriptionsService();
