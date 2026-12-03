import type { Server as HttpServer } from 'node:http';
import { DeviceStatus } from '@prisma/client';
import jwt from 'jsonwebtoken';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import { prisma } from './database.js';
import { env } from './env.js';
import { logger } from './logger.js';
import { FULL_ACCESS_ROLES } from '../shared/constants/permissions.constants.js';

export interface SocketJwtPayload {
  sub?: string;
  userId?: string;
  organizationId?: string | null;
  role?: string;
  tv?: number;
  deviceId?: string;
}

export interface SocketAuthData {
  userId: string;
  organizationId: string | null;
  role: string;
  deviceId?: string;
  bancaIds: string[];
}

let ioInstance: SocketIOServer | null = null;

function extractHandshakeToken(socket: Socket): string | null {
  const authToken = socket.handshake.auth?.token;
  if (typeof authToken === 'string' && authToken.trim().length > 0) {
    return authToken.replace(/^Bearer\s+/i, '').trim();
  }
  const authHeader = socket.handshake.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  return null;
}

function extractHandshakeDeviceId(socket: Socket): string | null {
  const authDeviceId = socket.handshake.auth?.deviceId;
  if (typeof authDeviceId === 'string' && authDeviceId.trim().length > 0) {
    return authDeviceId.trim();
  }
  const headerVal = socket.handshake.headers['x-device-id'];
  const raw = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return raw.trim();
  }
  return null;
}

async function resolveAuthorizedBancaIds(
  userId: string,
  organizationId: string,
  roleCode: string,
  defaultBancaId: string | null,
): Promise<string[]> {
  if (FULL_ACCESS_ROLES.has(roleCode)) {
    const bancas = await prisma.banca.findMany({
      where: { organizationId, isActive: true, deletedAt: null },
      select: { id: true },
    });
    return bancas.map((b) => b.id);
  }

  const assignments = await prisma.userBanca.findMany({
    where: { userId, deletedAt: null, banca: { organizationId, isActive: true, deletedAt: null } },
    select: { bancaId: true },
  });

  const ids = new Set<string>(assignments.map((a) => a.bancaId));
  if (defaultBancaId) {
    ids.add(defaultBancaId);
  }
  return Array.from(ids);
}

export function initSocketServer(httpServer: HttpServer): SocketIOServer {
  const allowedOrigins = env.CORS_ORIGINS
    ? env.CORS_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
    : true;

  const io = new SocketIOServer(httpServer, {
    path: '/ws',
    cors: {
      origin: allowedOrigins,
      credentials: true,
    },
    transports: ['websocket', 'polling'],
  });

  io.use(async (socket, next) => {
    try {
      const token = extractHandshakeToken(socket);
      if (!token) {
        return next(new Error('UNAUTHORIZED: Token ausente en handshake'));
      }

      let decoded: SocketJwtPayload;
      try {
        decoded = jwt.verify(token, env.JWT_SECRET) as SocketJwtPayload;
      } catch {
        return next(new Error('UNAUTHORIZED: Token inválido o expirado'));
      }

      const userId = decoded.userId ?? decoded.sub;
      if (!userId) {
        return next(new Error('UNAUTHORIZED: Payload JWT inválido'));
      }

      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          organizationId: true,
          defaultBancaId: true,
          tokenVersion: true,
          isActive: true,
          deletedAt: true,
          role: { select: { code: true } },
        },
      });

      if (!user || !user.isActive || user.deletedAt) {
        return next(new Error('UNAUTHORIZED: Usuario inactivo o no encontrado'));
      }

      if ((decoded.tv ?? 0) !== user.tokenVersion) {
        return next(new Error('UNAUTHORIZED: Sesión revocada'));
      }

      const roleCode = user.role.code;
      const isGlobalSuperAdmin = roleCode === 'SUPER_ADMIN' && !user.organizationId;
      let deviceId: string | undefined;

      if (!isGlobalSuperAdmin) {
        if (!user.organizationId) {
          return next(new Error('UNAUTHORIZED: Contexto de organización inválido'));
        }
        const handshakeDeviceId = extractHandshakeDeviceId(socket) ?? decoded.deviceId ?? null;
        if (!handshakeDeviceId || handshakeDeviceId.length < 8) {
          return next(new Error('DEVICE_HEADERS_REQUIRED: X-Device-Id requerido'));
        }
        if (decoded.deviceId && decoded.deviceId !== handshakeDeviceId) {
          return next(new Error('DEVICE_REVOKED: Dispositivo no coincide con el token'));
        }

        const boundDevice = await prisma.userDevice.findUnique({
          where: {
            organizationId_deviceId: {
              organizationId: user.organizationId,
              deviceId: handshakeDeviceId,
            },
          },
          select: { id: true, status: true },
        });

        if (!boundDevice || boundDevice.status !== DeviceStatus.ACTIVE) {
          return next(new Error('DEVICE_REVOKED: Dispositivo revocado o no vinculado'));
        }
        deviceId = handshakeDeviceId;
      }

      const bancaIds = user.organizationId
        ? await resolveAuthorizedBancaIds(user.id, user.organizationId, roleCode, user.defaultBancaId)
        : [];

      const authData: SocketAuthData = {
        userId: user.id,
        organizationId: user.organizationId,
        role: roleCode,
        deviceId,
        bancaIds,
      };
      socket.data.auth = authData;
      return next();
    } catch (err) {
      logger.error({ err }, 'Error en handshake de Socket.IO');
      return next(new Error('INTERNAL_ERROR'));
    }
  });

  io.on('connection', (socket) => {
    const auth = socket.data.auth as SocketAuthData | undefined;
    if (!auth) {
      socket.disconnect(true);
      return;
    }

    void socket.join('lotteries:feed');
    void socket.join(`user:${auth.userId}`);

    if (auth.organizationId) {
      void socket.join(`org:${auth.organizationId}`);
    }
    if (auth.deviceId) {
      void socket.join(`device:${auth.deviceId}`);
    }
    for (const bancaId of auth.bancaIds) {
      void socket.join(`banca:${bancaId}`);
    }

    logger.debug(
      { userId: auth.userId, orgId: auth.organizationId, deviceId: auth.deviceId, bancas: auth.bancaIds.length },
      'Cliente Socket.IO conectado',
    );

    socket.on('banca:subscribe', async (payload: { bancaId?: string }, ack?: (res: { ok: boolean; error?: string }) => void) => {
      try {
        const bancaId = payload?.bancaId;
        if (!bancaId || !auth.organizationId) {
          ack?.({ ok: false, error: 'bancaId inválido' });
          return;
        }

        const allowed = await resolveAuthorizedBancaIds(auth.userId, auth.organizationId, auth.role, null);
        if (!allowed.includes(bancaId)) {
          ack?.({ ok: false, error: 'Sin acceso a la banca solicitada' });
          return;
        }

        await socket.join(`banca:${bancaId}`);
        ack?.({ ok: true });
      } catch (err) {
        logger.warn({ err, userId: auth.userId }, 'Error en banca:subscribe');
        ack?.({ ok: false, error: 'Error al suscribirse a la banca' });
      }
    });

    socket.on('ping:device', (_payload?: unknown, ack?: (res: { ok: true; serverNowUtc: string }) => void) => {
      ack?.({ ok: true, serverNowUtc: new Date().toISOString() });
    });
  });

  ioInstance = io;
  return io;
}

export function getIO(): SocketIOServer | null {
  return ioInstance;
}

export function emitToOrg(organizationId: string, event: string, payload: unknown): void {
  ioInstance?.to(`org:${organizationId}`).emit(event, payload);
}

export function emitToBanca(bancaId: string, event: string, payload: unknown): void {
  ioInstance?.to(`banca:${bancaId}`).emit(event, payload);
}

export function emitToDevice(deviceId: string, event: string, payload: unknown): void {
  ioInstance?.to(`device:${deviceId}`).emit(event, payload);
}

export function emitToUser(userId: string, event: string, payload: unknown): void {
  ioInstance?.to(`user:${userId}`).emit(event, payload);
}

export function emitToLotteriesFeed(event: string, payload: unknown): void {
  ioInstance?.to('lotteries:feed').emit(event, payload);
}
