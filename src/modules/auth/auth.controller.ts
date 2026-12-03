import type { NextFunction, Request, Response } from 'express';
import { sendSuccess } from '../../shared/responses/api.response.js';
import type {
  AcceptInvitationInput,
  LoginInput,
  LogoutInput,
  RefreshTokenInput,
  RegisterInput,
} from './auth.schema.js';
import { authService } from './auth.service.js';

function getAuthMeta(req: Request) {
  return {
    headers: req.headers,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  };
}

export async function registerHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const result = await authService.register(req.body as RegisterInput, getAuthMeta(req));
    sendSuccess(res, 'Registro completado correctamente.', result, undefined, 201);
  } catch (err) {
    next(err);
  }
}

export async function loginHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const result = await authService.login(req.body as LoginInput, getAuthMeta(req));
    sendSuccess(res, 'Inicio de sesión exitoso.', result);
  } catch (err) {
    next(err);
  }
}

export async function refreshHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const result = await authService.refresh(req.body as RefreshTokenInput, getAuthMeta(req));
    sendSuccess(res, 'Sesión renovada correctamente.', result);
  } catch (err) {
    next(err);
  }
}

export async function logoutHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const result = await authService.logout(
      req.user!,
      req.device,
      req.body as LogoutInput,
      getAuthMeta(req),
    );
    sendSuccess(res, 'Sesión cerrada correctamente.', result);
  } catch (err) {
    next(err);
  }
}

export async function getMeHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await authService.getMe(req.user!, req.device);
    sendSuccess(res, 'Perfil de usuario obtenido correctamente.', data);
  } catch (err) {
    next(err);
  }
}

export async function acceptInvitationHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const result = await authService.acceptInvitation(
      req.body as AcceptInvitationInput,
      getAuthMeta(req),
    );
    sendSuccess(res, 'Invitación aceptada correctamente.', result);
  } catch (err) {
    next(err);
  }
}
