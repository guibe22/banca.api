import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DevicePlatform, DeviceStatus, Prisma } from '@prisma/client';
import { AppError } from '../src/shared/errors/custom.error.js';

const { mockPrisma, mockEmitToDevice } = vi.hoisted(() => ({
  mockPrisma: {
    $transaction: vi.fn(),
  },
  mockEmitToDevice: vi.fn(),
}));

vi.mock('../src/config/database.js', () => ({
  prisma: mockPrisma,
}));

vi.mock('../src/config/socket.js', () => ({
  emitToDevice: mockEmitToDevice,
}));

import { DeviceBindingService } from '../src/modules/devices/device-binding.service.js';

interface DeviceTxScenario {
  maxDevices?: number;
  enforcementEnabled?: boolean;
  existingDevice?: Record<string, unknown> | null;
  activeCount?: number;
  activeDevices?: Array<Record<string, unknown>>;
  upgradePlans?: Array<Record<string, unknown>>;
  replaceTarget?: Record<string, unknown> | null;
}

function setupDeviceTx(scenario: DeviceTxScenario) {
  let activeCount = scenario.activeCount ?? 0;

  const tx = {
    $queryRaw: vi.fn(async () => [{ id: 'org-1' }]),
    systemConfig: {
      findUnique: vi.fn(async () => ({
        id: 'default',
        deviceBindingEnforcementEnabled: scenario.enforcementEnabled ?? true,
      })),
    },
    subscription: {
      findUnique: vi.fn(async () => ({
        id: 'sub-1',
        organizationId: 'org-1',
        customLimits: null,
        plan: {
          id: 'plan-basic',
          code: 'BASIC',
          name: 'Plan Básico',
          maxDevices: scenario.maxDevices ?? 1,
        },
      })),
    },
    userDevice: {
      findUnique: vi.fn(async () => scenario.existingDevice ?? null),
      findFirst: vi.fn(async () => scenario.replaceTarget ?? null),
      count: vi.fn(async () => activeCount),
      findMany: vi.fn(async () => scenario.activeDevices ?? []),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        if (data.status === DeviceStatus.REVOKED) {
          activeCount = Math.max(0, activeCount - 1);
        }
        return {
          id: where.id,
          deviceId: scenario.existingDevice?.deviceId ?? scenario.replaceTarget?.deviceId ?? 'dev-updated',
          ...data,
        };
      }),
      upsert: vi.fn(async ({ create }: { create: Record<string, unknown> }) => ({
        id: 'ud-new-1',
        ...create,
      })),
    },
    plan: {
      findMany: vi.fn(
        async () =>
          scenario.upgradePlans ?? [
            {
              id: 'plan-duo',
              code: 'DUO',
              name: 'Plan Dúo',
              monthlyPrice: new Prisma.Decimal('35.00'),
              currency: 'USD',
              maxDevices: 2,
            },
          ],
      ),
    },
    auditLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'al-1', ...data })),
    },
  };

  mockPrisma.$transaction.mockImplementation(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx));
  return tx;
}

describe('DeviceBindingService', () => {
  const service = new DeviceBindingService();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('auto-vincula un nuevo dispositivo cuando existe cupo disponible en el plan', async () => {
    const tx = setupDeviceTx({ maxDevices: 2, activeCount: 1, existingDevice: null });

    const bound = await service.bindDeviceOnLogin({
      organizationId: 'org-1',
      userId: 'user-1',
      roleCode: 'SELLER',
      permissions: ['tickets:create'],
      device: {
        deviceId: 'android-device-0001',
        deviceName: 'Samsung A54',
        platform: DevicePlatform.ANDROID,
        model: 'SM-A546E',
        osVersion: 'Android 14',
        appVersion: '1.0.0',
      },
      ipAddress: '127.0.0.1',
    });

    expect(bound.deviceId).toBe('android-device-0001');
    expect(bound.status).toBe(DeviceStatus.ACTIVE);
    expect(tx.userDevice.upsert).toHaveBeenCalledTimes(1);
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'DEVICE_BOUND' }),
      }),
    );
  });

  it('rechaza con HTTP 403 DEVICE_LIMIT_REACHED incluyendo activeDevices y upgradeOptions', async () => {
    setupDeviceTx({
      maxDevices: 1,
      activeCount: 1,
      existingDevice: null,
      activeDevices: [
        {
          id: 'ud-old-1',
          deviceId: 'android-old-device',
          deviceName: 'Redmi Note 12',
          platform: DevicePlatform.ANDROID,
          lastSeenAt: new Date(),
          boundAt: new Date(),
          user: { id: 'user-1', fullName: 'Juan Pérez', email: 'juan@banca.do' },
        },
      ],
    });

    try {
      await service.bindDeviceOnLogin({
        organizationId: 'org-1',
        userId: 'user-2',
        roleCode: 'SELLER',
        permissions: ['tickets:create'],
        device: {
          deviceId: 'android-new-device',
          platform: DevicePlatform.ANDROID,
        },
      });
      expect.unreachable('Debió lanzar DEVICE_LIMIT_REACHED');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      const appErr = err as AppError;
      expect(appErr.statusCode).toBe(403);
      expect(appErr.code).toBe('DEVICE_LIMIT_REACHED');
      expect(appErr.details?.maxDevices).toBe(1);
      expect(appErr.details?.canSelfRevoke).toBe(false);
      expect(Array.isArray(appErr.details?.activeDevices)).toBe(true);
      expect((appErr.details?.activeDevices as unknown[]).length).toBe(1);
      expect(Array.isArray(appErr.details?.upgradeOptions)).toBe(true);
      expect((appErr.details?.upgradeOptions as Array<{ code: string }>)[0].code).toBe('DUO');
    }
  });

  it('permite reemplazar un dispositivo activo con replaceDeviceId cuando canSelfRevoke=true y emite device:revoked', async () => {
    const tx = setupDeviceTx({
      maxDevices: 1,
      activeCount: 1,
      existingDevice: null,
      replaceTarget: {
        id: 'ud-old-1',
        organizationId: 'org-1',
        deviceId: 'android-old-device',
        status: DeviceStatus.ACTIVE,
      },
    });

    const bound = await service.bindDeviceOnLogin({
      organizationId: 'org-1',
      userId: 'owner-1',
      roleCode: 'OWNER',
      permissions: ['devices:manage'],
      replaceDeviceId: 'ud-old-1',
      device: {
        deviceId: 'android-replacement-01',
        platform: DevicePlatform.ANDROID,
      },
    });

    expect(bound.deviceId).toBe('android-replacement-01');
    expect(tx.userDevice.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ud-old-1' },
        data: expect.objectContaining({
          status: DeviceStatus.REVOKED,
          revokedReason: 'SELF_REPLACED_AT_LOGIN',
        }),
      }),
    );
    expect(mockEmitToDevice).toHaveBeenCalledWith(
      'android-old-device',
      'device:revoked',
      expect.objectContaining({
        deviceId: 'android-old-device',
        reason: 'SELF_REPLACED_AT_LOGIN',
      }),
    );
  });

  it('rechaza con HTTP 403 DEVICE_REVOKED si el dispositivo está BLOCKED', async () => {
    setupDeviceTx({
      maxDevices: 5,
      activeCount: 0,
      existingDevice: {
        id: 'ud-blocked-1',
        organizationId: 'org-1',
        deviceId: 'android-stolen-device',
        status: DeviceStatus.BLOCKED,
        revokedReason: 'Equipo extraviado',
      },
    });

    await expect(
      service.bindDeviceOnLogin({
        organizationId: 'org-1',
        userId: 'user-1',
        roleCode: 'OWNER',
        permissions: ['devices:manage'],
        device: {
          deviceId: 'android-stolen-device',
          platform: DevicePlatform.ANDROID,
        },
      }),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'DEVICE_REVOKED',
    });
  });
});
