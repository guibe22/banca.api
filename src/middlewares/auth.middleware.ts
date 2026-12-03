import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { prisma } from '../config/database.js';
import { env } from '../config/env.js';
import { resolveEffectivePermissions } from '../shared/constants/permissions.constants.js';
import { UnauthorizedError } from '../shared/errors/custom.error.js';

export interface AccessTokenPayload {
  sub?: string;
  userId?: string;
  email?: string;
  organizationId?: string | null;
  role?: string;
  tv?: number;
  deviceId?: string;
}

export async function authenticate(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.toLowerCase().startsWith('bearer ')) {
      throw new UnauthorizedError('Token de autenticación requerido.');
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      throw new UnauthorizedError('Token de autenticación vacío.');
    }

    let decoded: AccessTokenPayload;
    try {
      decoded = jwt.verify(token, env.JWT_SECRET) as AccessTokenPayload;
    } catch {
      throw new UnauthorizedError('Token de autenticación inválido o expirado.');
    }

    const userId = decoded.userId ?? decoded.sub;
    if (!userId) {
      throw new UnauthorizedError('Payload de token inválido.');
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        fullName: true,
        organizationId: true,
        defaultBancaId: true,
        permissions: true,
        tokenVersion: true,
        isActive: true,
        deletedAt: true,
        role: {
          select: {
            code: true,
            defaultPermissions: true,
          },
        },
      },
    });

    if (!user || !user.isActive || user.deletedAt) {
      throw new UnauthorizedError('Cuenta inactiva o no encontrada.');
    }

    if ((decoded.tv ?? 0) !== user.tokenVersion) {
      throw new UnauthorizedError('La sesión fue revocada. Inicia sesión nuevamente.');
    }

    req.user = {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      organizationId: user.organizationId,
      defaultBancaId: user.defaultBancaId,
      role: user.role.code,
      permissions: resolveEffectivePermissions(
        user.role.code,
        user.permissions,
        user.role.defaultPermissions,
      ),
      tokenVersion: user.tokenVersion,
      deviceId: decoded.deviceId,
    };

    return next();
  } catch (err) {
    return next(err);
  }
}
