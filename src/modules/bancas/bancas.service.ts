import {
  BetLimitScope,
  BetType,
  CapitalMovementType,
  CapitalReferenceType,
  MovementDirection,
  Prisma,
  TicketItemStatus,
  TicketStatus,
  type PayoutConfig,
} from '@prisma/client';
import { prisma } from '../../config/database.js';
import { ZONA_HORARIA_NEGOCIO } from '../../config/zona-horaria.js';
import { FULL_ACCESS_ROLES } from '../../shared/constants/permissions.constants.js';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from '../../shared/errors/custom.error.js';
import type { AuthenticatedUser } from '../../shared/types/express.js';
import { DEFAULT_RD_PAYOUT_CONFIG } from '../auth/auth.service.js';
import { resolveEffectiveLimits } from '../subscriptions/subscriptions.service.js';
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

export interface RequestActor {
  user: AuthenticatedUser;
  ipAddress?: string;
  userAgent?: string;
}

function getTodayDateStringRD(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONA_HORARIA_NEGOCIO,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function parseDateOnlyUtc(dateStr?: string | null): Date | null {
  if (!dateStr) return null;
  return new Date(`${dateStr}T00:00:00.000Z`);
}

export function normalizeBetTargetNumber(
  raw: string | null | undefined,
  betType?: BetType | null,
): string | null {
  if (!raw) return null;
  const parts = raw
    .trim()
    .split(/[\s,.\-/]+/)
    .filter(Boolean);

  if (parts.length === 0) return null;

  const formatted = parts.map((p) => {
    if (!/^\d{1,2}$/.test(p)) {
      throw new BadRequestError(`Número de jugada inválido: "${p}". Usa dígitos 00-99.`);
    }
    return p.padStart(2, '0');
  });

  if (betType === BetType.QUINIELA && formatted.length !== 1) {
    throw new BadRequestError('Para QUINIELA el targetNumber debe contener exactamente 1 número (00-99).');
  }
  if ((betType === BetType.PALE || betType === BetType.SUPER_PALE) && formatted.length !== 2) {
    throw new BadRequestError(`Para ${betType} el targetNumber debe contener exactamente 2 números (ej. "05-12").`);
  }
  if (betType === BetType.TRIPLETA && formatted.length !== 3) {
    throw new BadRequestError('Para TRIPLETA el targetNumber debe contener exactamente 3 números (ej. "05-12-89").');
  }

  return [...formatted].sort().join('-');
}

function serializePayoutConfig(config: PayoutConfig) {
  return {
    id: config.id,
    bancaId: config.bancaId,
    scopeKey: config.scopeKey,
    companyId: config.companyId,
    drawId: config.drawId,
    quinielaFirstMultiplier: config.quinielaFirstMultiplier.toFixed(2),
    quinielaSecondMultiplier: config.quinielaSecondMultiplier.toFixed(2),
    quinielaThirdMultiplier: config.quinielaThirdMultiplier.toFixed(2),
    paleFirstSecondMultiplier: config.paleFirstSecondMultiplier.toFixed(2),
    paleFirstThirdMultiplier: config.paleFirstThirdMultiplier.toFixed(2),
    paleSecondThirdMultiplier: config.paleSecondThirdMultiplier.toFixed(2),
    tripletaThreeOfThreeMultiplier: config.tripletaThreeOfThreeMultiplier.toFixed(2),
    tripletaTwoOfThreeMultiplier: config.tripletaTwoOfThreeMultiplier.toFixed(2),
    superPaleMultiplier: config.superPaleMultiplier.toFixed(2),
    quinielaStackRepeatedPositions: config.quinielaStackRepeatedPositions,
    paleRepeatedResultRule: config.paleRepeatedResultRule,
    isActive: config.isActive,
    updatedAt: config.updatedAt,
  };
}

function serializeBanca<
  T extends {
    initialCapital: Prisma.Decimal;
    currentCapital: Prisma.Decimal;
    commissionRate: Prisma.Decimal;
  },
>(banca: T) {
  return {
    ...banca,
    initialCapital: banca.initialCapital.toFixed(2),
    currentCapital: banca.currentCapital.toFixed(2),
    commissionRate: banca.commissionRate.toFixed(2),
  };
}

export async function assertBancaAccess(user: AuthenticatedUser, bancaId: string) {
  if (!user.organizationId) {
    throw new UnauthorizedError('Contexto de organización requerido.');
  }

  const banca = await prisma.banca.findFirst({
    where: {
      id: bancaId,
      organizationId: user.organizationId,
      deletedAt: null,
    },
  });

  if (!banca) {
    throw new NotFoundError('Banca no encontrada.');
  }

  if (FULL_ACCESS_ROLES.has(user.role)) {
    return banca;
  }

  if (user.defaultBancaId === bancaId) {
    return banca;
  }

  const assignment = await prisma.userBanca.findFirst({
    where: {
      userId: user.id,
      bancaId,
      deletedAt: null,
    },
    select: { id: true },
  });

  if (!assignment) {
    throw new ForbiddenError('No tienes acceso asignado a esta banca.');
  }

  return banca;
}

export class BancasService {
  async listBancas(user: AuthenticatedUser, query: ListBancasQuery) {
    if (!user.organizationId) {
      throw new UnauthorizedError('Contexto de organización requerido.');
    }

    const where: Prisma.BancaWhereInput = {
      organizationId: user.organizationId,
      deletedAt: null,
      ...(query.includeInactive ? {} : { isActive: true }),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' } },
              { code: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    if (!FULL_ACCESS_ROLES.has(user.role)) {
      const assignments = await prisma.userBanca.findMany({
        where: { userId: user.id, deletedAt: null },
        select: { bancaId: true },
      });
      const allowedIds = new Set(assignments.map((a) => a.bancaId));
      if (user.defaultBancaId) allowedIds.add(user.defaultBancaId);
      where.id = { in: Array.from(allowedIds) };
    }

    const bancas = await prisma.banca.findMany({
      where,
      orderBy: [{ isActive: 'desc' }, { createdAt: 'asc' }],
      include: {
        payoutConfigs: {
          where: { scopeKey: 'DEFAULT', deletedAt: null },
          take: 1,
        },
      },
    });

    return bancas.map((b) => ({
      ...serializeBanca(b),
      defaultPayoutConfig: b.payoutConfigs[0] ? serializePayoutConfig(b.payoutConfigs[0]) : null,
      payoutConfigs: undefined,
    }));
  }

  async getBancaById(user: AuthenticatedUser, bancaId: string) {
    await assertBancaAccess(user, bancaId);

    const banca = await prisma.banca.findUnique({
      where: { id: bancaId },
      include: {
        payoutConfigs: {
          where: { deletedAt: null },
          orderBy: { scopeKey: 'asc' },
        },
        _count: {
          select: {
            betLimitConfigs: { where: { deletedAt: null, isActive: true } },
            customers: { where: { deletedAt: null, isActive: true } },
          },
        },
      },
    });

    if (!banca) {
      throw new NotFoundError('Banca no encontrada.');
    }

    return {
      ...serializeBanca(banca),
      payoutConfigs: banca.payoutConfigs.map(serializePayoutConfig),
    };
  }

  async createBanca(input: CreateBancaInput, actor: RequestActor) {
    const organizationId = actor.user.organizationId;
    if (!organizationId) {
      throw new UnauthorizedError('Contexto de organización requerido.');
    }

    const initialCapitalDec = new Prisma.Decimal(input.initialCapital);
    const businessDate = parseDateOnlyUtc(getTodayDateStringRD())!;

    const created = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${organizationId} FOR UPDATE`;

      const [subscription, activeBancasCount, codeExists] = await Promise.all([
        tx.subscription.findUnique({
          where: { organizationId },
          include: { plan: true },
        }),
        tx.banca.count({
          where: { organizationId, isActive: true, deletedAt: null },
        }),
        tx.banca.findUnique({
          where: { organizationId_code: { organizationId, code: input.code } },
          select: { id: true, deletedAt: true },
        }),
      ]);

      if (subscription) {
        const limits = resolveEffectiveLimits(subscription, subscription.plan);
        if (activeBancasCount >= limits.maxBancas) {
          throw new ForbiddenError(
            `Has alcanzado el límite de bancas activas de tu plan (${limits.maxBancas}).`,
            {
              code: 'FORBIDDEN',
              details: {
                resource: 'bancas',
                currentCount: activeBancasCount,
                maxBancas: limits.maxBancas,
                planName: subscription.plan.name,
              },
            },
          );
        }
      }

      if (codeExists) {
        throw new ConflictError(`Ya existe una banca con el código "${input.code}" en esta organización.`);
      }

      const banca = await tx.banca.create({
        data: {
          organizationId,
          code: input.code,
          name: input.name,
          address: input.address ?? null,
          phone: input.phone ?? null,
          currency: input.currency,
          timezone: input.timezone,
          initialCapital: initialCapitalDec,
          currentCapital: initialCapitalDec,
          commissionRate: new Prisma.Decimal(input.commissionRate),
          allowNegativeCapital: input.allowNegativeCapital,
          creditPrizeOffsetPolicy: input.creditPrizeOffsetPolicy,
          ticketExpirationDays: input.ticketExpirationDays,
          cancelWindowMinutes: input.cancelWindowMinutes,
          receiptHeader: input.receiptHeader ?? null,
          receiptFooter: input.receiptFooter ?? null,
          limitsEnabled: input.limitsEnabled,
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

      await tx.userBanca.create({
        data: {
          userId: actor.user.id,
          bancaId: banca.id,
        },
      });

      if (initialCapitalDec.gt(0)) {
        await tx.capitalMovement.create({
          data: {
            organizationId,
            bancaId: banca.id,
            type: CapitalMovementType.INITIAL_CAPITAL,
            direction: MovementDirection.CREDIT,
            amount: initialCapitalDec,
            signedDelta: initialCapitalDec,
            balanceBefore: new Prisma.Decimal(0),
            balanceAfter: initialCapitalDec,
            referenceType: CapitalReferenceType.MANUAL,
            businessDate,
            description: 'Capital inicial al crear sucursal.',
            createdByUserId: actor.user.id,
          },
        });
      }

      await tx.auditLog.create({
        data: {
          organizationId,
          userId: actor.user.id,
          action: 'CREATE',
          entity: 'Banca',
          entityId: banca.id,
          newValues: { code: banca.code, name: banca.name, initialCapital: initialCapitalDec.toFixed(2) },
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });

      return banca;
    });

    return {
      ...serializeBanca(created),
      payoutConfigs: created.payoutConfigs.map(serializePayoutConfig),
    };
  }

  async updateBanca(bancaId: string, input: UpdateBancaInput, actor: RequestActor) {
    const existing = await assertBancaAccess(actor.user, bancaId);

    if (input.code && input.code !== existing.code) {
      const collision = await prisma.banca.findUnique({
        where: {
          organizationId_code: {
            organizationId: existing.organizationId,
            code: input.code,
          },
        },
        select: { id: true },
      });
      if (collision) {
        throw new ConflictError(`Ya existe una banca con el código "${input.code}".`);
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      const banca = await tx.banca.update({
        where: { id: bancaId },
        data: {
          ...(input.code !== undefined ? { code: input.code } : {}),
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.address !== undefined ? { address: input.address } : {}),
          ...(input.phone !== undefined ? { phone: input.phone } : {}),
          ...(input.currency !== undefined ? { currency: input.currency } : {}),
          ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
          ...(input.commissionRate !== undefined
            ? { commissionRate: new Prisma.Decimal(input.commissionRate) }
            : {}),
          ...(input.allowNegativeCapital !== undefined
            ? { allowNegativeCapital: input.allowNegativeCapital }
            : {}),
          ...(input.creditPrizeOffsetPolicy !== undefined
            ? { creditPrizeOffsetPolicy: input.creditPrizeOffsetPolicy }
            : {}),
          ...(input.ticketExpirationDays !== undefined
            ? { ticketExpirationDays: input.ticketExpirationDays }
            : {}),
          ...(input.cancelWindowMinutes !== undefined
            ? { cancelWindowMinutes: input.cancelWindowMinutes }
            : {}),
          ...(input.receiptHeader !== undefined ? { receiptHeader: input.receiptHeader } : {}),
          ...(input.receiptFooter !== undefined ? { receiptFooter: input.receiptFooter } : {}),
          ...(input.limitsEnabled !== undefined ? { limitsEnabled: input.limitsEnabled } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: existing.organizationId,
          userId: actor.user.id,
          action: 'UPDATE',
          entity: 'Banca',
          entityId: bancaId,
          previousValues: {
            code: existing.code,
            name: existing.name,
            commissionRate: existing.commissionRate.toFixed(2),
            allowNegativeCapital: existing.allowNegativeCapital,
            creditPrizeOffsetPolicy: existing.creditPrizeOffsetPolicy,
            isActive: existing.isActive,
          },
          newValues: {
            code: banca.code,
            name: banca.name,
            commissionRate: banca.commissionRate.toFixed(2),
            allowNegativeCapital: banca.allowNegativeCapital,
            creditPrizeOffsetPolicy: banca.creditPrizeOffsetPolicy,
            isActive: banca.isActive,
          },
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });

      return banca;
    });

    return serializeBanca(updated);
  }

  async deleteBanca(bancaId: string, actor: RequestActor) {
    const existing = await assertBancaAccess(actor.user, bancaId);

    const activeOtherBancas = await prisma.banca.count({
      where: {
        organizationId: existing.organizationId,
        deletedAt: null,
        isActive: true,
        id: { not: bancaId },
      },
    });

    if (activeOtherBancas === 0) {
      throw new ConflictError('No puedes eliminar la única banca activa de la organización.');
    }

    const now = new Date();
    await prisma.$transaction(async (tx) => {
      await tx.banca.update({
        where: { id: bancaId },
        data: {
          isActive: false,
          deletedAt: now,
          deletedBy: actor.user.id,
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: existing.organizationId,
          userId: actor.user.id,
          action: 'DELETE',
          entity: 'Banca',
          entityId: bancaId,
          previousValues: { code: existing.code, name: existing.name },
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });
    });

    return { id: bancaId, deleted: true };
  }

  async listPayoutConfigs(user: AuthenticatedUser, bancaId: string) {
    await assertBancaAccess(user, bancaId);

    const configs = await prisma.payoutConfig.findMany({
      where: { bancaId, deletedAt: null },
      orderBy: [{ scopeKey: 'asc' }],
      include: {
        company: { select: { id: true, slug: true, name: true, shortName: true } },
        draw: { select: { id: true, slug: true, name: true, shortName: true, companyId: true } },
      },
    });

    return configs.map((c) => ({
      ...serializePayoutConfig(c),
      company: c.company,
      draw: c.draw,
    }));
  }

  async upsertPayoutConfig(
    bancaId: string,
    input: UpsertPayoutConfigInput,
    actor: RequestActor,
  ) {
    const banca = await assertBancaAccess(actor.user, bancaId);

    let scopeKey = 'DEFAULT';
    let companyId: string | null = null;
    let drawId: string | null = null;

    if (input.drawId) {
      const draw = await prisma.lotteryDraw.findFirst({
        where: { id: input.drawId, deletedAt: null },
        select: { id: true },
      });
      if (!draw) {
        throw new NotFoundError('El sorteo especificado no existe.');
      }
      drawId = draw.id;
      scopeKey = `DRAW:${draw.id}`;
    } else if (input.companyId) {
      const company = await prisma.lotteryCompany.findFirst({
        where: { id: input.companyId, deletedAt: null },
        select: { id: true },
      });
      if (!company) {
        throw new NotFoundError('El consorcio de lotería especificado no existe.');
      }
      companyId = company.id;
      scopeKey = `COMPANY:${company.id}`;
    }

    const payload = {
      companyId,
      drawId,
      quinielaFirstMultiplier: new Prisma.Decimal(input.quinielaFirstMultiplier),
      quinielaSecondMultiplier: new Prisma.Decimal(input.quinielaSecondMultiplier),
      quinielaThirdMultiplier: new Prisma.Decimal(input.quinielaThirdMultiplier),
      paleFirstSecondMultiplier: new Prisma.Decimal(input.paleFirstSecondMultiplier),
      paleFirstThirdMultiplier: new Prisma.Decimal(input.paleFirstThirdMultiplier),
      paleSecondThirdMultiplier: new Prisma.Decimal(input.paleSecondThirdMultiplier),
      tripletaThreeOfThreeMultiplier: new Prisma.Decimal(input.tripletaThreeOfThreeMultiplier),
      tripletaTwoOfThreeMultiplier: new Prisma.Decimal(input.tripletaTwoOfThreeMultiplier),
      superPaleMultiplier: new Prisma.Decimal(input.superPaleMultiplier),
      quinielaStackRepeatedPositions: input.quinielaStackRepeatedPositions,
      paleRepeatedResultRule: input.paleRepeatedResultRule,
      isActive: input.isActive,
      deletedAt: null,
      deletedBy: null,
    };

    const config = await prisma.$transaction(async (tx) => {
      const saved = await tx.payoutConfig.upsert({
        where: { bancaId_scopeKey: { bancaId, scopeKey } },
        create: {
          bancaId,
          scopeKey,
          ...payload,
        },
        update: payload,
      });

      await tx.auditLog.create({
        data: {
          organizationId: banca.organizationId,
          userId: actor.user.id,
          action: 'UPSERT',
          entity: 'PayoutConfig',
          entityId: saved.id,
          newValues: {
            bancaId,
            scopeKey,
            quinielaFirstMultiplier: saved.quinielaFirstMultiplier.toFixed(2),
            paleFirstSecondMultiplier: saved.paleFirstSecondMultiplier.toFixed(2),
            tripletaThreeOfThreeMultiplier: saved.tripletaThreeOfThreeMultiplier.toFixed(2),
            superPaleMultiplier: saved.superPaleMultiplier.toFixed(2),
          },
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });

      return saved;
    });

    return serializePayoutConfig(config);
  }

  async getEffectivePayoutConfig(
    user: AuthenticatedUser,
    bancaId: string,
    query: EffectivePayoutQuery,
  ) {
    await assertBancaAccess(user, bancaId);

    let draw: { id: string; slug: string; name: string; companyId: string } | null = null;
    const candidateKeys: string[] = ['DEFAULT'];

    if (query.drawId) {
      draw = await prisma.lotteryDraw.findFirst({
        where: { id: query.drawId, deletedAt: null },
        select: { id: true, slug: true, name: true, companyId: true },
      });
      if (!draw) {
        throw new NotFoundError('Sorteo no encontrado.');
      }
      candidateKeys.push(`COMPANY:${draw.companyId}`, `DRAW:${draw.id}`);
    }

    const configs = await prisma.payoutConfig.findMany({
      where: {
        bancaId,
        scopeKey: { in: candidateKeys },
        isActive: true,
        deletedAt: null,
      },
    });

    const byScope = new Map(configs.map((c) => [c.scopeKey, c]));

    // Resolución estricta de precedencia: DRAW -> COMPANY -> DEFAULT
    if (draw) {
      const drawConfig = byScope.get(`DRAW:${draw.id}`);
      if (drawConfig) {
        return {
          resolvedScope: 'DRAW' as const,
          drawId: draw.id,
          companyId: draw.companyId,
          config: serializePayoutConfig(drawConfig),
        };
      }

      const companyConfig = byScope.get(`COMPANY:${draw.companyId}`);
      if (companyConfig) {
        return {
          resolvedScope: 'COMPANY' as const,
          drawId: draw.id,
          companyId: draw.companyId,
          config: serializePayoutConfig(companyConfig),
        };
      }
    }

    const defaultConfig = byScope.get('DEFAULT');
    if (defaultConfig) {
      return {
        resolvedScope: 'DEFAULT' as const,
        drawId: draw?.id ?? null,
        companyId: draw?.companyId ?? null,
        config: serializePayoutConfig(defaultConfig),
      };
    }

    // Fallback seguro si se eliminó DEFAULT manualmente
    return {
      resolvedScope: 'DEFAULT_FALLBACK' as const,
      drawId: draw?.id ?? null,
      companyId: draw?.companyId ?? null,
      config: {
        id: null,
        bancaId,
        scopeKey: 'DEFAULT',
        companyId: null,
        drawId: null,
        quinielaFirstMultiplier: DEFAULT_RD_PAYOUT_CONFIG.quinielaFirstMultiplier.toFixed(2),
        quinielaSecondMultiplier: DEFAULT_RD_PAYOUT_CONFIG.quinielaSecondMultiplier.toFixed(2),
        quinielaThirdMultiplier: DEFAULT_RD_PAYOUT_CONFIG.quinielaThirdMultiplier.toFixed(2),
        paleFirstSecondMultiplier: DEFAULT_RD_PAYOUT_CONFIG.paleFirstSecondMultiplier.toFixed(2),
        paleFirstThirdMultiplier: DEFAULT_RD_PAYOUT_CONFIG.paleFirstThirdMultiplier.toFixed(2),
        paleSecondThirdMultiplier: DEFAULT_RD_PAYOUT_CONFIG.paleSecondThirdMultiplier.toFixed(2),
        tripletaThreeOfThreeMultiplier:
          DEFAULT_RD_PAYOUT_CONFIG.tripletaThreeOfThreeMultiplier.toFixed(2),
        tripletaTwoOfThreeMultiplier:
          DEFAULT_RD_PAYOUT_CONFIG.tripletaTwoOfThreeMultiplier.toFixed(2),
        superPaleMultiplier: DEFAULT_RD_PAYOUT_CONFIG.superPaleMultiplier.toFixed(2),
        quinielaStackRepeatedPositions: DEFAULT_RD_PAYOUT_CONFIG.quinielaStackRepeatedPositions,
        paleRepeatedResultRule: DEFAULT_RD_PAYOUT_CONFIG.paleRepeatedResultRule,
        isActive: true,
        updatedAt: null,
      },
    };
  }

  async listBetLimits(user: AuthenticatedUser, bancaId: string, query: ListBetLimitsQuery) {
    await assertBancaAccess(user, bancaId);

    const limits = await prisma.betLimitConfig.findMany({
      where: {
        bancaId,
        deletedAt: null,
        ...(query.drawId ? { drawId: query.drawId } : {}),
        ...(query.betType ? { betType: query.betType } : {}),
        ...(query.scope ? { scope: query.scope } : {}),
        ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
        ...(query.effectiveDate ? { effectiveDate: parseDateOnlyUtc(query.effectiveDate) } : {}),
      },
      orderBy: [{ isBlocked: 'desc' }, { scope: 'asc' }, { createdAt: 'desc' }],
      include: {
        draw: { select: { id: true, slug: true, name: true, shortName: true } },
      },
    });

    return limits.map((limit) => ({
      ...limit,
      maxBetPerTicket: limit.maxBetPerTicket?.toFixed(2) ?? null,
      maxTotalBetPerDraw: limit.maxTotalBetPerDraw?.toFixed(2) ?? null,
      maxPayoutExposurePerDraw: limit.maxPayoutExposurePerDraw?.toFixed(2) ?? null,
    }));
  }

  async createBetLimit(bancaId: string, input: CreateBetLimitInput, actor: RequestActor) {
    const banca = await assertBancaAccess(actor.user, bancaId);

    if (input.drawId) {
      const draw = await prisma.lotteryDraw.findFirst({
        where: { id: input.drawId, deletedAt: null },
        select: { id: true },
      });
      if (!draw) {
        throw new NotFoundError('El sorteo especificado no existe.');
      }
    }

    const normalizedTarget = normalizeBetTargetNumber(input.targetNumber, input.betType);
    const isBlocked =
      input.scope === BetLimitScope.NUMBER_BLOCK ? true : input.isBlocked;

    const created = await prisma.$transaction(async (tx) => {
      const limit = await tx.betLimitConfig.create({
        data: {
          bancaId,
          drawId: input.drawId ?? null,
          betType: input.scope === BetLimitScope.GLOBAL_DRAW ? null : (input.betType ?? null),
          scope: input.scope,
          targetNumber: normalizedTarget,
          maxBetPerTicket:
            input.maxBetPerTicket != null ? new Prisma.Decimal(input.maxBetPerTicket) : null,
          maxTotalBetPerDraw:
            input.maxTotalBetPerDraw != null ? new Prisma.Decimal(input.maxTotalBetPerDraw) : null,
          maxPayoutExposurePerDraw:
            input.maxPayoutExposurePerDraw != null
              ? new Prisma.Decimal(input.maxPayoutExposurePerDraw)
              : null,
          isBlocked,
          effectiveDate: parseDateOnlyUtc(input.effectiveDate),
          notes: input.notes ?? null,
          isActive: input.isActive,
        },
        include: {
          draw: { select: { id: true, slug: true, name: true, shortName: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: banca.organizationId,
          userId: actor.user.id,
          action: 'CREATE',
          entity: 'BetLimitConfig',
          entityId: limit.id,
          newValues: {
            bancaId,
            scope: limit.scope,
            betType: limit.betType,
            targetNumber: limit.targetNumber,
            isBlocked: limit.isBlocked,
          },
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });

      return limit;
    });

    return {
      ...created,
      maxBetPerTicket: created.maxBetPerTicket?.toFixed(2) ?? null,
      maxTotalBetPerDraw: created.maxTotalBetPerDraw?.toFixed(2) ?? null,
      maxPayoutExposurePerDraw: created.maxPayoutExposurePerDraw?.toFixed(2) ?? null,
    };
  }

  async updateBetLimit(
    bancaId: string,
    limitId: string,
    input: UpdateBetLimitInput,
    actor: RequestActor,
  ) {
    const banca = await assertBancaAccess(actor.user, bancaId);

    const existing = await prisma.betLimitConfig.findFirst({
      where: { id: limitId, bancaId, deletedAt: null },
    });
    if (!existing) {
      throw new NotFoundError('Regla de límite no encontrada.');
    }

    if (input.drawId) {
      const draw = await prisma.lotteryDraw.findFirst({
        where: { id: input.drawId, deletedAt: null },
        select: { id: true },
      });
      if (!draw) {
        throw new NotFoundError('El sorteo especificado no existe.');
      }
    }

    const effectiveScope = input.scope ?? existing.scope;
    const effectiveBetType =
      effectiveScope === BetLimitScope.GLOBAL_DRAW
        ? null
        : input.betType !== undefined
          ? input.betType
          : existing.betType;

    const normalizedTarget =
      input.targetNumber !== undefined
        ? normalizeBetTargetNumber(input.targetNumber, effectiveBetType)
        : existing.targetNumber;

    const updated = await prisma.$transaction(async (tx) => {
      const limit = await tx.betLimitConfig.update({
        where: { id: limitId },
        data: {
          ...(input.drawId !== undefined ? { drawId: input.drawId } : {}),
          betType: effectiveBetType,
          scope: effectiveScope,
          targetNumber: normalizedTarget,
          ...(input.maxBetPerTicket !== undefined
            ? {
                maxBetPerTicket:
                  input.maxBetPerTicket != null ? new Prisma.Decimal(input.maxBetPerTicket) : null,
              }
            : {}),
          ...(input.maxTotalBetPerDraw !== undefined
            ? {
                maxTotalBetPerDraw:
                  input.maxTotalBetPerDraw != null
                    ? new Prisma.Decimal(input.maxTotalBetPerDraw)
                    : null,
              }
            : {}),
          ...(input.maxPayoutExposurePerDraw !== undefined
            ? {
                maxPayoutExposurePerDraw:
                  input.maxPayoutExposurePerDraw != null
                    ? new Prisma.Decimal(input.maxPayoutExposurePerDraw)
                    : null,
              }
            : {}),
          ...(input.isBlocked !== undefined ? { isBlocked: input.isBlocked } : {}),
          ...(input.effectiveDate !== undefined
            ? { effectiveDate: parseDateOnlyUtc(input.effectiveDate) }
            : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        },
        include: {
          draw: { select: { id: true, slug: true, name: true, shortName: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: banca.organizationId,
          userId: actor.user.id,
          action: 'UPDATE',
          entity: 'BetLimitConfig',
          entityId: limitId,
          newValues: {
            scope: limit.scope,
            betType: limit.betType,
            targetNumber: limit.targetNumber,
            isBlocked: limit.isBlocked,
            isActive: limit.isActive,
          },
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });

      return limit;
    });

    return {
      ...updated,
      maxBetPerTicket: updated.maxBetPerTicket?.toFixed(2) ?? null,
      maxTotalBetPerDraw: updated.maxTotalBetPerDraw?.toFixed(2) ?? null,
      maxPayoutExposurePerDraw: updated.maxPayoutExposurePerDraw?.toFixed(2) ?? null,
    };
  }

  async deleteBetLimit(bancaId: string, limitId: string, actor: RequestActor) {
    const banca = await assertBancaAccess(actor.user, bancaId);

    const existing = await prisma.betLimitConfig.findFirst({
      where: { id: limitId, bancaId, deletedAt: null },
    });
    if (!existing) {
      throw new NotFoundError('Regla de límite no encontrada.');
    }

    const now = new Date();
    await prisma.$transaction(async (tx) => {
      await tx.betLimitConfig.update({
        where: { id: limitId },
        data: { isActive: false, deletedAt: now, deletedBy: actor.user.id },
      });

      await tx.auditLog.create({
        data: {
          organizationId: banca.organizationId,
          userId: actor.user.id,
          action: 'DELETE',
          entity: 'BetLimitConfig',
          entityId: limitId,
          previousValues: {
            scope: existing.scope,
            betType: existing.betType,
            targetNumber: existing.targetNumber,
          },
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });
    });

    return { id: limitId, deleted: true };
  }

  async getExposure(user: AuthenticatedUser, bancaId: string, query: ExposureQuery) {
    await assertBancaAccess(user, bancaId);

    const drawDateStr = query.drawDate ?? getTodayDateStringRD();
    const drawDate = parseDateOnlyUtc(drawDateStr)!;

    const [grouped, activeLimits] = await Promise.all([
      prisma.ticketItem.groupBy({
        by: ['drawId', 'betType', 'normalizedKey'],
        where: {
          bancaId,
          drawDate,
          ...(query.drawId ? { drawId: query.drawId } : {}),
          ...(query.betType ? { betType: query.betType } : {}),
          status: { not: TicketItemStatus.VOID },
          ticket: {
            deletedAt: null,
            status: { not: TicketStatus.CANCELLED },
          },
        },
        _sum: {
          betAmount: true,
          potentialMaxPayout: true,
        },
        _count: {
          id: true,
        },
        orderBy: {
          _sum: {
            potentialMaxPayout: 'desc',
          },
        },
        take: query.limit,
      }),
      prisma.betLimitConfig.findMany({
        where: {
          bancaId,
          isActive: true,
          deletedAt: null,
          AND: [
            { OR: [{ effectiveDate: null }, { effectiveDate: drawDate }] },
            ...(query.drawId ? [{ OR: [{ drawId: null }, { drawId: query.drawId }] }] : []),
          ],
        },
      }),
    ]);

    const drawIds = Array.from(new Set(grouped.map((g) => g.drawId)));
    const draws = drawIds.length
      ? await prisma.lotteryDraw.findMany({
          where: { id: { in: drawIds } },
          select: {
            id: true,
            slug: true,
            name: true,
            shortName: true,
            company: { select: { id: true, name: true, shortName: true } },
          },
        })
      : [];
    const drawMap = new Map(draws.map((d) => [d.id, d]));

    let totalBetAmount = new Prisma.Decimal(0);
    let totalPotentialPayout = new Prisma.Decimal(0);
    let totalItemsCount = 0;

    const items = grouped.map((row) => {
      const betAmount = row._sum.betAmount ?? new Prisma.Decimal(0);
      const potentialMaxPayout = row._sum.potentialMaxPayout ?? new Prisma.Decimal(0);
      const count = row._count.id;

      totalBetAmount = totalBetAmount.plus(betAmount);
      totalPotentialPayout = totalPotentialPayout.plus(potentialMaxPayout);
      totalItemsCount += count;

      // Buscar límite aplicable más específico (NUMBER_BLOCK/NUMBER_CAP -> BET_TYPE_DEFAULT)
      const matchingLimits = activeLimits.filter(
        (l) =>
          (l.drawId === null || l.drawId === row.drawId) &&
          (l.betType === null || l.betType === row.betType) &&
          (l.targetNumber === null || l.targetNumber === row.normalizedKey),
      );

      const isBlocked = matchingLimits.some((l) => l.isBlocked);
      const maxBetLimit = matchingLimits
        .map((l) => l.maxTotalBetPerDraw)
        .filter((v): v is Prisma.Decimal => v !== null)
        .sort((a, b) => a.comparedTo(b))[0] ?? null;
      const maxExposureLimit = matchingLimits
        .map((l) => l.maxPayoutExposurePerDraw)
        .filter((v): v is Prisma.Decimal => v !== null)
        .sort((a, b) => a.comparedTo(b))[0] ?? null;

      let percentUsed: number | null = null;
      if (maxBetLimit && maxBetLimit.gt(0)) {
        percentUsed = Number(betAmount.div(maxBetLimit).mul(100).toFixed(2));
      } else if (maxExposureLimit && maxExposureLimit.gt(0)) {
        percentUsed = Number(potentialMaxPayout.div(maxExposureLimit).mul(100).toFixed(2));
      }

      return {
        drawId: row.drawId,
        draw: drawMap.get(row.drawId) ?? null,
        betType: row.betType,
        normalizedKey: row.normalizedKey,
        betAmount: betAmount.toFixed(2),
        potentialMaxPayout: potentialMaxPayout.toFixed(2),
        itemsCount: count,
        isBlocked,
        maxTotalBetPerDraw: maxBetLimit?.toFixed(2) ?? null,
        maxPayoutExposurePerDraw: maxExposureLimit?.toFixed(2) ?? null,
        percentUsed,
      };
    });

    return {
      bancaId,
      drawDate: drawDateStr,
      totals: {
        totalBetAmount: totalBetAmount.toFixed(2),
        totalPotentialPayout: totalPotentialPayout.toFixed(2),
        itemsCount: totalItemsCount,
        distinctPlays: items.length,
      },
      items,
    };
  }
}

export const bancasService = new BancasService();
