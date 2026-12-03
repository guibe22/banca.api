import { DeviceStatus } from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../config/database.js';
import { logger } from '../config/logger.js';
import { extractDeviceHeaders } from '../modules/devices/device.schema.js';
import { ForbiddenError, UnauthorizedError } from '../shared/errors/custom.error.js';

const LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000; // Actualiza lastSeenAt máximo 1 vez cada 5 min por dispositivo
const lastTouchCache = new Map<string, number>();

export async function requireBoundDevice(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) throw new UnauthorizedError('Sesión no autenticada');
    // SUPER_ADMIN global (sin organizationId) opera desde panel admin sin cupo tenant.
    if (req.user.role === 'SUPER_ADMIN' && !req.user.organizationId) return next();

    const organizationId = req.user.organizationId;
    if (!organizationId) throw new UnauthorizedError('Contexto de organización inválido');

    const deviceHeaders = extractDeviceHeaders(req.headers);
    // Evita replay de un JWT emitido en el dispositivo A desde el dispositivo B.
    if (req.user.deviceId && req.user.deviceId !== deviceHeaders.deviceId) {
      throw new ForbiddenError('Token no corresponde a este dispositivo', {
        code: 'DEVICE_REVOKED',
        details: { deviceId: deviceHeaders.deviceId, reason: 'DEVICE_MISMATCH' },
      });
    }

    const bound = await prisma.userDevice.findUnique({
      where: { organizationId_deviceId: { organizationId, deviceId: deviceHeaders.deviceId } },
      select: {
        id: true,
        deviceId: true,
        status: true,
        lastSeenAt: true,
        revokedAt: true,
        revokedReason: true,
      },
    });

    if (!bound || bound.status !== DeviceStatus.ACTIVE) {
      throw new ForbiddenError('Este dispositivo fue revocado o no está autorizado', {
        code: 'DEVICE_REVOKED',
        details: {
          deviceId: deviceHeaders.deviceId,
          status: bound?.status ?? 'UNBOUND',
          revokedAt: bound?.revokedAt ?? null,
          revokedReason: bound?.revokedReason ?? null,
        },
      });
    }

    req.device = { id: bound.id, ...deviceHeaders };

    // Actualización throttled (no bloqueante) de lastSeenAt + metadatos de versión/IP.
    const nowMs = Date.now();
    const cacheKey = bound.id;
    const lastCached = lastTouchCache.get(cacheKey) ?? bound.lastSeenAt.getTime();
    if (nowMs - lastCached >= LAST_SEEN_THROTTLE_MS) {
      lastTouchCache.set(cacheKey, nowMs);
      if (lastTouchCache.size > 5_000) lastTouchCache.clear();
      const cutoff = new Date(nowMs - LAST_SEEN_THROTTLE_MS);
      void prisma.userDevice
        .updateMany({
          where: { id: bound.id, status: DeviceStatus.ACTIVE, lastSeenAt: { lt: cutoff } },
          data: {
            lastSeenAt: new Date(nowMs),
            appVersion: deviceHeaders.appVersion,
            osVersion: deviceHeaders.osVersion,
            lastIp: req.ip,
          },
        })
        .catch((err) => logger.warn({ err, deviceId: bound.deviceId }, 'Error actualizando lastSeenAt'));
    }

    return next();
  } catch (err) {
    return next(err);
  }
}
