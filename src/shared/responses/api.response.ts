import type { Response } from 'express';
import type { ErrorCode, FieldError } from '../errors/custom.error.js';

export interface PaginationMeta {
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface ApiSuccessResponse<T = unknown> {
  success: true;
  message: string;
  data?: T;
  meta?: PaginationMeta | Record<string, unknown>;
}

export interface ApiErrorResponse {
  success: false;
  code: ErrorCode | string;
  message: string;
  details?: Record<string, unknown>;
  errors?: FieldError[];
}

export const sendSuccess = <T>(
  res: Response,
  message = 'Operación realizada correctamente.',
  data?: T,
  meta?: PaginationMeta | Record<string, unknown>,
  statusCode = 200,
): Response => {
  const body: ApiSuccessResponse<T> = {
    success: true,
    message,
    ...(data !== undefined ? { data } : {}),
    ...(meta !== undefined ? { meta } : {}),
  };
  return res.status(statusCode).json(body);
};

export const sendError = (
  res: Response,
  message: string,
  statusCode = 500,
  options?: {
    code?: ErrorCode | string;
    details?: Record<string, unknown>;
    errors?: FieldError[];
  },
): Response => {
  const body: ApiErrorResponse = {
    success: false,
    code: options?.code ?? 'INTERNAL_ERROR',
    message,
    ...(options?.details !== undefined ? { details: options.details } : {}),
    ...(options?.errors !== undefined && options.errors.length > 0 ? { errors: options.errors } : {}),
  };
  return res.status(statusCode).json(body);
};

export const buildPaginationMeta = (
  page: number,
  limit: number,
  totalItems: number,
): PaginationMeta => {
  const totalPages = Math.max(1, Math.ceil(totalItems / limit));
  return {
    page,
    limit,
    totalItems,
    totalPages,
    hasNextPage: page < totalPages,
    hasPreviousPage: page > 1,
  };
};
