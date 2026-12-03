import type { NextFunction, Request, Response } from 'express';
import { FULL_ACCESS_ROLES, type Permission, type RoleCode } from '../shared/constants/permissions.constants.js';
import { ForbiddenError, UnauthorizedError } from '../shared/errors/custom.error.js';

export function requireRole(...allowedRoles: Array<RoleCode | string>) {
  const allowedSet = new Set<string>(allowedRoles);
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new UnauthorizedError('Sesión no autenticada.'));
    }
    if (!allowedSet.has(req.user.role)) {
      return next(
        new ForbiddenError('No tienes el rol requerido para realizar esta acción.', {
          details: { requiredRoles: allowedRoles, currentRole: req.user.role },
        }),
      );
    }
    return next();
  };
}

export function requirePermission(permission: Permission | string) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new UnauthorizedError('Sesión no autenticada.'));
    }
    if (FULL_ACCESS_ROLES.has(req.user.role) || req.user.permissions.includes(permission)) {
      return next();
    }
    return next(
      new ForbiddenError('No tienes permiso para realizar esta acción.', {
        details: { requiredPermission: permission },
      }),
    );
  };
}

export function requireAnyPermission(...permissions: Array<Permission | string>) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new UnauthorizedError('Sesión no autenticada.'));
    }
    if (
      FULL_ACCESS_ROLES.has(req.user.role) ||
      permissions.some((p) => req.user!.permissions.includes(p))
    ) {
      return next();
    }
    return next(
      new ForbiddenError('No tienes permisos suficientes para realizar esta acción.', {
        details: { requiredAnyPermission: permissions },
      }),
    );
  };
}
