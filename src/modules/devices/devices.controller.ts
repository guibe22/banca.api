import type { NextFunction, Request, Response } from 'express';
import { sendSuccess } from '../../shared/responses/api.response.js';
import {
  devicesService,
  type listDevicesQuerySchema,
} from './devices.service.js';
import type { z } from 'zod';

function getDeviceActor(req: Request) {
  return {
    userId: req.user!.id,
    organizationId: req.user!.organizationId,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  };
}

export async function listDevicesHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await devicesService.listDevices(
      req.user!.organizationId,
      req.query as unknown as z.infer<typeof listDevicesQuerySchema>,
    );
    sendSuccess(res, 'Dispositivos obtenidos correctamente.', data);
  } catch (err) {
    next(err);
  }
}

export async function updatePushTokenHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const body = req.body as { pushToken: string | null };
    const updated = await devicesService.updatePushToken(req.device?.id, body.pushToken);
    sendSuccess(res, 'Token de notificaciones actualizado correctamente.', updated);
  } catch (err) {
    next(err);
  }
}

export async function revokeDeviceHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const body = (req.body ?? {}) as { reason?: string };
    const updated = await devicesService.revokeDevice(
      req.params.id,
      body.reason,
      getDeviceActor(req),
    );
    sendSuccess(res, 'Dispositivo revocado correctamente.', updated);
  } catch (err) {
    next(err);
  }
}

export async function blockDeviceHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const body = (req.body ?? {}) as { reason?: string };
    const updated = await devicesService.blockDevice(
      req.params.id,
      body.reason,
      getDeviceActor(req),
    );
    sendSuccess(res, 'Dispositivo bloqueado correctamente.', updated);
  } catch (err) {
    next(err);
  }
}
