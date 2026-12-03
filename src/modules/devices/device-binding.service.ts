import { DeviceStatus, Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../config/database.js';
import { emitToDevice } from '../../config/socket.js';
import { ForbiddenError } from '../../shared/errors/custom.error.js';
import type { DeviceContext } from './device.schema.js';

const customLimitsSchema = z
  .object({ maxDevices: z.number().int().positive().optional() })
  .passthrough();

export interface BindOnLoginInput {
  organizationId: string;
  userId: string;
  roleCode: string;
  permissions: string[];
  device: DeviceContext;
  ipAddress?: string;
  userAgent?: string;
  replaceDeviceId?: string;
}

export class DeviceBindingService {
  async bindDeviceOnLogin(input: BindOnLoginInput) {
    const {
      organizationId,
      userId,
      roleCode,
      permissions,
      device,
      ipAddress,
      userAgent,
      replaceDeviceId,
    } = input;
    const canSelfRevoke =
      roleCode === 'OWNER' || roleCode === 'ADMIN' || permissions.includes('devices:manage');

    const { boundDevice, revokedForRealtime } = await prisma.$transaction(
      async (tx) => {
        let revoked: { deviceId: string; revokedAt: Date; reason: string } | null = null;
        // 1. Lock pesimista por organización: serializa logins simultáneos y elimina race conditions de cupo.
        await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${organizationId} FOR UPDATE`;

        const [sysConfig, subscription] = await Promise.all([
          tx.systemConfig.findUnique({ where: { id: 'default' } }),
          tx.subscription.findUnique({ where: { organizationId }, include: { plan: true } }),
        ]);

        if (!subscription) {
          throw new ForbiddenError('La organización no tiene suscripción configurada', {
            code: 'SUBSCRIPTION_EXPIRED',
          });
        }

        const parsedCustom = customLimitsSchema.safeParse(subscription.customLimits ?? {});
        const maxDevices =
          parsedCustom.success && parsedCustom.data.maxDevices != null
            ? parsedCustom.data.maxDevices
            : subscription.plan.maxDevices;
        const enforcementEnabled = sysConfig?.deviceBindingEnforcementEnabled ?? true;
        const now = new Date();

        const existing = await tx.userDevice.findUnique({
          where: { organizationId_deviceId: { organizationId, deviceId: device.deviceId } },
        });

        if (existing?.status === DeviceStatus.BLOCKED) {
          throw new ForbiddenError('Este dispositivo fue bloqueado por un administrador', {
            code: 'DEVICE_REVOKED',
            details: {
              deviceId: existing.deviceId,
              status: existing.status,
              revokedReason: existing.revokedReason,
            },
          });
        }

        // 2. Si el dispositivo ya está ACTIVE, reutiliza el mismo cupo (soporta cambio de vendedor en el mismo móvil).
        if (existing?.status === DeviceStatus.ACTIVE) {
          const updated = await tx.userDevice.update({
            where: { id: existing.id },
            data: {
              userId,
              deviceName: device.deviceName ?? existing.deviceName,
              platform: device.platform!,
              model: device.model ?? existing.model,
              osVersion: device.osVersion ?? existing.osVersion,
              appVersion: device.appVersion ?? existing.appVersion,
              lastIp: ipAddress,
              lastSeenAt: now,
            },
          });
          return { boundDevice: updated, revokedForRealtime: revoked };
        }

        // 3. Opcional: auto-reemplazo atómico cuando un OWNER/ADMIN confirma reemplazar un dispositivo anterior.
        if (replaceDeviceId && canSelfRevoke) {
          const target = await tx.userDevice.findFirst({
            where: { id: replaceDeviceId, organizationId, status: DeviceStatus.ACTIVE },
          });
          if (target) {
            const reason = 'SELF_REPLACED_AT_LOGIN';
            await tx.userDevice.update({
              where: { id: target.id },
              data: {
                status: DeviceStatus.REVOKED,
                revokedAt: now,
                revokedByUserId: userId,
                revokedReason: reason,
              },
            });
            await tx.auditLog.create({
              data: {
                organizationId,
                userId,
                deviceId: target.deviceId,
                action: 'DEVICE_REVOKED',
                entity: 'UserDevice',
                entityId: target.id,
                metadata: { reason, replacedBy: device.deviceId },
                ipAddress,
                userAgent,
              },
            });
            revoked = { deviceId: target.deviceId, revokedAt: now, reason };
          }
        }

        // 4. Conteo exacto bajo lock transaccional vs límite efectivo del plan.
        const activeCount = await tx.userDevice.count({
          where: { organizationId, status: DeviceStatus.ACTIVE },
        });

        if (enforcementEnabled && activeCount >= maxDevices) {
          const [activeDevices, upgradePlans] = await Promise.all([
            tx.userDevice.findMany({
              where: { organizationId, status: DeviceStatus.ACTIVE },
              orderBy: { lastSeenAt: 'desc' },
              select: {
                id: true,
                deviceId: true,
                deviceName: true,
                platform: true,
                model: true,
                osVersion: true,
                appVersion: true,
                lastSeenAt: true,
                boundAt: true,
                user: { select: { id: true, fullName: true, email: true } },
              },
            }),
            tx.plan.findMany({
              where: { isActive: true, maxDevices: { gt: maxDevices } },
              orderBy: { sortOrder: 'asc' },
              select: {
                id: true,
                code: true,
                name: true,
                monthlyPrice: true,
                currency: true,
                maxDevices: true,
              },
            }),
          ]);

          throw new ForbiddenError('Has alcanzado el límite de dispositivos activos de tu plan', {
            code: 'DEVICE_LIMIT_REACHED',
            details: {
              code: 'DEVICE_LIMIT_REACHED',
              planName: subscription.plan.name,
              maxDevices,
              activeDevices,
              canSelfRevoke,
              upgradeOptions: upgradePlans.map((p) => ({
                ...p,
                monthlyPrice: p.monthlyPrice.toString(),
              })),
            },
          });
        }

        // 5. Auto-vinculación o reactivación limpia de dispositivo previamente REVOKED.
        const upserted = await tx.userDevice.upsert({
          where: { organizationId_deviceId: { organizationId, deviceId: device.deviceId } },
          create: {
            organizationId,
            userId,
            deviceId: device.deviceId,
            deviceName: device.deviceName,
            platform: device.platform!,
            model: device.model,
            osVersion: device.osVersion,
            appVersion: device.appVersion,
            status: DeviceStatus.ACTIVE,
            lastIp: ipAddress,
            lastSeenAt: now,
            boundAt: now,
          },
          update: {
            userId,
            deviceName: device.deviceName ?? existing?.deviceName,
            platform: device.platform!,
            model: device.model ?? existing?.model,
            osVersion: device.osVersion ?? existing?.osVersion,
            appVersion: device.appVersion ?? existing?.appVersion,
            status: DeviceStatus.ACTIVE,
            lastIp: ipAddress,
            lastSeenAt: now,
            boundAt: now,
            revokedAt: null,
            revokedByUserId: null,
            revokedReason: null,
          },
        });

        await tx.auditLog.create({
          data: {
            organizationId,
            userId,
            deviceId: upserted.deviceId,
            action: 'DEVICE_BOUND',
            entity: 'UserDevice',
            entityId: upserted.id,
            newValues: {
              platform: upserted.platform,
              model: upserted.model,
              osVersion: upserted.osVersion,
            },
            ipAddress,
            userAgent,
          },
        });
        return { boundDevice: upserted, revokedForRealtime: revoked };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 },
    );

    if (revokedForRealtime) {
      emitToDevice(revokedForRealtime.deviceId, 'device:revoked', revokedForRealtime);
    }
    return boundDevice;
  }
}

export const deviceBindingService = new DeviceBindingService();
