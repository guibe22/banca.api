import { Prisma } from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { AppError } from '../shared/errors/custom.error.js';
import { sendError } from '../shared/responses/api.response.js';

export function errorMiddleware(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): Response {
  if (err instanceof AppError) {
    if (err.statusCode >= 500) {
      logger.error({ err, path: req.originalUrl, method: req.method }, err.message);
    } else {
      logger.warn(
        { code: err.code, statusCode: err.statusCode, path: req.originalUrl, method: req.method },
        err.message,
      );
    }

    return sendError(res, err.message, err.statusCode, {
      code: err.code,
      details: err.details,
      errors: err.errors,
    });
  }

  if (err instanceof ZodError) {
    const fieldErrors = err.issues.map((issue) => ({
      field: issue.path.join('.'),
      message: issue.message,
    }));
    return sendError(res, 'Error de validación en los datos enviados.', 400, {
      code: 'VALIDATION_ERROR',
      errors: fieldErrors,
    });
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      const target = Array.isArray(err.meta?.target) ? err.meta.target.join(', ') : undefined;
      return sendError(res, 'Ya existe un registro con los mismos datos únicos.', 409, {
        code: 'CONFLICT',
        details: target ? { fields: target } : undefined,
      });
    }
    if (err.code === 'P2025') {
      return sendError(res, 'Recurso no encontrado.', 404, {
        code: 'NOT_FOUND',
      });
    }
  }

  logger.error({ err, path: req.originalUrl, method: req.method }, 'Error interno no controlado');

  const message =
    env.NODE_ENV === 'production'
      ? 'Ha ocurrido un error interno en el servidor.'
      : err instanceof Error
        ? err.message
        : 'Error interno desconocido.';

  return sendError(res, message, 500, { code: 'INTERNAL_ERROR' });
}
