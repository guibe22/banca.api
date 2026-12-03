import type { NextFunction, Request, Response } from 'express';
import { sendSuccess } from '../../shared/responses/api.response.js';
import type {
  CreatePlanInput,
  OverrideOrgSubscriptionInput,
  UpdatePlanInput,
  UpdateSystemConfigInput,
} from './admin.schema.js';
import { adminService } from './admin.service.js';

function getActor(req: Request) {
  return {
    userId: req.user!.id,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  };
}

export async function listAdminPlansHandler(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const plans = await adminService.listPlans();
    sendSuccess(res, 'Planes obtenidos correctamente.', plans);
  } catch (err) {
    next(err);
  }
}

export async function getAdminPlanHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const plan = await adminService.getPlanById(req.params.id);
    sendSuccess(res, 'Plan obtenido correctamente.', plan);
  } catch (err) {
    next(err);
  }
}

export async function createAdminPlanHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const plan = await adminService.createPlan(req.body as CreatePlanInput, getActor(req));
    sendSuccess(res, 'Plan creado correctamente.', plan, undefined, 201);
  } catch (err) {
    next(err);
  }
}

export async function updateAdminPlanHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const plan = await adminService.updatePlan(
      req.params.id,
      req.body as UpdatePlanInput,
      getActor(req),
    );
    sendSuccess(res, 'Plan actualizado correctamente.', plan);
  } catch (err) {
    next(err);
  }
}

export async function deleteAdminPlanHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const result = await adminService.deletePlan(req.params.id, getActor(req));
    sendSuccess(
      res,
      result.deleted ? 'Plan eliminado correctamente.' : 'Plan desactivado correctamente.',
      result,
    );
  } catch (err) {
    next(err);
  }
}

export async function overrideOrgSubscriptionHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const subscription = await adminService.overrideOrganizationSubscription(
      req.params.orgId,
      req.body as OverrideOrgSubscriptionInput,
      getActor(req),
    );
    sendSuccess(res, 'Suscripción de la organización actualizada correctamente.', subscription);
  } catch (err) {
    next(err);
  }
}

export async function getSystemConfigHandler(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const config = await adminService.getSystemConfig();
    sendSuccess(res, 'Configuración del sistema obtenida correctamente.', config);
  } catch (err) {
    next(err);
  }
}

export async function updateSystemConfigHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const config = await adminService.updateSystemConfig(
      req.body as UpdateSystemConfigInput,
      getActor(req),
    );
    sendSuccess(res, 'Configuración del sistema actualizada correctamente.', config);
  } catch (err) {
    next(err);
  }
}
