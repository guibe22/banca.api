export type ErrorCode =
  | 'INTERNAL_ERROR'
  | 'VALIDATION_ERROR'
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'UNPROCESSABLE_ENTITY'
  | 'RATE_LIMIT_EXCEEDED'
  | 'APP_UPDATE_REQUIRED'
  | 'DEVICE_HEADERS_REQUIRED'
  | 'DEVICE_LIMIT_REACHED'
  | 'DEVICE_REVOKED'
  | 'SUBSCRIPTION_EXPIRED'
  | 'DRAW_CLOSED'
  | 'BET_LIMIT_EXCEEDED'
  | 'INVALID_QR_SIGNATURE'
  | 'CREDIT_OFFSET_DECISION_REQUIRED'
  | 'TICKET_ALREADY_PAID'
  | 'TICKET_NOT_WINNER'
  | 'TICKET_CANCELLED'
  | 'TICKET_EXPIRED'
  | 'TICKET_HAS_PENDING_DRAWS'
  | 'TICKET_ZERO_PRIZE'
  | 'INSUFFICIENT_CAPITAL';

export interface FieldError {
  field: string;
  message: string;
}

export interface AppErrorOptions {
  code?: ErrorCode | string;
  details?: Record<string, unknown>;
  errors?: FieldError[];
}

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: ErrorCode | string;
  public readonly details?: Record<string, unknown>;
  public readonly errors?: FieldError[];

  constructor(
    message: string,
    statusCode = 500,
    options?: AppErrorOptions,
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = options?.code ?? 'INTERNAL_ERROR';
    this.details = options?.details;
    this.errors = options?.errors;
    Object.setPrototypeOf(this, new.target.prototype);
    Error.captureStackTrace(this, this.constructor);
  }
}

export class BadRequestError extends AppError {
  constructor(message = 'Solicitud incorrecta.', options?: AppErrorOptions) {
    super(message, 400, { code: 'BAD_REQUEST', ...options });
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'No autorizado.', options?: AppErrorOptions) {
    super(message, 401, { code: 'UNAUTHORIZED', ...options });
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Acceso prohibido.', options?: AppErrorOptions) {
    super(message, 403, { code: 'FORBIDDEN', ...options });
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Recurso no encontrado.', options?: AppErrorOptions) {
    super(message, 404, { code: 'NOT_FOUND', ...options });
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Conflicto con el estado actual del recurso.', options?: AppErrorOptions) {
    super(message, 409, { code: 'CONFLICT', ...options });
  }
}

export class UnprocessableEntityError extends AppError {
  constructor(message = 'Entidad no procesable.', options?: AppErrorOptions) {
    super(message, 422, { code: 'UNPROCESSABLE_ENTITY', ...options });
  }
}

export class UpgradeRequiredError extends AppError {
  constructor(message = 'Se requiere actualizar la aplicación.', options?: AppErrorOptions) {
    super(message, 426, { code: 'APP_UPDATE_REQUIRED', ...options });
  }
}
