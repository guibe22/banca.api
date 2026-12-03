import crypto from 'node:crypto';
import { PaymentProvider, Prisma, SubscriptionStatus } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { emitToOrg } from '../../config/socket.js';
import { invalidateMinAppVersionCache } from '../../middlewares/min-app-version.middleware.js';
import { ConflictError, NotFoundError } from '../../shared/errors/custom.error.js';
import { resolveEffectiveLimits } from '../subscriptions/subscriptions.service.js';
import type {
  CreatePlanInput,
  OverrideOrgSubscriptionInput,
  UpdatePlanInput,
  UpdateSystemConfigInput,
} from './admin.schema.js';

export interface AdminActor {
  userId: string;
  ipAddress?: string;
  userAgent?: string;
}

export class AdminService {
  async listPlans() {
    const plans = await prisma.plan.findMany({
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      include: {
        _count: { select: { subscriptions: true } },
      },
    });

    return plans.map((plan) => ({
      ...plan,
      monthlyPrice: plan.monthlyPrice.toFixed(2),
    }));
  }

  async getPlanById(id: string) {
    const plan = await prisma.plan.findUnique({
      where: { id },
      include: { _count: { select: { subscriptions: true } } },
    });
    if (!plan) {
      throw new NotFoundError('Plan no encontrado.');
    }
    return {
      ...plan,
      monthlyPrice: plan.monthlyPrice.toFixed(2),
    };
  }

  async createPlan(input: CreatePlanInput, actor: AdminActor) {
    const existing = await prisma.plan.findUnique({ where: { code: input.code } });
    if (existing) {
      throw new ConflictError(`Ya existe un plan con el código ${input.code}.`);
    }

    const plan = await prisma.$transaction(async (tx) => {
      if (input.isDefault) {
        await tx.plan.updateMany({
          where: { isDefault: true },
          data: { isDefault: false },
        });
      }

      const created = await tx.plan.create({
        data: {
          code: input.code,
          name: input.name,
          description: input.description ?? null,
          monthlyPrice: new Prisma.Decimal(input.monthlyPrice),
          currency: input.currency,
          maxDevices: input.maxDevices,
          maxBancas: input.maxBancas,
          maxUsers: input.maxUsers,
          limits: input.limits as Prisma.InputJsonValue,
          revenueCatEntitlementId: input.revenueCatEntitlementId ?? null,
          isDefault: input.isDefault,
          isActive: input.isActive,
          sortOrder: input.sortOrder,
          trialDays: input.trialDays,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actor.userId,
          action: 'CREATE',
          entity: 'Plan',
          entityId: created.id,
          newValues: { code: created.code, name: created.name, maxDevices: created.maxDevices },
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });

      return created;
    });

    return {
      ...plan,
      monthlyPrice: plan.monthlyPrice.toFixed(2),
    };
  }

  async updatePlan(id: string, input: UpdatePlanInput, actor: AdminActor) {
    const existing = await prisma.plan.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundError('Plan no encontrado.');
    }

    if (input.code && input.code !== existing.code) {
      const codeCollision = await prisma.plan.findUnique({ where: { code: input.code } });
      if (codeCollision) {
        throw new ConflictError(`Ya existe un plan con el código ${input.code}.`);
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (input.isDefault === true) {
        await tx.plan.updateMany({
          where: { isDefault: true, id: { not: id } },
          data: { isDefault: false },
        });
      }

      const plan = await tx.plan.update({
        where: { id },
        data: {
          ...(input.code !== undefined ? { code: input.code } : {}),
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.monthlyPrice !== undefined
            ? { monthlyPrice: new Prisma.Decimal(input.monthlyPrice) }
            : {}),
          ...(input.currency !== undefined ? { currency: input.currency } : {}),
          ...(input.maxDevices !== undefined ? { maxDevices: input.maxDevices } : {}),
          ...(input.maxBancas !== undefined ? { maxBancas: input.maxBancas } : {}),
          ...(input.maxUsers !== undefined ? { maxUsers: input.maxUsers } : {}),
          ...(input.limits !== undefined ? { limits: input.limits as Prisma.InputJsonValue } : {}),
          ...(input.revenueCatEntitlementId !== undefined
            ? { revenueCatEntitlementId: input.revenueCatEntitlementId }
            : {}),
          ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
          ...(input.trialDays !== undefined ? { trialDays: input.trialDays } : {}),
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actor.userId,
          action: 'UPDATE',
          entity: 'Plan',
          entityId: plan.id,
          previousValues: {
            code: existing.code,
            maxDevices: existing.maxDevices,
            maxBancas: existing.maxBancas,
            maxUsers: existing.maxUsers,
            isActive: existing.isActive,
          },
          newValues: {
            code: plan.code,
            maxDevices: plan.maxDevices,
            maxBancas: plan.maxBancas,
            maxUsers: plan.maxUsers,
            isActive: plan.isActive,
          },
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });

      return plan;
    });

    return {
      ...updated,
      monthlyPrice: updated.monthlyPrice.toFixed(2),
    };
  }

  async deletePlan(id: string, actor: AdminActor) {
    const existing = await prisma.plan.findUnique({
      where: { id },
      include: { _count: { select: { subscriptions: true } } },
    });
    if (!existing) {
      throw new NotFoundError('Plan no encontrado.');
    }
    if (existing.isDefault) {
      throw new ConflictError('No se puede eliminar o desactivar el plan predeterminado.');
    }

    if (existing._count.subscriptions > 0) {
      const deactivated = await prisma.$transaction(async (tx) => {
        const plan = await tx.plan.update({
          where: { id },
          data: { isActive: false },
        });
        await tx.auditLog.create({
          data: {
            userId: actor.userId,
            action: 'DEACTIVATE',
            entity: 'Plan',
            entityId: id,
            metadata: { reason: 'PLAN_HAS_SUBSCRIPTIONS', count: existing._count.subscriptions },
            ipAddress: actor.ipAddress,
            userAgent: actor.userAgent,
          },
        });
        return plan;
      });
      return {
        deactivated: true,
        deleted: false,
        plan: { ...deactivated, monthlyPrice: deactivated.monthlyPrice.toFixed(2) },
      };
    }

    await prisma.$transaction(async (tx) => {
      await tx.plan.delete({ where: { id } });
      await tx.auditLog.create({
        data: {
          userId: actor.userId,
          action: 'DELETE',
          entity: 'Plan',
          entityId: id,
          previousValues: { code: existing.code, name: existing.name },
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });
    });

    return { deactivated: false, deleted: true, id };
  }

  async overrideOrganizationSubscription(
    orgId: string,
    input: OverrideOrgSubscriptionInput,
    actor: AdminActor,
  ) {
    const organization = await prisma.organization.findFirst({
      where: { id: orgId, deletedAt: null },
      include: { subscription: { include: { plan: true } } },
    });

    if (!organization) {
      throw new NotFoundError('Organización no encontrada.');
    }

    let targetPlanId = input.planId ?? organization.subscription?.planId;
    if (!targetPlanId) {
      const defaultPlan = await prisma.plan.findFirst({
        where: { isDefault: true, isActive: true },
        select: { id: true },
      });
      if (!defaultPlan) {
        throw new NotFoundError('No existe un plan predeterminado activo.');
      }
      targetPlanId = defaultPlan.id;
    } else if (input.planId) {
      const planExists = await prisma.plan.findUnique({
        where: { id: input.planId },
        select: { id: true },
      });
      if (!planExists) {
        throw new NotFoundError('El plan indicado no existe.');
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      const previous = organization.subscription;
      const customLimitsValue =
        input.customLimits === undefined
          ? undefined
          : input.customLimits === null
            ? Prisma.JsonNull
            : (input.customLimits as Prisma.InputJsonValue);

      const subscription = previous
        ? await tx.subscription.update({
            where: { id: previous.id },
            data: {
              planId: targetPlanId!,
              provider: input.provider ?? PaymentProvider.MANUAL,
              ...(input.status !== undefined ? { status: input.status } : {}),
              ...(input.trialEndsAt !== undefined ? { trialEndsAt: input.trialEndsAt } : {}),
              ...(input.currentPeriodStart !== undefined
                ? { currentPeriodStart: input.currentPeriodStart }
                : {}),
              ...(input.currentPeriodEnd !== undefined
                ? { currentPeriodEnd: input.currentPeriodEnd }
                : {}),
              ...(input.cancelledAt !== undefined ? { cancelledAt: input.cancelledAt } : {}),
              ...(input.lastPaymentAt !== undefined ? { lastPaymentAt: input.lastPaymentAt } : {}),
              ...(input.reminderDays !== undefined ? { reminderDays: input.reminderDays } : {}),
              ...(input.graceDaysBeforeSuspend !== undefined
                ? { graceDaysBeforeSuspend: input.graceDaysBeforeSuspend }
                : {}),
              ...(customLimitsValue !== undefined ? { customLimits: customLimitsValue } : {}),
            },
            include: { plan: true },
          })
        : await tx.subscription.create({
            data: {
              organizationId: orgId,
              planId: targetPlanId!,
              provider: input.provider ?? PaymentProvider.MANUAL,
              status: input.status ?? SubscriptionStatus.ACTIVE,
              trialEndsAt: input.trialEndsAt ?? null,
              currentPeriodStart: input.currentPeriodStart ?? new Date(),
              currentPeriodEnd: input.currentPeriodEnd ?? null,
              cancelledAt: input.cancelledAt ?? null,
              lastPaymentAt: input.lastPaymentAt ?? null,
              reminderDays: input.reminderDays ?? null,
              graceDaysBeforeSuspend: input.graceDaysBeforeSuspend ?? null,
              customLimits: customLimitsValue ?? Prisma.JsonNull,
            },
            include: { plan: true },
          });

      await tx.subscriptionEvent.create({
        data: {
          subscriptionId: subscription.id,
          provider: input.provider ?? PaymentProvider.MANUAL,
          externalEventId: `manual:${crypto.randomUUID()}`,
          eventType: 'ADMIN_MANUAL_OVERRIDE',
          payload: {
            actorUserId: actor.userId,
            reason: input.reason ?? null,
            changes: input,
          } as unknown as Prisma.InputJsonValue,
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: orgId,
          userId: actor.userId,
          action: 'SUBSCRIPTION_OVERRIDE',
          entity: 'Subscription',
          entityId: subscription.id,
          previousValues: previous
            ? {
                planId: previous.planId,
                provider: previous.provider,
                status: previous.status,
                currentPeriodEnd: previous.currentPeriodEnd,
                customLimits: previous.customLimits,
              }
            : Prisma.JsonNull,
          newValues: {
            planId: subscription.planId,
            provider: subscription.provider,
            status: subscription.status,
            currentPeriodEnd: subscription.currentPeriodEnd,
            customLimits: subscription.customLimits,
          },
          metadata: input.reason ? { reason: input.reason } : undefined,
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });

      return subscription;
    });

    const effectiveLimits = resolveEffectiveLimits(updated, updated.plan);
    emitToOrg(orgId, 'subscription:updated', {
      status: updated.status,
      planCode: updated.plan.code,
      maxDevices: effectiveLimits.maxDevices,
      currentPeriodEnd: updated.currentPeriodEnd,
    });

    return {
      ...updated,
      plan: {
        ...updated.plan,
        monthlyPrice: updated.plan.monthlyPrice.toFixed(2),
      },
      effectiveLimits,
    };
  }

  async getSystemConfig() {
    const config = await prisma.systemConfig.upsert({
      where: { id: 'default' },
      create: { id: 'default' },
      update: {},
    });
    return config;
  }

  async updateSystemConfig(input: UpdateSystemConfigInput, actor: AdminActor) {
    const previous = await prisma.systemConfig.upsert({
      where: { id: 'default' },
      create: { id: 'default' },
      update: {},
    });

    const updated = await prisma.$transaction(async (tx) => {
      const config = await tx.systemConfig.update({
        where: { id: 'default' },
        data: {
          ...(input.subscriptionsEnforcementEnabled !== undefined
            ? { subscriptionsEnforcementEnabled: input.subscriptionsEnforcementEnabled }
            : {}),
          ...(input.deviceBindingEnforcementEnabled !== undefined
            ? { deviceBindingEnforcementEnabled: input.deviceBindingEnforcementEnabled }
            : {}),
          ...(input.minAppVersion !== undefined ? { minAppVersion: input.minAppVersion } : {}),
          ...(input.subscriptionGraceDays !== undefined
            ? { subscriptionGraceDays: input.subscriptionGraceDays }
            : {}),
          ...(input.defaultTicketExpirationDays !== undefined
            ? { defaultTicketExpirationDays: input.defaultTicketExpirationDays }
            : {}),
          ...(input.requireConsensusForAutoSettle !== undefined
            ? { requireConsensusForAutoSettle: input.requireConsensusForAutoSettle }
            : {}),
          ...(input.supportPhone !== undefined ? { supportPhone: input.supportPhone } : {}),
          ...(input.supportEmail !== undefined ? { supportEmail: input.supportEmail } : {}),
          ...(input.upgradeUrl !== undefined ? { upgradeUrl: input.upgradeUrl } : {}),
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actor.userId,
          action: 'UPDATE',
          entity: 'SystemConfig',
          entityId: 'default',
          previousValues: previous as unknown as Prisma.InputJsonValue,
          newValues: config as unknown as Prisma.InputJsonValue,
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });

      return config;
    });

    if (input.minAppVersion !== undefined) {
      invalidateMinAppVersionCache();
    }

    return updated;
  }
}

export const adminService = new AdminService();
