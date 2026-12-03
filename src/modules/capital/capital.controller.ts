import type { NextFunction, Request, Response } from 'express';
import { sendSuccess } from '../../shared/responses/api.response.js';
import type {
  CashClosePreviewQuery,
  CreateCapitalMovementInput,
  CreateCashCloseInput,
  ListCapitalMovementsQuery,
  ReopenCashCloseInput,
} from './capital.schema.js';
import { capitalService } from './capital.service.js';

function getActor(req: Request) {
  return {
    user: req.user!,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  };
}

export async function listCapitalMovementsHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const result = await capitalService.listMovements(
      req.user!,
      req.params.bancaId,
      req.query as unknown as ListCapitalMovementsQuery,
    );
    sendSuccess(
      res,
      'Movimientos de capital obtenidos correctamente.',
      result.data,
      result.meta,
    );
  } catch (err) {
    next(err);
  }
}

export async function createCapitalMovementHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const result = await capitalService.createMovement(
      req.params.bancaId,
      req.body as CreateCapitalMovementInput,
      getActor(req),
    );
    sendSuccess(
      res,
      result.duplicate
        ? 'Movimiento ya registrado previamente (idempotente).'
        : 'Movimiento de capital registrado correctamente.',
      result,
      undefined,
      result.duplicate ? 200 : 201,
    );
  } catch (err) {
    next(err);
  }
}

export async function previewCashCloseHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await capitalService.previewCashClose(
      req.user!,
      req.params.bancaId,
      req.query as unknown as CashClosePreviewQuery,
    );
    sendSuccess(res, 'Vista previa de cierre diario calculada correctamente.', data);
  } catch (err) {
    next(err);
  }
}

export async function createCashCloseHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await capitalService.createCashClose(
      req.params.bancaId,
      req.body as CreateCashCloseInput,
      getActor(req),
    );
    sendSuccess(res, 'Cierre diario registrado correctamente.', data, undefined, 201);
  } catch (err) {
    next(err);
  }
}

export async function reopenCashCloseHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await capitalService.reopenCashClose(
      req.params.bancaId,
      req.params.id,
      req.body as ReopenCashCloseInput,
      getActor(req),
    );
    sendSuccess(res, 'Cierre diario reabierto correctamente.', data);
  } catch (err) {
    next(err);
  }
}
