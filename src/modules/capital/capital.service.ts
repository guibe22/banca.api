import {
  CapitalMovementType,
  CapitalReferenceType,
  CashCloseStatus,
  MovementDirection,
  PaymentType,
  Prisma,
  TicketStatus,
  type CapitalMovement,
  type DailyCashClose,
} from '@prisma/client';
import { prisma } from '../../config/database.js';
import { emitToBanca } from '../../config/socket.js';
import { ZONA_HORARIA_NEGOCIO } from '../../config/zona-horaria.js';
import { ConflictError, NotFoundError } from '../../shared/errors/custom.error.js';
import { buildPaginationMeta } from '../../shared/responses/api.response.js';
import type { AuthenticatedUser } from '../../shared/types/express.js';
import { assertBancaAccess, type RequestActor } from '../bancas/bancas.service.js';
import type {
  CashClosePreviewQuery,
  CreateCapitalMovementInput,
  CreateCashCloseInput,
  ListCapitalMovementsQuery,
  ReopenCashCloseInput,
} from './capital.schema.js';

function getTodayDateStringRD(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONA_HORARIA_NEGOCIO,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function toBusinessDateUtc(dateStr: string): Date {
  return new Date(`${dateStr}T00:00:00.000Z`);
}

/** Convierte YYYY-MM-DD (America/Santo_Domingo UTC-4 fijo) en rango UTC [inicio, fin) */
function getDominicanDayRangeUtc(dateStr: string): { startUtc: Date; endUtc: Date } {
  const startUtc = new Date(`${dateStr}T00:00:00.000-04:00`);
  const endUtc = new Date(startUtc.getTime() + 24 * 60 * 60 * 1000);
  return { startUtc, endUtc };
}

function serializeMovement(m: CapitalMovement) {
  return {
    ...m,
    amount: m.amount.toFixed(2),
    signedDelta: m.signedDelta.toFixed(2),
    balanceBefore: m.balanceBefore.toFixed(2),
    balanceAfter: m.balanceAfter.toFixed(2),
  };
}

function serializeCashClose(c: DailyCashClose) {
  return {
    ...c,
    openingCapital: c.openingCapital.toFixed(2),
    cashSalesTotal: c.cashSalesTotal.toFixed(2),
    creditSalesTotal: c.creditSalesTotal.toFixed(2),
    totalSales: c.totalSales.toFixed(2),
    creditPaymentsCollected: c.creditPaymentsCollected.toFixed(2),
    voidedTicketsTotal: c.voidedTicketsTotal.toFixed(2),
    prizesPaidTotal: c.prizesPaidTotal.toFixed(2),
    commissionsTotal: c.commissionsTotal.toFixed(2),
    injectionsTotal: c.injectionsTotal.toFixed(2),
    withdrawalsTotal: c.withdrawalsTotal.toFixed(2),
    adjustmentsNetTotal: c.adjustmentsNetTotal.toFixed(2),
    netProfit: c.netProfit.toFixed(2),
    expectedClosingCapital: c.expectedClosingCapital.toFixed(2),
    countedCashAmount: c.countedCashAmount?.toFixed(2) ?? null,
    cashVariance: c.cashVariance?.toFixed(2) ?? null,
    closingCapital: c.closingCapital.toFixed(2),
  };
}

interface LockedBancaRow {
  id: string;
  currentCapital: Prisma.Decimal | string;
  initialCapital: Prisma.Decimal | string;
  allowNegativeCapital: boolean;
}

interface ComputedCashCloseMetrics {
  closeDateStr: string;
  businessDate: Date;
  openingCapital: Prisma.Decimal;
  cashSalesTotal: Prisma.Decimal;
  creditSalesTotal: Prisma.Decimal;
  totalSales: Prisma.Decimal;
  creditPaymentsCollected: Prisma.Decimal;
  voidedTicketsTotal: Prisma.Decimal;
  prizesPaidTotal: Prisma.Decimal;
  commissionsTotal: Prisma.Decimal;
  injectionsTotal: Prisma.Decimal;
  withdrawalsTotal: Prisma.Decimal;
  adjustmentsNetTotal: Prisma.Decimal;
  netProfit: Prisma.Decimal;
  expectedClosingCapital: Prisma.Decimal;
  ticketsCount: number;
  winningTicketsPaidCount: number;
  movementsCount: number;
  existingClose: DailyCashClose | null;
}

async function computeCashCloseMetrics(
  db: Prisma.TransactionClient | typeof prisma,
  bancaId: string,
  bancaCurrentCapital: Prisma.Decimal,
  closeDateStr: string,
): Promise<ComputedCashCloseMetrics> {
  const businessDate = toBusinessDateUtc(closeDateStr);
  const { startUtc, endUtc } = getDominicanDayRangeUtc(closeDateStr);

  const [
    movements,
    previousClose,
    existingClose,
    creditTicketsAgg,
    allValidTicketsAgg,
    paidWinningCount,
  ] = await Promise.all([
    db.capitalMovement.findMany({
      where: { bancaId, businessDate },
      orderBy: { createdAt: 'asc' },
    }),
    db.dailyCashClose.findFirst({
      where: {
        bancaId,
        closeDate: { lt: businessDate },
        deletedAt: null,
      },
      orderBy: { closeDate: 'desc' },
      select: { closingCapital: true },
    }),
    db.dailyCashClose.findUnique({
      where: { bancaId_closeDate: { bancaId, closeDate: businessDate } },
    }),
    db.ticket.aggregate({
      where: {
        bancaId,
        deletedAt: null,
        paymentType: PaymentType.CREDIT,
        status: { not: TicketStatus.CANCELLED },
        createdAt: { gte: startUtc, lt: endUtc },
      },
      _sum: { totalAmount: true },
    }),
    db.ticket.aggregate({
      where: {
        bancaId,
        deletedAt: null,
        status: { not: TicketStatus.CANCELLED },
        createdAt: { gte: startUtc, lt: endUtc },
      },
      _sum: { totalAmount: true, commissionAmount: true },
      _count: { id: true },
    }),
    db.ticket.count({
      where: {
        bancaId,
        deletedAt: null,
        status: TicketStatus.PAID,
        paidAt: { gte: startUtc, lt: endUtc },
      },
    }),
  ]);

  let cashSalesTotal = new Prisma.Decimal(0);
  let creditPaymentsCollected = new Prisma.Decimal(0);
  let voidedTicketsTotal = new Prisma.Decimal(0);
  let prizesPaidTotal = new Prisma.Decimal(0);
  let movementCommissions = new Prisma.Decimal(0);
  let injectionsTotal = new Prisma.Decimal(0);
  let withdrawalsTotal = new Prisma.Decimal(0);
  let adjustmentsNetTotal = new Prisma.Decimal(0);
  let totalSignedDelta = new Prisma.Decimal(0);

  for (const m of movements) {
    totalSignedDelta = totalSignedDelta.plus(m.signedDelta);

    switch (m.type) {
      case CapitalMovementType.TICKET_SALE:
        cashSalesTotal = cashSalesTotal.plus(m.amount);
        break;
      case CapitalMovementType.CREDIT_PAYMENT:
        creditPaymentsCollected = creditPaymentsCollected.plus(m.amount);
        break;
      case CapitalMovementType.TICKET_VOID:
        voidedTicketsTotal = voidedTicketsTotal.plus(m.amount);
        break;
      case CapitalMovementType.PRIZE_PAYOUT:
        prizesPaidTotal = prizesPaidTotal.plus(m.amount);
        break;
      case CapitalMovementType.COMMISSION:
        movementCommissions = movementCommissions.plus(m.amount);
        break;
      case CapitalMovementType.INITIAL_CAPITAL:
      case CapitalMovementType.INJECTION:
        injectionsTotal = injectionsTotal.plus(m.amount);
        break;
      case CapitalMovementType.WITHDRAWAL:
        withdrawalsTotal = withdrawalsTotal.plus(m.amount);
        break;
      case CapitalMovementType.ADJUSTMENT:
        adjustmentsNetTotal = adjustmentsNetTotal.plus(m.signedDelta);
        break;
      default:
        break;
    }
  }

  const creditSalesTotal = creditTicketsAgg._sum.totalAmount ?? new Prisma.Decimal(0);
  const ticketCommissions = allValidTicketsAgg._sum.commissionAmount ?? new Prisma.Decimal(0);
  const commissionsTotal = movementCommissions.gt(0) ? movementCommissions : ticketCommissions;
  const totalSales = cashSalesTotal.plus(creditSalesTotal);

  let openingCapital: Prisma.Decimal;
  if (previousClose) {
    openingCapital = previousClose.closingCapital;
  } else if (movements.length > 0) {
    openingCapital = movements[0].balanceBefore;
  } else {
    openingCapital = bancaCurrentCapital;
  }

  const expectedClosingCapital = openingCapital.plus(totalSignedDelta);
  const netProfit = totalSales
    .minus(voidedTicketsTotal)
    .minus(prizesPaidTotal)
    .minus(commissionsTotal);

  return {
    closeDateStr,
    businessDate,
    openingCapital,
    cashSalesTotal,
    creditSalesTotal,
    totalSales,
    creditPaymentsCollected,
    voidedTicketsTotal,
    prizesPaidTotal,
    commissionsTotal,
    injectionsTotal,
    withdrawalsTotal,
    adjustmentsNetTotal,
    netProfit,
    expectedClosingCapital,
    ticketsCount: allValidTicketsAgg._count.id,
    winningTicketsPaidCount: paidWinningCount,
    movementsCount: movements.length,
    existingClose: existingClose && !existingClose.deletedAt ? existingClose : null,
  };
}

export class CapitalService {
  async listMovements(
    user: AuthenticatedUser,
    bancaId: string,
    query: ListCapitalMovementsQuery,
  ) {
    const banca = await assertBancaAccess(user, bancaId);

    const businessDateFilter: Prisma.DateTimeFilter | undefined = query.businessDate
      ? { equals: toBusinessDateUtc(query.businessDate) }
      : query.fromDate || query.toDate
        ? {
            ...(query.fromDate ? { gte: toBusinessDateUtc(query.fromDate) } : {}),
            ...(query.toDate ? { lte: toBusinessDateUtc(query.toDate) } : {}),
          }
        : undefined;

    const where: Prisma.CapitalMovementWhereInput = {
      bancaId,
      organizationId: banca.organizationId,
      ...(query.type ? { type: query.type } : {}),
      ...(query.direction ? { direction: query.direction } : {}),
      ...(businessDateFilter ? { businessDate: businessDateFilter } : {}),
      ...(query.dailyCashCloseId ? { dailyCashCloseId: query.dailyCashCloseId } : {}),
    };

    const skip = (query.page - 1) * query.limit;

    const [totalItems, movements] = await Promise.all([
      prisma.capitalMovement.count({ where }),
      prisma.capitalMovement.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
        include: {
          createdByUser: {
            select: { id: true, fullName: true, email: true },
          },
        },
      }),
    ]);

    return {
      data: {
        bancaId,
        currentCapital: banca.currentCapital.toFixed(2),
        movements: movements.map((m) => ({
          ...serializeMovement(m),
          createdByUser: m.createdByUser,
        })),
      },
      meta: buildPaginationMeta(query.page, query.limit, totalItems),
    };
  }

  async createMovement(
    bancaId: string,
    input: CreateCapitalMovementInput,
    actor: RequestActor,
  ) {
    const banca = await assertBancaAccess(actor.user, bancaId);

    if (input.idempotencyKey) {
      const existing = await prisma.capitalMovement.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
      if (existing) {
        return {
          duplicate: true,
          movement: serializeMovement(existing),
          bancaCurrentCapital: banca.currentCapital.toFixed(2),
        };
      }
    }

    const direction: MovementDirection =
      input.type === CapitalMovementType.WITHDRAWAL
        ? MovementDirection.DEBIT
        : input.type === CapitalMovementType.ADJUSTMENT
          ? input.direction!
          : MovementDirection.CREDIT;

    const amountDec = new Prisma.Decimal(input.amount);
    const signedDelta =
      direction === MovementDirection.CREDIT ? amountDec : amountDec.negated();
    const businessDate = toBusinessDateUtc(input.businessDate ?? getTodayDateStringRD());

    const result = await prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<LockedBancaRow[]>`
          SELECT id, "currentCapital", "initialCapital", "allowNegativeCapital"
          FROM bancas
          WHERE id = ${bancaId}
            AND "organizationId" = ${banca.organizationId}
            AND "deletedAt" IS NULL
          FOR UPDATE
        `;

        const locked = rows[0];
        if (!locked) {
          throw new NotFoundError('Banca no encontrada.');
        }

        const balanceBefore = new Prisma.Decimal(locked.currentCapital.toString());
        const currentInitial = new Prisma.Decimal(locked.initialCapital.toString());
        const balanceAfter = balanceBefore.plus(signedDelta);

        if (
          direction === MovementDirection.DEBIT &&
          !locked.allowNegativeCapital &&
          balanceAfter.lt(0)
        ) {
          const shortfall = balanceAfter.abs();
          throw new ConflictError(
            'Capital insuficiente en la banca para realizar este retiro o ajuste.',
            {
              code: 'INSUFFICIENT_CAPITAL',
              details: {
                bancaId,
                currentCapital: balanceBefore.toFixed(2),
                requiredAmount: amountDec.toFixed(2),
                shortfall: shortfall.toFixed(2),
              },
            },
          );
        }

        const shouldSetInitial =
          input.type === CapitalMovementType.INITIAL_CAPITAL && currentInitial.eq(0);

        await tx.banca.update({
          where: { id: bancaId },
          data: {
            currentCapital: balanceAfter,
            ...(shouldSetInitial ? { initialCapital: amountDec } : {}),
          },
        });

        const movement = await tx.capitalMovement.create({
          data: {
            organizationId: banca.organizationId,
            bancaId,
            type: input.type,
            direction,
            amount: amountDec,
            signedDelta,
            balanceBefore,
            balanceAfter,
            referenceType: CapitalReferenceType.MANUAL,
            idempotencyKey: input.idempotencyKey ?? null,
            businessDate,
            description: input.description ?? null,
            createdByUserId: actor.user.id,
          },
        });

        await tx.auditLog.create({
          data: {
            organizationId: banca.organizationId,
            userId: actor.user.id,
            action: 'CAPITAL_MOVEMENT',
            entity: 'CapitalMovement',
            entityId: movement.id,
            newValues: {
              bancaId,
              type: movement.type,
              direction: movement.direction,
              amount: amountDec.toFixed(2),
              balanceBefore: balanceBefore.toFixed(2),
              balanceAfter: balanceAfter.toFixed(2),
            },
            ipAddress: actor.ipAddress,
            userAgent: actor.userAgent,
          },
        });

        return {
          duplicate: false,
          movement: serializeMovement(movement),
          bancaCurrentCapital: balanceAfter.toFixed(2),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 },
    );

    return result;
  }

  async previewCashClose(
    user: AuthenticatedUser,
    bancaId: string,
    query: CashClosePreviewQuery,
  ) {
    const banca = await assertBancaAccess(user, bancaId);
    const closeDateStr = query.date ?? getTodayDateStringRD();

    const metrics = await computeCashCloseMetrics(
      prisma,
      bancaId,
      banca.currentCapital,
      closeDateStr,
    );

    return {
      bancaId,
      closeDate: metrics.closeDateStr,
      currentCapital: banca.currentCapital.toFixed(2),
      openingCapital: metrics.openingCapital.toFixed(2),
      cashSalesTotal: metrics.cashSalesTotal.toFixed(2),
      creditSalesTotal: metrics.creditSalesTotal.toFixed(2),
      totalSales: metrics.totalSales.toFixed(2),
      creditPaymentsCollected: metrics.creditPaymentsCollected.toFixed(2),
      voidedTicketsTotal: metrics.voidedTicketsTotal.toFixed(2),
      prizesPaidTotal: metrics.prizesPaidTotal.toFixed(2),
      commissionsTotal: metrics.commissionsTotal.toFixed(2),
      injectionsTotal: metrics.injectionsTotal.toFixed(2),
      withdrawalsTotal: metrics.withdrawalsTotal.toFixed(2),
      adjustmentsNetTotal: metrics.adjustmentsNetTotal.toFixed(2),
      netProfit: metrics.netProfit.toFixed(2),
      expectedClosingCapital: metrics.expectedClosingCapital.toFixed(2),
      ticketsCount: metrics.ticketsCount,
      winningTicketsPaidCount: metrics.winningTicketsPaidCount,
      movementsCount: metrics.movementsCount,
      existingClose: metrics.existingClose ? serializeCashClose(metrics.existingClose) : null,
    };
  }

  async createCashClose(
    bancaId: string,
    input: CreateCashCloseInput,
    actor: RequestActor,
  ) {
    const banca = await assertBancaAccess(actor.user, bancaId);
    const closeDateStr = input.closeDate ?? getTodayDateStringRD();
    const now = new Date();

    const { close, linkedMovementsCount } = await prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<LockedBancaRow[]>`
          SELECT id, "currentCapital", "initialCapital", "allowNegativeCapital"
          FROM bancas
          WHERE id = ${bancaId}
            AND "organizationId" = ${banca.organizationId}
            AND "deletedAt" IS NULL
          FOR UPDATE
        `;

        const locked = rows[0];
        if (!locked) {
          throw new NotFoundError('Banca no encontrada.');
        }

        const currentCapitalDec = new Prisma.Decimal(locked.currentCapital.toString());
        const metrics = await computeCashCloseMetrics(
          tx,
          bancaId,
          currentCapitalDec,
          closeDateStr,
        );

        if (metrics.existingClose && metrics.existingClose.status === CashCloseStatus.CLOSED) {
          throw new ConflictError(
            `El cierre diario para la fecha ${closeDateStr} ya se encuentra cerrado.`,
            {
              details: {
                dailyCashCloseId: metrics.existingClose.id,
                closeDate: closeDateStr,
                status: metrics.existingClose.status,
              },
            },
          );
        }

        const countedCashDec =
          input.countedCashAmount != null ? new Prisma.Decimal(input.countedCashAmount) : null;
        const cashVarianceDec =
          countedCashDec != null
            ? countedCashDec.minus(metrics.expectedClosingCapital)
            : null;
        const closingCapitalDec = metrics.expectedClosingCapital;

        const closeData = {
          status: CashCloseStatus.CLOSED,
          openingCapital: metrics.openingCapital,
          cashSalesTotal: metrics.cashSalesTotal,
          creditSalesTotal: metrics.creditSalesTotal,
          totalSales: metrics.totalSales,
          creditPaymentsCollected: metrics.creditPaymentsCollected,
          voidedTicketsTotal: metrics.voidedTicketsTotal,
          prizesPaidTotal: metrics.prizesPaidTotal,
          commissionsTotal: metrics.commissionsTotal,
          injectionsTotal: metrics.injectionsTotal,
          withdrawalsTotal: metrics.withdrawalsTotal,
          adjustmentsNetTotal: metrics.adjustmentsNetTotal,
          netProfit: metrics.netProfit,
          expectedClosingCapital: metrics.expectedClosingCapital,
          countedCashAmount: countedCashDec,
          cashVariance: cashVarianceDec,
          closingCapital: closingCapitalDec,
          ticketsCount: metrics.ticketsCount,
          winningTicketsPaidCount: metrics.winningTicketsPaidCount,
          notes: input.notes ?? null,
          closedByUserId: actor.user.id,
          closedAt: now,
          deletedAt: null,
          deletedBy: null,
        };

        const savedClose = await tx.dailyCashClose.upsert({
          where: {
            bancaId_closeDate: {
              bancaId,
              closeDate: metrics.businessDate,
            },
          },
          create: {
            organizationId: banca.organizationId,
            bancaId,
            closeDate: metrics.businessDate,
            ...closeData,
          },
          update: closeData,
        });

        const linked = await tx.capitalMovement.updateMany({
          where: {
            bancaId,
            businessDate: metrics.businessDate,
            dailyCashCloseId: null,
          },
          data: {
            dailyCashCloseId: savedClose.id,
          },
        });

        await tx.auditLog.create({
          data: {
            organizationId: banca.organizationId,
            userId: actor.user.id,
            action: 'CASH_CLOSE_CLOSED',
            entity: 'DailyCashClose',
            entityId: savedClose.id,
            newValues: {
              bancaId,
              closeDate: closeDateStr,
              closingCapital: closingCapitalDec.toFixed(2),
              countedCashAmount: countedCashDec?.toFixed(2) ?? null,
              cashVariance: cashVarianceDec?.toFixed(2) ?? null,
              linkedMovementsCount: linked.count,
            },
            ipAddress: actor.ipAddress,
            userAgent: actor.userAgent,
          },
        });

        return { close: savedClose, linkedMovementsCount: linked.count };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 },
    );

    const serialized = serializeCashClose(close);

    emitToBanca(bancaId, 'cash_close:updated', {
      dailyCashCloseId: close.id,
      closeDate: closeDateStr,
      status: close.status,
      closingCapital: serialized.closingCapital,
      cashVariance: serialized.cashVariance,
    });

    return {
      cashClose: serialized,
      linkedMovementsCount,
    };
  }

  async reopenCashClose(
    bancaId: string,
    closeId: string,
    input: ReopenCashCloseInput,
    actor: RequestActor,
  ) {
    const banca = await assertBancaAccess(actor.user, bancaId);

    const existing = await prisma.dailyCashClose.findFirst({
      where: {
        id: closeId,
        bancaId,
        organizationId: banca.organizationId,
        deletedAt: null,
      },
    });

    if (!existing) {
      throw new NotFoundError('Cierre diario no encontrado.');
    }

    if (existing.status !== CashCloseStatus.CLOSED) {
      throw new ConflictError(`El cierre diario no está cerrado (estado actual: ${existing.status}).`);
    }

    const updated = await prisma.$transaction(async (tx) => {
      const reopened = await tx.dailyCashClose.update({
        where: { id: closeId },
        data: {
          status: CashCloseStatus.REOPENED,
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: banca.organizationId,
          userId: actor.user.id,
          action: 'CASH_CLOSE_REOPENED',
          entity: 'DailyCashClose',
          entityId: closeId,
          previousValues: {
            status: existing.status,
            closedAt: existing.closedAt,
            closingCapital: existing.closingCapital.toFixed(2),
          },
          newValues: {
            status: reopened.status,
          },
          metadata: input.reason ? { reason: input.reason } : undefined,
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });

      return reopened;
    });

    const serialized = serializeCashClose(updated);
    const closeDateStr = updated.closeDate.toISOString().slice(0, 10);

    emitToBanca(bancaId, 'cash_close:updated', {
      dailyCashCloseId: updated.id,
      closeDate: closeDateStr,
      status: updated.status,
      closingCapital: serialized.closingCapital,
      cashVariance: serialized.cashVariance,
    });

    return serialized;
  }
}

export const capitalService = new CapitalService();
