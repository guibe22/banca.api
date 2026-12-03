import type { DevicePlatform } from '@prisma/client';

export interface AuthenticatedUser {
  id: string;
  email: string;
  fullName: string;
  organizationId: string | null;
  defaultBancaId: string | null;
  role: string;
  permissions: string[];
  tokenVersion: number;
  deviceId?: string;
}

export interface BoundDeviceContext {
  id: string;
  deviceId: string;
  deviceName?: string;
  platform?: DevicePlatform;
  model?: string;
  osVersion?: string;
  appVersion?: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      device?: BoundDeviceContext;
    }
  }
}

export {};
