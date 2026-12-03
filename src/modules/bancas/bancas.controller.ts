import type { NextFunction, Request, Response } from 'express';
import { sendSuccess } from '../../shared/responses/api.response.js';
import type {
  CreateBancaInput,
  CreateBetLimitInput,
  EffectivePayoutQuery,
  ExposureQuery,
  ListBancasQuery,
  ListBetLimitsQuery,
  UpdateBancaInput,
  UpdateBetLimitInput,
  UpsertPayoutConfigInput,
} from './bancas.schema.js';
import { bancasService } from './bancas.service.js';

function getActor(req: Request) {
  return {
    user: req.user!,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  };
}

export async function listBancasHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await bancasService.listBancas(
      req.user!,
      req.query as unknown as ListBancasQuery,
    );
    sendSuccess(res, 'Bancas obtenidas correctamente.', data);
  } catch (err) {
    next(err);
  }
}

export async function getBancaHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await bancasService.getBancaById(req.user!, req.params.id);
    sendSuccess(res, 'Banca obtenida correctamente.', data);
  } catch (err) {
    next(err);
  }
}

export async function createBancaHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await bancasService.createBanca(req.body as CreateBancaInput, getActor(req));
    sendSuccess(res, 'Banca creada correctamente.', data, undefined, 201);
  } catch (err) {
    next(err);
  }
}

export async function updateBancaHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await bancasService.updateBanca(
      req.params.id,
      req.body as UpdateBancaInput,
      getActor(req),
    );
    sendSuccess(res, 'Banca actualizada correctamente.', data);
  } catch (err) {
    next(err);
  }
}

export async function deleteBancaHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await bancasService.deleteBanca(req.params.id, getActor(req));
    sendSuccess(res, 'Banca eliminada correctamente.', data);
  } catch (err) {
    next(err);
  }
}

export async function listPayoutConfigsHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await bancasService.listPayoutConfigs(req.user!, req.params.bancaId);
    sendSuccess(res, 'Configuraciones de pago obtenidas correctamente.', data);
  } catch (err) {
    next(err);
  }
}

export async function upsertPayoutConfigHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await bancasService.upsertPayoutConfig(
      req.params.bancaId,
      req.body as UpsertPayoutConfigInput,
      getActor(req),
    );
    sendSuccess(res, 'Configuración de pago guardada correctamente.', data);
  } catch (err) {
    next(err);
  }
}

export async function getEffectivePayoutConfigHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await bancasService.getEffectivePayoutConfig(
      req.user!,
      req.params.bancaId,
      req.query as unknown as EffectivePayoutQuery,
    );
    sendSuccess(res, 'Tabla de pagos efectiva resuelta correctamente.', data);
  } catch (err) {
    next(err);
  }
}

export async function listBetLimitsHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await bancasService.listBetLimits(
      req.user!,
      req.params.bancaId,
      req.query as unknown as ListBetLimitsQuery,
    );
    sendSuccess(res, 'Topes de apuesta obtenidos correctamente.', data);
  } catch (err) {
    next(err);
  }
}

export async function createBetLimitHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await bancasService.createBetLimit(
      req.params.bancaId,
      req.body as CreateBetLimitInput,
      getActor(req),
    );
    sendSuccess(res, 'Tope de apuesta creado correctamente.', data, undefined, 201);
  } catch (err) {
    next(err);
  }
}

export async function updateBetLimitHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await bancasService.updateBetLimit(
      req.params.bancaId,
      req.params.limitId,
      req.body as UpdateBetLimitInput,
      getActor(req),
    );
    sendSuccess(res, 'Tope de apuesta actualizado correctamente.', data);
  } catch (err) {
    next(err);
  }
}

export async function deleteBetLimitHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await bancasService.deleteBetLimit(
      req.params.bancaId,
      req.params.limitId,
      getActor(req),
    );
    sendSuccess(res, 'Tope de apuesta eliminado correctamente.', data);
  } catch (err) {
    next(err);
  }
}

export async function getExposureHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await bancasService.getExposure(
      req.user!,
      req.params.bancaId,
      req.query as unknown as ExposureQuery,
    );
    sendSuccess(res, 'Exposición en vivo obtenida correctamente.', data);
  } catch (err) {
    next(err);
  }
}
