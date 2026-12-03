import { DeviceStatus } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../config/database.js';
import { emitToDevice } from '../../config/socket.js';
import { NotFoundError, UnauthorizedError } from '../../shared/errors/custom.error.js';
import { resolveEffectiveLimits } from '../subscriptions/subscriptions.service.js';

export const listDevicesQuerySchema = z.object({
  status: z.nativeEnum(DeviceStatus).optional(),
  userId: z.string().uuid().optional(),
});

export const updatePushTokenSchema = z.object({
  pushToken: z.string().trim().min(1).max(255).nullable(),
});

export const deviceIdParamsSchema = z.object({
  id: z.string().uuid('ID de dispositivo inválido.'),
});

export const deviceActionBodySchema = z
  .object({
    reason: z.string().trim().max(250).optional(),
  })
  .default({});

export interface DeviceActor {
  userId: string;
  organizationId: string | null;
  ipAddress?: string;
  userAgent?: string;
}

export class DevicesService {
  async listDevices(
    organizationId: string | null,
    filters: z.infer<typeof listDevicesQuerySchema>,
  ) {
    if (!organizationId) {
      throw new UnauthorizedError('Contexto de organización requerido.');
    }

    const [devices, activeCount, subscription] = await Promise.all([
      prisma.userDevice.findMany({
        where: {
          organizationId,
          ...(filters.status ? { status: filters.status } : {}),
          ...(filters.userId ? { userId: filters.userId } : {}),
        },
        orderBy: [{ status: 'asc' }, { lastSeenAt: 'desc' }],
        select: {
          id: true,
          deviceId: true,
          deviceName: true,
          platform: true,
          model: true,
          osVersion: true,
          appVersion: true,
          status: true,
          lastIp: true,
          lastSeenAt: true,
          boundAt: true,
          revokedAt: true,
          revokedReason: true,
          pushTokenUpdatedAt: true,
          user: {
            select: {
              id: true,
              fullName: true,
              email: true,
              role: { select: { code: true } },
            },
          },
          revokedByUser: {
            select: {
              id: true,
              fullName: true,
              email: true,
            },
          },
        },
      }),
      prisma.userDevice.count({
        where: { organizationId, status: DeviceStatus.ACTIVE },
      }),
      prisma.subscription.findUnique({
        where: { organizationId },
        include: { plan: true },
      }),
    ]);

    const effectiveLimits = subscription
      ? resolveEffectiveLimits(subscription, subscription.plan)
      : null;
    const maxDevices = effectiveLimits?.maxDevices ?? 1;

    return {
      devices,
      quota: {
        activeCount,
        maxDevices,
        remaining: Math.max(0, maxDevices - activeCount),
        planCode: subscription?.plan.code ?? null,
        planName: subscription?.plan.name ?? null,
      },
    };
  }

  async updatePushToken(deviceRecordId: string | undefined, pushToken: string | null) {
    if (!deviceRecordId) {
      throw new UnauthorizedError('Dispositivo vinculado no encontrado en el contexto de la solicitud.');
    }

    const now = new Date();
    const updated = await prisma.userDevice.update({
      where: { id: deviceRecordId },
      data: {
        pushToken,
        pushTokenUpdatedAt: pushToken ? now : null,
      },
      select: {
        id: true,
        deviceId: true,
        pushToken: true,
        pushTokenUpdatedAt: true,
      },
    });

    return updated;
  }

  async revokeDevice(id: string, reason: string | undefined, actor: DeviceActor) {
    if (!actor.organizationId) {
      throw new UnauthorizedError('Contexto de organización requerido.');
    }

    const existing = await prisma.userDevice.findFirst({
      where: { id, organizationId: actor.organizationId },
    });

    if (!existing) {
      throw new NotFoundError('Dispositivo no encontrado en la organización.');
    }

    const now = new Date();
    const finalReason = reason?.trim() || 'REVOKED_BY_ADMIN';

    const updated = await prisma.$transaction(async (tx) => {
      const device = await tx.userDevice.update({
        where: { id: existing.id },
        data: {
          status: DeviceStatus.REVOKED,
          revokedAt: now,
          revokedByUserId: actor.userId,
          revokedReason: finalReason,
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: actor.organizationId,
          userId: actor.userId,
          deviceId: device.deviceId,
          action: 'DEVICE_REVOKED',
          entity: 'UserDevice',
          entityId: device.id,
          previousValues: { status: existing.status },
          newValues: { status: device.status, revokedReason: finalReason },
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });

      return device;
    });

    emitToDevice(updated.deviceId, 'device:revoked', {
      deviceId: updated.deviceId,
      reason: finalReason,
      revokedAt: now,
    });

    return updated;
  }

  async blockDevice(id: string, reason: string | undefined, actor: DeviceActor) {
    if (!actor.organizationId) {
      throw new UnauthorizedError('Contexto de organización requerido.');
    }

    const existing = await prisma.userDevice.findFirst({
      where: { id, organizationId: actor.organizationId },
    });

    if (!existing) {
      throw new NotFoundError('Dispositivo no encontrado en la organización.');
    }

    const now = new Date();
    const finalReason = reason?.trim() || 'BLOCKED_BY_ADMIN';

    const updated = await prisma.$transaction(async (tx) => {
      const device = await tx.userDevice.update({
        where: { id: existing.id },
        data: {
          status: DeviceStatus.BLOCKED,
          revokedAt: now,
          revokedByUserId: actor.userId,
          revokedReason: finalReason,
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: actor.organizationId,
          userId: actor.userId,
          deviceId: device.deviceId,
          action: 'DEVICE_BLOCKED',
          entity: 'UserDevice',
          entityId: device.id,
          previousValues: { status: existing.status },
          newValues: { status: device.status, revokedReason: finalReason },
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });

      return device;
    });

    emitToDevice(updated.deviceId, 'device:revoked', {
      deviceId: updated.deviceId,
      reason: finalReason,
      revokedAt: now,
      status: DeviceStatus.BLOCKED,
    });

    return updated;
  }
}

export const devicesService = new DevicesService();
