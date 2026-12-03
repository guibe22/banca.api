import {
  CapitalMovementType,
  CapitalReferenceType,
  DeviceStatus,
  MovementDirection,
  PaleRepeatedRule,
  PaymentProvider,
  Prisma,
  SubscriptionStatus,
} from '@prisma/client';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma } from '../../config/database.js';
import { env } from '../../config/env.js';
import { emitToDevice } from '../../config/socket.js';
import { ZONA_HORARIA_NEGOCIO } from '../../config/zona-horaria.js';
import {
  FULL_ACCESS_ROLES,
  ROLE_CODES,
  resolveEffectivePermissions,
} from '../../shared/constants/permissions.constants.js';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from '../../shared/errors/custom.error.js';
import type { AuthenticatedUser, BoundDeviceContext } from '../../shared/types/express.js';
import { deviceBindingService } from '../devices/device-binding.service.js';
import { extractDeviceHeaders, type DeviceContext } from '../devices/device.schema.js';
import { resolveEffectiveLimits } from '../subscriptions/subscriptions.service.js';
import type {
  AcceptInvitationInput,
  LoginInput,
  LogoutInput,
  RefreshTokenInput,
  RegisterInput,
} from './auth.schema.js';

const BCRYPT_ROUNDS = 10;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const DEFAULT_RD_PAYOUT_CONFIG = {
  scopeKey: 'DEFAULT',
  quinielaFirstMultiplier: new Prisma.Decimal('60.00'),
  quinielaSecondMultiplier: new Prisma.Decimal('8.00'),
  quinielaThirdMultiplier: new Prisma.Decimal('4.00'),
  paleFirstSecondMultiplier: new Prisma.Decimal('1000.00'),
  paleFirstThirdMultiplier: new Prisma.Decimal('1000.00'),
  paleSecondThirdMultiplier: new Prisma.Decimal('100.00'),
  tripletaThreeOfThreeMultiplier: new Prisma.Decimal('20000.00'),
  tripletaTwoOfThreeMultiplier: new Prisma.Decimal('100.00'),
  superPaleMultiplier: new Prisma.Decimal('1500.00'),
  quinielaStackRepeatedPositions: true,
  paleRepeatedResultRule: PaleRepeatedRule.BEST_TIER,
} as const;

interface AuthRequestMeta {
  headers: Record<string, string | string[] | undefined>;
  ipAddress?: string;
  userAgent?: string;
}

interface RefreshJwtPayload {
  sub?: string;
  userId?: string;
  orgId?: string | null;
  organizationId?: string | null;
  tv?: number;
  deviceId?: string;
  type?: string;
}

function getTodayBusinessDateRD(): Date {
  const dateStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONA_HORARIA_NEGOCIO,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  return new Date(`${dateStr}T00:00:00.000Z`);
}

function issueTokenPair(params: {
  userId: string;
  email: string;
  organizationId: string | null;
  role: string;
  tokenVersion: number;
  deviceId?: string;
}) {
  const accessPayload = {
    sub: params.userId,
    userId: params.userId,
    email: params.email,
    orgId: params.organizationId,
    organizationId: params.organizationId,
    role: params.role,
    tv: params.tokenVersion,
    ...(params.deviceId ? { deviceId: params.deviceId } : {}),
  };

  const refreshPayload = {
    sub: params.userId,
    userId: params.userId,
    orgId: params.organizationId,
    organizationId: params.organizationId,
    tv: params.tokenVersion,
    ...(params.deviceId ? { deviceId: params.deviceId } : {}),
    type: 'refresh',
  };

  const accessToken = jwt.sign(accessPayload, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'],
  });

  const refreshToken = jwt.sign(refreshPayload, env.JWT_REFRESH_SECRET, {
    expiresIn: env.JWT_REFRESH_EXPIRES_IN as jwt.SignOptions['expiresIn'],
  });

  return {
    accessToken,
    refreshToken,
    expiresIn: env.JWT_EXPIRES_IN,
  };
}

export class AuthService {
  async register(input: RegisterInput, meta: AuthRequestMeta) {
    // Validar headers de dispositivo antes de crear registros en BD
    const deviceHeaders: DeviceContext = extractDeviceHeaders(meta.headers);

    const existingEmail = await prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true },
    });
    if (existingEmail) {
      throw new ConflictError('Ya existe una cuenta registrada con ese correo electrónico.');
    }

    const [ownerRole, defaultPlan] = await Promise.all([
      prisma.role.findUnique({ where: { code: ROLE_CODES.OWNER } }),
      prisma.plan.findFirst({ where: { isDefault: true, isActive: true } }),
    ]);

    if (!ownerRole) {
      throw new NotFoundError('Rol OWNER no encontrado. Ejecute el seed inicial de la base de datos.');
    }
    if (!defaultPlan) {
      throw new NotFoundError(
        'No existe un plan predeterminado activo. Ejecute el seed inicial de la base de datos.',
      );
    }

    const [passwordHash, pinHash] = await Promise.all([
      bcrypt.hash(input.password, BCRYPT_ROUNDS),
      input.pin ? bcrypt.hash(input.pin, BCRYPT_ROUNDS) : Promise.resolve(null),
    ]);

    const now = new Date();
    const trialDays = Math.max(0, defaultPlan.trialDays);
    const trialEndsAt = new Date(now.getTime() + trialDays * MS_PER_DAY);
    const initialCapitalDec = new Prisma.Decimal(input.initialCapital);
    const businessDate = getTodayBusinessDateRD();

    const created = await prisma.$transaction(async (tx) => {
      const account = await tx.account.create({
        data: {
          name: input.accountName ?? input.organizationName,
          type: input.accountType,
        },
      });

      const organization = await tx.organization.create({
        data: {
          accountId: account.id,
          name: input.organizationName,
          taxId: input.taxId ?? null,
          address: input.address ?? null,
          phone: input.phone ?? null,
        },
      });

      const banca = await tx.banca.create({
        data: {
          organizationId: organization.id,
          code: input.bancaCode,
          name: input.bancaName,
          address: input.address ?? null,
          phone: input.phone ?? null,
          initialCapital: initialCapitalDec,
          currentCapital: initialCapitalDec,
          payoutConfigs: {
            create: {
              ...DEFAULT_RD_PAYOUT_CONFIG,
            },
          },
        },
        include: {
          payoutConfigs: true,
        },
      });

      const user = await tx.user.create({
        data: {
          organizationId: organization.id,
          defaultBancaId: banca.id,
          roleId: ownerRole.id,
          fullName: input.fullName,
          email: input.email,
          phone: input.phone ?? null,
          passwordHash,
          pinHash,
          permissions: [],
          isActive: true,
          lastLoginAt: now,
        },
        include: {
          role: true,
        },
      });

      await tx.userBanca.create({
        data: {
          userId: user.id,
          bancaId: banca.id,
        },
      });

      if (initialCapitalDec.gt(0)) {
        await tx.capitalMovement.create({
          data: {
            organizationId: organization.id,
            bancaId: banca.id,
            type: CapitalMovementType.INITIAL_CAPITAL,
            direction: MovementDirection.CREDIT,
            amount: initialCapitalDec,
            signedDelta: initialCapitalDec,
            balanceBefore: new Prisma.Decimal(0),
            balanceAfter: initialCapitalDec,
            referenceType: CapitalReferenceType.MANUAL,
            businessDate,
            description: 'Capital inicial al registrar organización y banca.',
            createdByUserId: user.id,
          },
        });
      }

      const subscription = await tx.subscription.create({
        data: {
          organizationId: organization.id,
          planId: defaultPlan.id,
          provider: PaymentProvider.MANUAL,
          status: SubscriptionStatus.TRIAL,
          trialEndsAt,
          currentPeriodStart: now,
          currentPeriodEnd: trialEndsAt,
        },
        include: {
          plan: true,
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: organization.id,
          userId: user.id,
          deviceId: deviceHeaders.deviceId,
          action: 'REGISTER',
          entity: 'Organization',
          entityId: organization.id,
          newValues: {
            organizationName: organization.name,
            bancaCode: banca.code,
            planCode: defaultPlan.code,
          },
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
      });

      return { account, organization, banca, user, subscription };
    });

    const effectivePermissions = resolveEffectivePermissions(
      created.user.role.code,
      created.user.permissions,
      created.user.role.defaultPermissions,
    );

    const boundDevice = await deviceBindingService.bindDeviceOnLogin({
      organizationId: created.organization.id,
      userId: created.user.id,
      roleCode: created.user.role.code,
      permissions: effectivePermissions,
      device: deviceHeaders,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    const tokens = issueTokenPair({
      userId: created.user.id,
      email: created.user.email,
      organizationId: created.organization.id,
      role: created.user.role.code,
      tokenVersion: created.user.tokenVersion,
      deviceId: boundDevice.deviceId,
    });

    return {
      user: {
        id: created.user.id,
        fullName: created.user.fullName,
        email: created.user.email,
        phone: created.user.phone,
        organizationId: created.organization.id,
        defaultBancaId: created.banca.id,
        role: created.user.role.code,
        permissions: effectivePermissions,
      },
      organization: {
        id: created.organization.id,
        name: created.organization.name,
        taxId: created.organization.taxId,
      },
      banca: {
        id: created.banca.id,
        code: created.banca.code,
        name: created.banca.name,
        currentCapital: created.banca.currentCapital.toFixed(2),
      },
      subscription: {
        id: created.subscription.id,
        status: created.subscription.status,
        trialEndsAt: created.subscription.trialEndsAt,
        planCode: created.subscription.plan.code,
        planName: created.subscription.plan.name,
        effectiveLimits: resolveEffectiveLimits(created.subscription, created.subscription.plan),
      },
      device: {
        id: boundDevice.id,
        deviceId: boundDevice.deviceId,
        platform: boundDevice.platform,
        status: boundDevice.status,
      },
      tokens,
    };
  }

  async login(input: LoginInput, meta: AuthRequestMeta) {
    const user = await prisma.user.findUnique({
      where: { email: input.email },
      include: {
        role: true,
        organization: {
          include: {
            subscription: {
              include: { plan: true },
            },
          },
        },
      },
    });

    if (!user || !user.isActive || user.deletedAt || !user.passwordHash) {
      throw new UnauthorizedError('Credenciales inválidas.');
    }

    const passwordValid = await bcrypt.compare(input.password, user.passwordHash);
    if (!passwordValid) {
      throw new UnauthorizedError('Credenciales inválidas.');
    }

    if (user.organization && user.organization.deletedAt) {
      throw new ForbiddenError('La organización se encuentra desactivada.');
    }

    const effectivePermissions = resolveEffectivePermissions(
      user.role.code,
      user.permissions,
      user.role.defaultPermissions,
    );

    const isGlobalSuperAdmin = user.role.code === ROLE_CODES.SUPER_ADMIN && !user.organizationId;

    let boundDevice: {
      id: string;
      deviceId: string;
      deviceName: string | null;
      platform: string;
      status: DeviceStatus;
    } | null = null;

    if (!isGlobalSuperAdmin) {
      if (!user.organizationId) {
        throw new UnauthorizedError('Usuario sin organización asignada.');
      }
      const deviceHeaders = extractDeviceHeaders(meta.headers);
      boundDevice = await deviceBindingService.bindDeviceOnLogin({
        organizationId: user.organizationId,
        userId: user.id,
        roleCode: user.role.code,
        permissions: effectivePermissions,
        device: deviceHeaders,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        replaceDeviceId: input.replaceDeviceId,
      });
    }

    const now = new Date();
    await prisma.$transaction([
      prisma.user.update({
        where: { id: user.id },
        data: { lastLoginAt: now },
      }),
      prisma.auditLog.create({
        data: {
          organizationId: user.organizationId,
          userId: user.id,
          deviceId: boundDevice?.deviceId ?? null,
          action: 'LOGIN',
          entity: 'User',
          entityId: user.id,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
      }),
    ]);

    const tokens = issueTokenPair({
      userId: user.id,
      email: user.email,
      organizationId: user.organizationId,
      role: user.role.code,
      tokenVersion: user.tokenVersion,
      deviceId: boundDevice?.deviceId,
    });

    const subscription = user.organization?.subscription ?? null;

    return {
      user: {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        phone: user.phone,
        organizationId: user.organizationId,
        defaultBancaId: user.defaultBancaId,
        role: user.role.code,
        permissions: effectivePermissions,
      },
      organization: user.organization
        ? {
            id: user.organization.id,
            name: user.organization.name,
            logoUrl: user.organization.logoUrl,
            allowCustomBranding: user.organization.allowCustomBranding,
          }
        : null,
      subscription: subscription
        ? {
            id: subscription.id,
            status: subscription.status,
            trialEndsAt: subscription.trialEndsAt,
            currentPeriodEnd: subscription.currentPeriodEnd,
            planCode: subscription.plan.code,
            planName: subscription.plan.name,
            effectiveLimits: resolveEffectiveLimits(subscription, subscription.plan),
          }
        : null,
      device: boundDevice,
      tokens,
    };
  }

  async refresh(input: RefreshTokenInput, meta: AuthRequestMeta) {
    let decoded: RefreshJwtPayload;
    try {
      decoded = jwt.verify(input.refreshToken, env.JWT_REFRESH_SECRET) as RefreshJwtPayload;
    } catch {
      throw new UnauthorizedError('Refresh token inválido o expirado.');
    }

    if (decoded.type && decoded.type !== 'refresh') {
      throw new UnauthorizedError('Tipo de token inválido para renovación.');
    }

    const userId = decoded.userId ?? decoded.sub;
    if (!userId) {
      throw new UnauthorizedError('Payload de refresh token inválido.');
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        role: { select: { code: true } },
      },
    });

    if (!user || !user.isActive || user.deletedAt) {
      throw new UnauthorizedError('Usuario inactivo o no encontrado.');
    }

    if ((decoded.tv ?? 0) !== user.tokenVersion) {
      throw new UnauthorizedError('La sesión fue revocada. Inicia sesión nuevamente.');
    }

    const isGlobalSuperAdmin = user.role.code === ROLE_CODES.SUPER_ADMIN && !user.organizationId;
    let verifiedDeviceId: string | undefined = decoded.deviceId;

    if (!isGlobalSuperAdmin) {
      if (!user.organizationId) {
        throw new UnauthorizedError('Contexto de organización inválido.');
      }

      const rawHeader = meta.headers['x-device-id'];
      const headerDeviceId = (Array.isArray(rawHeader) ? rawHeader[0] : rawHeader)?.trim();
      const targetDeviceId = headerDeviceId || decoded.deviceId;

      if (!targetDeviceId || targetDeviceId.length < 8) {
        throw new BadRequestError('Header X-Device-Id requerido para renovar sesión.', {
          code: 'DEVICE_HEADERS_REQUIRED',
        });
      }

      if (decoded.deviceId && headerDeviceId && decoded.deviceId !== headerDeviceId) {
        throw new ForbiddenError('El refresh token no corresponde a este dispositivo.', {
          code: 'DEVICE_REVOKED',
          details: { deviceId: headerDeviceId, reason: 'DEVICE_MISMATCH' },
        });
      }

      const bound = await prisma.userDevice.findUnique({
        where: {
          organizationId_deviceId: {
            organizationId: user.organizationId,
            deviceId: targetDeviceId,
          },
        },
        select: {
          id: true,
          deviceId: true,
          status: true,
          revokedAt: true,
          revokedReason: true,
        },
      });

      if (!bound || bound.status !== DeviceStatus.ACTIVE) {
        throw new ForbiddenError('Este dispositivo fue revocado o no está autorizado.', {
          code: 'DEVICE_REVOKED',
          details: {
            deviceId: targetDeviceId,
            status: bound?.status ?? 'UNBOUND',
            revokedAt: bound?.revokedAt ?? null,
            revokedReason: bound?.revokedReason ?? null,
          },
        });
      }

      verifiedDeviceId = bound.deviceId;
    }

    const tokens = issueTokenPair({
      userId: user.id,
      email: user.email,
      organizationId: user.organizationId,
      role: user.role.code,
      tokenVersion: user.tokenVersion,
      deviceId: verifiedDeviceId,
    });

    return { tokens };
  }

  async logout(
    user: AuthenticatedUser,
    device: BoundDeviceContext | undefined,
    input: LogoutInput,
    meta: AuthRequestMeta,
  ) {
    const now = new Date();
    let revokedDevicePayload: { deviceId: string; revokedAt: Date; reason: string } | null = null;

    await prisma.$transaction(async (tx) => {
      if (input.revokeCurrentDevice && device && user.organizationId) {
        const reason = 'USER_LOGOUT';
        await tx.userDevice.updateMany({
          where: {
            id: device.id,
            organizationId: user.organizationId,
            status: DeviceStatus.ACTIVE,
          },
          data: {
            status: DeviceStatus.REVOKED,
            revokedAt: now,
            revokedByUserId: user.id,
            revokedReason: reason,
          },
        });
        revokedDevicePayload = {
          deviceId: device.deviceId,
          revokedAt: now,
          reason,
        };
      }

      if (input.revokeAllSessions) {
        await tx.user.update({
          where: { id: user.id },
          data: { tokenVersion: { increment: 1 } },
        });
      }

      await tx.auditLog.create({
        data: {
          organizationId: user.organizationId,
          userId: user.id,
          deviceId: device?.deviceId ?? null,
          action: 'LOGOUT',
          entity: 'User',
          entityId: user.id,
          metadata: {
            revokeCurrentDevice: input.revokeCurrentDevice,
            revokeAllSessions: input.revokeAllSessions,
          },
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
      });
    });

    if (revokedDevicePayload) {
      const payload = revokedDevicePayload as {
        deviceId: string;
        revokedAt: Date;
        reason: string;
      };
      emitToDevice(payload.deviceId, 'device:revoked', payload);
    }

    return {
      loggedOut: true,
      deviceRevoked: Boolean(revokedDevicePayload),
      allSessionsRevoked: input.revokeAllSessions,
    };
  }

  async getMe(authUser: AuthenticatedUser, boundDevice?: BoundDeviceContext) {
    const user = await prisma.user.findUnique({
      where: { id: authUser.id },
      select: {
        id: true,
        organizationId: true,
        defaultBancaId: true,
        fullName: true,
        email: true,
        phone: true,
        permissions: true,
        isActive: true,
        lastLoginAt: true,
        createdAt: true,
        role: {
          select: {
            id: true,
            code: true,
            name: true,
            defaultPermissions: true,
          },
        },
        organization: {
          select: {
            id: true,
            name: true,
            taxId: true,
            address: true,
            phone: true,
            logoUrl: true,
            settings: true,
            allowCustomBranding: true,
            subscription: {
              include: { plan: true },
            },
          },
        },
        bancaAssignments: {
          where: { deletedAt: null, banca: { deletedAt: null } },
          select: {
            banca: {
              select: {
                id: true,
                code: true,
                name: true,
                currency: true,
                timezone: true,
                currentCapital: true,
                commissionRate: true,
                isActive: true,
              },
            },
          },
        },
      },
    });

    if (!user) {
      throw new UnauthorizedError('Usuario no encontrado.');
    }

    const effectivePermissions = resolveEffectivePermissions(
      user.role.code,
      user.permissions,
      user.role.defaultPermissions,
    );

    let bancas: Array<{
      id: string;
      code: string;
      name: string;
      currency: string;
      timezone: string;
      currentCapital: string;
      commissionRate: string;
      isActive: boolean;
    }> = [];

    if (user.organizationId) {
      if (FULL_ACCESS_ROLES.has(user.role.code)) {
        const orgBancas = await prisma.banca.findMany({
          where: { organizationId: user.organizationId, deletedAt: null },
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            code: true,
            name: true,
            currency: true,
            timezone: true,
            currentCapital: true,
            commissionRate: true,
            isActive: true,
          },
        });
        bancas = orgBancas.map((b) => ({
          ...b,
          currentCapital: b.currentCapital.toFixed(2),
          commissionRate: b.commissionRate.toFixed(2),
        }));
      } else {
        const assignedMap = new Map(
          user.bancaAssignments.map((a) => [
            a.banca.id,
            {
              ...a.banca,
              currentCapital: a.banca.currentCapital.toFixed(2),
              commissionRate: a.banca.commissionRate.toFixed(2),
            },
          ]),
        );

        if (user.defaultBancaId && !assignedMap.has(user.defaultBancaId)) {
          const defBanca = await prisma.banca.findFirst({
            where: {
              id: user.defaultBancaId,
              organizationId: user.organizationId,
              deletedAt: null,
            },
            select: {
              id: true,
              code: true,
              name: true,
              currency: true,
              timezone: true,
              currentCapital: true,
              commissionRate: true,
              isActive: true,
            },
          });
          if (defBanca) {
            assignedMap.set(defBanca.id, {
              ...defBanca,
              currentCapital: defBanca.currentCapital.toFixed(2),
              commissionRate: defBanca.commissionRate.toFixed(2),
            });
          }
        }
        bancas = Array.from(assignedMap.values());
      }
    }

    const sub = user.organization?.subscription ?? null;

    return {
      user: {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        phone: user.phone,
        organizationId: user.organizationId,
        defaultBancaId: user.defaultBancaId,
        isActive: user.isActive,
        lastLoginAt: user.lastLoginAt,
        createdAt: user.createdAt,
        role: {
          id: user.role.id,
          code: user.role.code,
          name: user.role.name,
        },
        permissions: effectivePermissions,
      },
      organization: user.organization
        ? {
            id: user.organization.id,
            name: user.organization.name,
            taxId: user.organization.taxId,
            address: user.organization.address,
            phone: user.organization.phone,
            logoUrl: user.organization.logoUrl,
            settings: user.organization.settings,
            allowCustomBranding: user.organization.allowCustomBranding,
          }
        : null,
      bancas,
      device: boundDevice ?? null,
      subscription: sub
        ? {
            id: sub.id,
            provider: sub.provider,
            status: sub.status,
            trialEndsAt: sub.trialEndsAt,
            currentPeriodStart: sub.currentPeriodStart,
            currentPeriodEnd: sub.currentPeriodEnd,
            cancelledAt: sub.cancelledAt,
            plan: {
              id: sub.plan.id,
              code: sub.plan.code,
              name: sub.plan.name,
              monthlyPrice: sub.plan.monthlyPrice.toFixed(2),
              currency: sub.plan.currency,
            },
            effectiveLimits: resolveEffectiveLimits(sub, sub.plan),
          }
        : null,
    };
  }

  async acceptInvitation(input: AcceptInvitationInput, meta: AuthRequestMeta) {
    const invitedUser = await prisma.user.findUnique({
      where: { invitationToken: input.token },
      include: {
        role: true,
        organization: {
          include: {
            subscription: { include: { plan: true } },
          },
        },
      },
    });

    if (!invitedUser || invitedUser.deletedAt) {
      throw new NotFoundError('Invitación inválida o no encontrada.');
    }

    if (invitedUser.invitationAcceptedAt) {
      throw new ConflictError('Esta invitación ya fue aceptada anteriormente.');
    }

    const now = new Date();
    if (invitedUser.invitationExpiresAt && invitedUser.invitationExpiresAt.getTime() < now.getTime()) {
      throw new BadRequestError('La invitación ha expirado. Solicita una nueva invitación.');
    }

    const isGlobalSuperAdmin =
      invitedUser.role.code === ROLE_CODES.SUPER_ADMIN && !invitedUser.organizationId;

    const deviceHeaders = isGlobalSuperAdmin ? null : extractDeviceHeaders(meta.headers);

    const [passwordHash, pinHash] = await Promise.all([
      bcrypt.hash(input.password, BCRYPT_ROUNDS),
      input.pin ? bcrypt.hash(input.pin, BCRYPT_ROUNDS) : Promise.resolve(undefined),
    ]);

    const updatedUser = await prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: invitedUser.id },
        data: {
          passwordHash,
          ...(pinHash !== undefined ? { pinHash } : {}),
          ...(input.fullName ? { fullName: input.fullName } : {}),
          ...(input.phone !== undefined ? { phone: input.phone } : {}),
          isActive: true,
          invitationToken: null,
          invitationAcceptedAt: now,
          lastLoginAt: now,
        },
        include: {
          role: true,
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: updated.organizationId,
          userId: updated.id,
          deviceId: deviceHeaders?.deviceId ?? null,
          action: 'INVITATION_ACCEPTED',
          entity: 'User',
          entityId: updated.id,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
      });

      return updated;
    });

    const effectivePermissions = resolveEffectivePermissions(
      updatedUser.role.code,
      updatedUser.permissions,
      updatedUser.role.defaultPermissions,
    );

    let boundDevice: {
      id: string;
      deviceId: string;
      platform: string;
      status: DeviceStatus;
    } | null = null;

    if (!isGlobalSuperAdmin && updatedUser.organizationId && deviceHeaders) {
      boundDevice = await deviceBindingService.bindDeviceOnLogin({
        organizationId: updatedUser.organizationId,
        userId: updatedUser.id,
        roleCode: updatedUser.role.code,
        permissions: effectivePermissions,
        device: deviceHeaders,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        replaceDeviceId: input.replaceDeviceId,
      });
    }

    const tokens = issueTokenPair({
      userId: updatedUser.id,
      email: updatedUser.email,
      organizationId: updatedUser.organizationId,
      role: updatedUser.role.code,
      tokenVersion: updatedUser.tokenVersion,
      deviceId: boundDevice?.deviceId,
    });

    return {
      user: {
        id: updatedUser.id,
        fullName: updatedUser.fullName,
        email: updatedUser.email,
        phone: updatedUser.phone,
        organizationId: updatedUser.organizationId,
        defaultBancaId: updatedUser.defaultBancaId,
        role: updatedUser.role.code,
        permissions: effectivePermissions,
      },
      device: boundDevice,
      tokens,
    };
  }
}

export const authService = new AuthService();
