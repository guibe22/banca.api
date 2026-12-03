import crypto from 'node:crypto';
import {
  BetLimitScope,
  BetType,
  CapitalMovementType,
  CapitalReferenceType,
  CreditPrizeOffsetPolicy,
  MovementDirection,
  PaymentType,
  Prisma,
  TicketItemStatus,
  TicketStatus,
} from '@prisma/client';
import { prisma } from '../../config/database.js';
import { env } from '../../config/env.js';
import { emitToBanca, emitToOrg } from '../../config/socket.js';
import { FULL_ACCESS_ROLES } from '../../shared/constants/permissions.constants.js';
import {
  AppError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnprocessableEntityError,
} from '../../shared/errors/custom.error.js';
import type { AuthenticatedUser } from '../../shared/types/express.js';
import { resolvePayoutConfig } from '../../workers/results-worker.js';
import {
  getAstBusinessDate,
  getAstDateString,
  isDrawOpenForSale,
  parseDateOnlyUtc,
} from '../../workers/time-utils.js';
import { claimTicket, type CreditOffsetChoice } from './claim-ticket.service.js';
import {
  assertBall,
  buildNormalizedNumberKey,
  computePotentialMaxPayout,
  serializePayoutSnapshot,
  signTicketQr,
  verifyTicketQr,
} from './ticket-evaluator.js';
import type {
  CreateTicketInput,
  ListTicketsQuery,
  ValidateTicketInput,
} from './tickets.schema.js';

/** Alfabeto sin caracteres ambiguos (sin 0, O, 1, I, L). */
const TICKET_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const ZERO = new Prisma.Decimal(0);
const dec = (v: Prisma.Decimal.Value): Prisma.Decimal => new Prisma.Decimal(v);

export function generateTicketCode(prefix = 'BNK'): string {
  const bytes = crypto.randomBytes(8);
  const chars = Array.from(bytes, (b) => TICKET_CODE_ALPHABET[b % TICKET_CODE_ALPHABET.length]);
  return `${prefix}-${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}`;
}

async function resolveAuthorizedBancaIds(user: AuthenticatedUser): Promise<string[]> {
  if (!user.organizationId) return [];
  if (FULL_ACCESS_ROLES.has(user.role)) {
    const rows = await prisma.banca.findMany({
      where: { organizationId: user.organizationId, deletedAt: null },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  const assignments = await prisma.userBanca.findMany({
    where: {
      userId: user.id,
      deletedAt: null,
      banca: { organizationId: user.organizationId, deletedAt: null },
    },
    select: { bancaId: true },
  });
  const set = new Set<string>(assignments.map((a) => a.bancaId));
  if (user.defaultBancaId) set.add(user.defaultBancaId);
  return Array.from(set);
}

async function assertBancaAccess(user: AuthenticatedUser, bancaId: string): Promise<void> {
  if (!user.organizationId) {
    throw new ForbiddenError('Contexto de organización requerido.');
  }
  const authorized = await resolveAuthorizedBancaIds(user);
  if (!authorized.includes(bancaId)) {
    throw new ForbiddenError('No tienes acceso operativo a la banca indicada.', {
      details: { bancaId },
    });
  }
}

function assertBetTypeSupported(
  draw: {
    id: string;
    slug: string;
    supportsQuiniela: boolean;
    supportsPale: boolean;
    supportsTripleta: boolean;
    supportsSuperPale: boolean;
  },
  betType: BetType,
): void {
  const supported =
    (betType === BetType.QUINIELA && draw.supportsQuiniela) ||
    (betType === BetType.PALE && draw.supportsPale) ||
    (betType === BetType.TRIPLETA && draw.supportsTripleta) ||
    (betType === BetType.SUPER_PALE && draw.supportsSuperPale);

  if (!supported) {
    throw new UnprocessableEntityError(
      `El sorteo ${draw.slug} no admite la modalidad ${betType}.`,
      { details: { drawId: draw.id, drawSlug: draw.slug, betType } },
    );
  }
}

interface LimitAlertPayload {
  bancaId: string;
  drawId: string;
  betType: BetType | null;
  normalizedKey: string | null;
  currentExposure: string;
  maxExposure: string;
  percentUsed: number;
}

export class TicketsService {
  /**
   * Emite un ticket de forma atómica e idempotente por `(organizationId, clientLocalId)`:
   * - Valida cierre DST-safe contra `LotteryDraw` (y ausencia de resultado publicado).
   * - Serializa exposición con `pg_advisory_xact_lock` y valida `BetLimitConfig`.
   * - Congela `payoutSnapshot` (jerarquía `DRAW -> COMPANY -> DEFAULT`).
   * - Genera `ticketCode` sin `0/O/1/I/L`, `barcodeValue` y firma QR HMAC-SHA256.
   * - Asienta `CapitalMovement` (`TICKET_SALE`) si es `CASH` o incrementa deuda `Customer` si es `CREDIT`.
   */
  async createTicket(
    user: AuthenticatedUser,
    input: CreateTicketInput,
    opts: { deviceId?: string; isOfflineSync?: boolean } = {},
  ) {
    const organizationId = user.organizationId;
    if (!organizationId) {
      throw new ForbiddenError('Operación permitida solo para cuentas de organización.');
    }

    await assertBancaAccess(user, input.bancaId);

    // 1. Idempotencia estricta por (organizationId, clientLocalId)
    const existing = await prisma.ticket.findUnique({
      where: { organizationId_clientLocalId: { organizationId, clientLocalId: input.clientLocalId } },
      include: {
        items: { include: { draw: true, secondaryDraw: true } },
        customer: { select: { id: true, name: true, phone: true, currentBalance: true } },
      },
    });
    if (existing) {
      return { ticket: existing, idempotentHit: true };
    }

    const now = new Date();
    const defaultDateStr = getAstDateString(now);

    // 2. Cargar sorteos referenciados
    const drawIdSet = new Set<string>();
    for (const item of input.items) {
      drawIdSet.add(item.drawId);
      if (item.secondaryDrawId) drawIdSet.add(item.secondaryDrawId);
    }

    const draws = await prisma.lotteryDraw.findMany({
      where: { id: { in: Array.from(drawIdSet) }, isActive: true, deletedAt: null },
    });
    const drawMap = new Map(draws.map((d) => [d.id, d]));

    // 3. Normalizar ítems y validar horarios de cierre DST-safe antes de entrar a locks
    const preparedItems = input.items.map((item) => {
      const draw = drawMap.get(item.drawId);
      if (!draw) {
        throw new NotFoundError('Sorteo no encontrado o inactivo.', {
          details: { drawId: item.drawId },
        });
      }
      assertBetTypeSupported(draw, item.betType);

      const drawDateStr = item.drawDate ?? defaultDateStr;
      const drawDate = parseDateOnlyUtc(drawDateStr);

      const primaryWindow = isDrawOpenForSale(draw, drawDateStr, now);
      if (!primaryWindow.open) {
        throw new ConflictError(`El sorteo ${draw.name} ya cerró para la fecha ${drawDateStr}.`, {
          code: 'DRAW_CLOSED',
          details: {
            drawId: draw.id,
            drawSlug: draw.slug,
            drawDate: drawDateStr,
            closedAt: primaryWindow.closeUtc.toISOString(),
            cutoffMinutes: draw.cutoffMinutesBeforeDraw,
          },
        });
      }

      if (input.clientCreatedAt) {
        const clientTime = new Date(input.clientCreatedAt);
        if (clientTime.getTime() >= primaryWindow.closeUtc.getTime()) {
          throw new ConflictError(`El ticket fue emitido después del cierre de ${draw.name}.`, {
            code: 'DRAW_CLOSED',
            details: {
              drawId: draw.id,
              drawSlug: draw.slug,
              drawDate: drawDateStr,
              closedAt: primaryWindow.closeUtc.toISOString(),
              cutoffMinutes: draw.cutoffMinutesBeforeDraw,
            },
          });
        }
      }

      let secondaryDraw: (typeof draws)[number] | null = null;
      if (item.betType === BetType.SUPER_PALE) {
        if (!item.secondaryDrawId) {
          throw new BadRequestError('SUPER_PALE requiere un segundo sorteo.');
        }
        secondaryDraw = drawMap.get(item.secondaryDrawId) ?? null;
        if (!secondaryDraw) {
          throw new NotFoundError('Segundo sorteo para Super Palé no encontrado o inactivo.', {
            details: { secondaryDrawId: item.secondaryDrawId },
          });
        }
        assertBetTypeSupported(secondaryDraw, BetType.SUPER_PALE);
        const secondaryWindow = isDrawOpenForSale(secondaryDraw, drawDateStr, now);
        if (!secondaryWindow.open) {
          throw new ConflictError(
            `El sorteo secundario ${secondaryDraw.name} ya cerró para la fecha ${drawDateStr}.`,
            {
              code: 'DRAW_CLOSED',
              details: {
                drawId: secondaryDraw.id,
                drawSlug: secondaryDraw.slug,
                drawDate: drawDateStr,
                closedAt: secondaryWindow.closeUtc.toISOString(),
                cutoffMinutes: secondaryDraw.cutoffMinutesBeforeDraw,
              },
            },
          );
        }
      }

      const validatedNumbers = item.numbers.map(assertBall);
      const normalizedKey = buildNormalizedNumberKey(item.betType, validatedNumbers);
      const betAmount = dec(item.betAmount).toDecimalPlaces(2);

      return {
        draw,
        secondaryDraw,
        drawDateStr,
        drawDate,
        betType: item.betType,
        numbers: validatedNumbers,
        normalizedKey,
        betAmount,
      };
    });

    // Verificar que ningún sorteo/fecha tenga ya resultado publicado (protección adicional)
    for (const pi of preparedItems) {
      const publishedResult = await prisma.drawResult.findUnique({
        where: { drawId_drawDate: { drawId: pi.draw.id, drawDate: pi.drawDate } },
        select: { id: true, status: true },
      });
      if (publishedResult) {
        throw new ConflictError(`El sorteo ${pi.draw.name} ya publicó resultados.`, {
          code: 'DRAW_CLOSED',
          details: { drawId: pi.draw.id, drawSlug: pi.draw.slug, drawDate: pi.drawDateStr },
        });
      }
    }

    const limitAlerts: LimitAlertPayload[] = [];

    const createdTicket = await prisma.$transaction(
      async (tx) => {
        // Re-check idempotency inside transaction
        const insideExisting = await tx.ticket.findUnique({
          where: { organizationId_clientLocalId: { organizationId, clientLocalId: input.clientLocalId } },
          include: {
            items: { include: { draw: true, secondaryDraw: true } },
            customer: { select: { id: true, name: true, phone: true, currentBalance: true } },
          },
        });
        if (insideExisting) {
          return { ticket: insideExisting, idempotentHit: true };
        }

        // Lock Banca
        await tx.$queryRaw`SELECT "id" FROM "bancas" WHERE "id" = ${input.bancaId} FOR UPDATE`;
        const banca = await tx.banca.findFirst({
          where: { id: input.bancaId, organizationId, isActive: true, deletedAt: null },
        });
        if (!banca) {
          throw new NotFoundError('Banca no encontrada o inactiva.');
        }

        // Advisory locks ordenados para serializar validación de exposición por (banca, sorteo, fecha)
        const lockKeys = Array.from(
          new Set(preparedItems.map((pi) => `EXPOSURE:${banca.id}:${pi.draw.id}:${pi.drawDateStr}`)),
        ).sort();
        for (const key of lockKeys) {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
        }

        // Congelar payoutSnapshot por cada jugada (DRAW -> COMPANY -> DEFAULT)
        const snapshotCache = new Map<string, Awaited<ReturnType<typeof resolvePayoutConfig>>>();
        const itemsWithSnapshot = [];
        for (const pi of preparedItems) {
          let snapshot = snapshotCache.get(pi.draw.id);
          if (!snapshot) {
            snapshot = await resolvePayoutConfig(tx, banca.id, pi.draw.id, pi.draw.companyId);
            snapshotCache.set(pi.draw.id, snapshot);
          }
          const potentialMaxPayout = computePotentialMaxPayout(pi.betType, pi.betAmount, snapshot);
          itemsWithSnapshot.push({
            ...pi,
            payoutSnapshot: serializePayoutSnapshot(snapshot),
            potentialMaxPayout,
          });
        }

        // Validar topes de riesgo (BetLimitConfig) si están habilitados en la banca
        if (banca.limitsEnabled) {
          const allDrawIds = Array.from(new Set(itemsWithSnapshot.map((i) => i.draw.id)));
          const allDrawDates = Array.from(
            new Map(itemsWithSnapshot.map((i) => [i.drawDateStr, i.drawDate])).values(),
          );

          const rules = await tx.betLimitConfig.findMany({
            where: {
              bancaId: banca.id,
              isActive: true,
              deletedAt: null,
              AND: [
                { OR: [{ drawId: null }, { drawId: { in: allDrawIds } }] },
                { OR: [{ effectiveDate: null }, { effectiveDate: { in: allDrawDates } }] },
              ],
            },
          });

          if (rules.length > 0) {
            // Acumuladores en memoria para ítems nuevos dentro de este mismo ticket
            const batchByGlobal = new Map<string, { bet: Prisma.Decimal; payout: Prisma.Decimal }>();
            const batchByType = new Map<string, { bet: Prisma.Decimal; payout: Prisma.Decimal }>();
            const batchByNumber = new Map<string, { bet: Prisma.Decimal; payout: Prisma.Decimal }>();

            for (const item of itemsWithSnapshot) {
              const gKey = `${item.draw.id}|${item.drawDateStr}`;
              const tKey = `${item.draw.id}|${item.drawDateStr}|${item.betType}`;
              const nKey = `${item.draw.id}|${item.drawDateStr}|${item.betType}|${item.normalizedKey}`;

              const matchingRules = rules.filter((r) => {
                if (r.drawId && r.drawId !== item.draw.id) return false;
                if (r.effectiveDate && r.effectiveDate.toISOString().slice(0, 10) !== item.drawDateStr) {
                  return false;
                }
                if (r.scope === BetLimitScope.GLOBAL_DRAW) return true;
                if (r.scope === BetLimitScope.BET_TYPE_DEFAULT) return r.betType === item.betType;
                if (r.scope === BetLimitScope.NUMBER_CAP || r.scope === BetLimitScope.NUMBER_BLOCK) {
                  return (
                    (!r.betType || r.betType === item.betType) &&
                    r.targetNumber === item.normalizedKey
                  );
                }
                return false;
              });

              for (const rule of matchingRules) {
                if (rule.scope === BetLimitScope.NUMBER_BLOCK || rule.isBlocked) {
                  throw new UnprocessableEntityError(
                    `El número ${item.normalizedKey} (${item.betType}) está bloqueado para ${item.draw.name}.`,
                    {
                      code: 'BET_LIMIT_EXCEEDED',
                      details: {
                        drawId: item.draw.id,
                        betType: item.betType,
                        normalizedKey: item.normalizedKey,
                        remainingAmount: '0.00',
                        isBlocked: true,
                      },
                    },
                  );
                }

                if (rule.maxBetPerTicket !== null) {
                  const maxPerTicket = dec(rule.maxBetPerTicket);
                  if (item.betAmount.gt(maxPerTicket)) {
                    throw new UnprocessableEntityError(
                      `El monto apostado excede el máximo por ticket (${maxPerTicket.toFixed(2)}).`,
                      {
                        code: 'BET_LIMIT_EXCEEDED',
                        details: {
                          drawId: item.draw.id,
                          betType: item.betType,
                          normalizedKey: item.normalizedKey,
                          remainingAmount: maxPerTicket.toFixed(2),
                          isBlocked: false,
                        },
                      },
                    );
                  }
                }

                if (rule.maxTotalBetPerDraw !== null || rule.maxPayoutExposurePerDraw !== null) {
                  const whereAgg: Prisma.TicketItemWhereInput = {
                    bancaId: banca.id,
                    drawId: item.draw.id,
                    drawDate: item.drawDate,
                    status: { not: TicketItemStatus.VOID },
                    ticket: { status: { not: TicketStatus.CANCELLED }, deletedAt: null },
                    ...(rule.scope !== BetLimitScope.GLOBAL_DRAW ? { betType: item.betType } : {}),
                    ...(rule.scope === BetLimitScope.NUMBER_CAP
                      ? { normalizedKey: item.normalizedKey }
                      : {}),
                  };

                  const agg = await tx.ticketItem.aggregate({
                    where: whereAgg,
                    _sum: { betAmount: true, potentialMaxPayout: true },
                  });

                  const accMap =
                    rule.scope === BetLimitScope.GLOBAL_DRAW
                      ? batchByGlobal
                      : rule.scope === BetLimitScope.BET_TYPE_DEFAULT
                        ? batchByType
                        : batchByNumber;
                  const accKey =
                    rule.scope === BetLimitScope.GLOBAL_DRAW
                      ? gKey
                      : rule.scope === BetLimitScope.BET_TYPE_DEFAULT
                        ? tKey
                        : nKey;
                  const prevInTicket = accMap.get(accKey) ?? { bet: ZERO, payout: ZERO };

                  const existingBet = dec(agg._sum.betAmount ?? 0).add(prevInTicket.bet);
                  const existingPayout = dec(agg._sum.potentialMaxPayout ?? 0).add(prevInTicket.payout);

                  const nextBet = existingBet.add(item.betAmount);
                  const nextPayout = existingPayout.add(item.potentialMaxPayout);

                  if (rule.maxTotalBetPerDraw !== null) {
                    const cap = dec(rule.maxTotalBetPerDraw);
                    if (nextBet.gt(cap)) {
                      const remaining = Prisma.Decimal.max(ZERO, cap.sub(existingBet)).toDecimalPlaces(2);
                      throw new UnprocessableEntityError(
                        `Tope de venta alcanzado para ${item.draw.name} (${item.betType} ${item.normalizedKey}).`,
                        {
                          code: 'BET_LIMIT_EXCEEDED',
                          details: {
                            drawId: item.draw.id,
                            betType: item.betType,
                            normalizedKey: item.normalizedKey,
                            remainingAmount: remaining.toFixed(2),
                            isBlocked: false,
                          },
                        },
                      );
                    }
                    const pct = cap.gt(ZERO) ? nextBet.div(cap).mul(100).toNumber() : 0;
                    if (pct >= 80) {
                      limitAlerts.push({
                        bancaId: banca.id,
                        drawId: item.draw.id,
                        betType: rule.betType,
                        normalizedKey: rule.targetNumber,
                        currentExposure: nextBet.toFixed(2),
                        maxExposure: cap.toFixed(2),
                        percentUsed: Math.round(pct * 100) / 100,
                      });
                    }
                  }

                  if (rule.maxPayoutExposurePerDraw !== null) {
                    const cap = dec(rule.maxPayoutExposurePerDraw);
                    if (nextPayout.gt(cap)) {
                      const remaining = Prisma.Decimal.max(ZERO, cap.sub(existingPayout)).toDecimalPlaces(2);
                      throw new UnprocessableEntityError(
                        `Tope de exposición de premio alcanzado para ${item.draw.name}.`,
                        {
                          code: 'BET_LIMIT_EXCEEDED',
                          details: {
                            drawId: item.draw.id,
                            betType: item.betType,
                            normalizedKey: item.normalizedKey,
                            remainingAmount: remaining.toFixed(2),
                            isBlocked: false,
                          },
                        },
                      );
                    }
                    const pct = cap.gt(ZERO) ? nextPayout.div(cap).mul(100).toNumber() : 0;
                    if (pct >= 80) {
                      limitAlerts.push({
                        bancaId: banca.id,
                        drawId: item.draw.id,
                        betType: rule.betType,
                        normalizedKey: rule.targetNumber,
                        currentExposure: nextPayout.toFixed(2),
                        maxExposure: cap.toFixed(2),
                        percentUsed: Math.round(pct * 100) / 100,
                      });
                    }
                  }
                }
              }

              // Actualizar acumuladores del ticket actual
              const addToMap = (
                m: Map<string, { bet: Prisma.Decimal; payout: Prisma.Decimal }>,
                k: string,
              ) => {
                const cur = m.get(k) ?? { bet: ZERO, payout: ZERO };
                m.set(k, {
                  bet: cur.bet.add(item.betAmount),
                  payout: cur.payout.add(item.potentialMaxPayout),
                });
              };
              addToMap(batchByGlobal, gKey);
              addToMap(batchByType, tKey);
              addToMap(batchByNumber, nKey);
            }
          }
        }

        const totalAmount = itemsWithSnapshot
          .reduce((acc, i) => acc.add(i.betAmount), ZERO)
          .toDecimalPlaces(2);
        const commissionAmount = totalAmount
          .mul(dec(banca.commissionRate))
          .div(100)
          .toDecimalPlaces(2);

        // Si es venta a crédito (fiado), lock y validación del cliente
        if (input.paymentType === PaymentType.CREDIT) {
          if (!input.customerId) {
            throw new BadRequestError('Los tickets a crédito requieren seleccionar un cliente.');
          }
          await tx.$queryRaw`SELECT "id" FROM "customers" WHERE "id" = ${input.customerId} FOR UPDATE`;
          const customer = await tx.customer.findFirst({
            where: { id: input.customerId, organizationId, isActive: true, deletedAt: null },
          });
          if (!customer) {
            throw new NotFoundError('Cliente no encontrado o inactivo.');
          }
          const currentBalance = dec(customer.currentBalance);
          const nextBalance = currentBalance.add(totalAmount).toDecimalPlaces(2);
          if (customer.creditLimit !== null && nextBalance.gt(dec(customer.creditLimit))) {
            throw new UnprocessableEntityError('El cliente excede su límite de crédito permitido.', {
              code: 'BET_LIMIT_EXCEEDED',
              details: {
                customerId: customer.id,
                currentBalance: currentBalance.toFixed(2),
                creditLimit: dec(customer.creditLimit).toFixed(2),
                remainingAmount: Prisma.Decimal.max(
                  ZERO,
                  dec(customer.creditLimit).sub(currentBalance),
                ).toFixed(2),
                isBlocked: false,
              },
            });
          }
          await tx.customer.update({
            where: { id: customer.id },
            data: { currentBalance: nextBalance },
          });
        }

        // Generar código único sin caracteres ambiguos + QR firmado
        const ticketCode = generateTicketCode(banca.code.replace(/[^2-9A-HJ-NP-Z]/gi, '').slice(0, 4).toUpperCase() || 'BNK');
        const totalCents = Math.round(totalAmount.toNumber() * 100);
        const epochSec = Math.floor(now.getTime() / 1000);
        const { qrPayload, qrSignature } = signTicketQr(
          ticketCode,
          totalCents,
          epochSec,
          env.TICKET_QR_SECRET,
        );
        const expiresAt = new Date(now.getTime() + (banca.ticketExpirationDays ?? 90) * 86_400_000);

        const ticket = await tx.ticket.create({
          data: {
            organizationId,
            bancaId: banca.id,
            sellerId: user.id,
            customerId: input.customerId ?? null,
            deviceId: opts.deviceId ?? user.deviceId ?? null,
            ticketCode,
            barcodeValue: ticketCode,
            qrPayload,
            qrSignature,
            status: TicketStatus.PENDING,
            paymentType: input.paymentType,
            currency: banca.currency,
            totalAmount,
            commissionAmount,
            expiresAt,
            clientLocalId: input.clientLocalId,
            clientCreatedAt: input.clientCreatedAt ? new Date(input.clientCreatedAt) : now,
            notes: input.notes ?? null,
            items: {
              create: itemsWithSnapshot.map((it) => ({
                bancaId: banca.id,
                drawId: it.draw.id,
                secondaryDrawId: it.secondaryDraw?.id ?? null,
                drawDate: it.drawDate,
                betType: it.betType,
                numbers: it.numbers,
                normalizedKey: it.normalizedKey,
                betAmount: it.betAmount,
                potentialMaxPayout: it.potentialMaxPayout,
                payoutSnapshot: it.payoutSnapshot,
                status: TicketItemStatus.PENDING,
              })),
            },
          },
          include: {
            items: { include: { draw: true, secondaryDraw: true } },
            customer: { select: { id: true, name: true, phone: true, currentBalance: true } },
          },
        });

        // Asiento en libro mayor para ventas CASH
        if (input.paymentType === PaymentType.CASH) {
          const balanceBefore = dec(banca.currentCapital);
          const balanceAfter = balanceBefore.add(totalAmount).toDecimalPlaces(2);
          await tx.banca.update({
            where: { id: banca.id },
            data: { currentCapital: balanceAfter },
          });
          await tx.capitalMovement.create({
            data: {
              organizationId,
              bancaId: banca.id,
              type: CapitalMovementType.TICKET_SALE,
              direction: MovementDirection.CREDIT,
              amount: totalAmount,
              signedDelta: totalAmount,
              balanceBefore,
              balanceAfter,
              referenceType: CapitalReferenceType.TICKET,
              referenceId: ticket.id,
              idempotencyKey: `TICKET_SALE:${ticket.id}`,
              businessDate: getAstBusinessDate(now),
              description: `Venta ticket ${ticket.ticketCode}`,
              createdByUserId: user.id,
            },
          });
        }

        await tx.auditLog.create({
          data: {
            organizationId,
            userId: user.id,
            deviceId: opts.deviceId ?? user.deviceId ?? null,
            action: opts.isOfflineSync ? 'TICKET_SYNCED' : 'TICKET_CREATED',
            entity: 'Ticket',
            entityId: ticket.id,
            newValues: {
              ticketCode: ticket.ticketCode,
              totalAmount: totalAmount.toFixed(2),
              paymentType: ticket.paymentType,
              itemsCount: ticket.items.length,
            },
          },
        });

        return { ticket, idempotentHit: false };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 15_000 },
    );

    for (const alert of limitAlerts) {
      emitToOrg(organizationId, 'bet_limit:alert', alert);
      emitToBanca(alert.bancaId, 'bet_limit:alert', alert);
    }

    return createdTicket;
  }

  /**
   * Sincronización offline por lote: procesa cada ticket individualmente para que un rechazo
   * (`DRAW_CLOSED` o `BET_LIMIT_EXCEEDED`) nunca aborte los demás tickets válidos del lote.
   */
  async syncTicketsBatch(
    user: AuthenticatedUser,
    tickets: CreateTicketInput[],
    deviceId?: string,
  ) {
    const synced: Array<{
      clientLocalId: string;
      idempotentHit: boolean;
      ticket: unknown;
    }> = [];
    const rejected: Array<{
      clientLocalId: string;
      code: string;
      message: string;
      details?: Record<string, unknown>;
    }> = [];

    for (const item of tickets) {
      try {
        const res = await this.createTicket(user, item, { deviceId, isOfflineSync: true });
        synced.push({
          clientLocalId: item.clientLocalId,
          idempotentHit: res.idempotentHit,
          ticket: res.ticket,
        });
      } catch (err) {
        if (err instanceof AppError) {
          rejected.push({
            clientLocalId: item.clientLocalId,
            code: String(err.code),
            message: err.message,
            details: err.details,
          });
        } else {
          rejected.push({
            clientLocalId: item.clientLocalId,
            code: 'INTERNAL_ERROR',
            message: err instanceof Error ? err.message : 'Error sincronizando ticket.',
          });
        }
      }
    }

    return {
      synced,
      rejected,
      serverNowUtc: new Date().toISOString(),
    };
  }

  async listTickets(user: AuthenticatedUser, query: ListTicketsQuery) {
    const organizationId = user.organizationId;
    if (!organizationId) {
      throw new ForbiddenError('Contexto de organización requerido.');
    }

    const authorizedBancaIds = await resolveAuthorizedBancaIds(user);
    if (query.bancaId && !authorizedBancaIds.includes(query.bancaId)) {
      throw new ForbiddenError('No tienes acceso a la banca solicitada.');
    }

    const where: Prisma.TicketWhereInput = {
      organizationId,
      deletedAt: null,
      bancaId: query.bancaId ? query.bancaId : { in: authorizedBancaIds },
      ...(query.status ? { status: query.status } : {}),
      ...(query.paymentType ? { paymentType: query.paymentType } : {}),
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.updatedSince ? { updatedAt: { gt: new Date(query.updatedSince) } } : {}),
      ...(query.search
        ? {
            OR: [
              { ticketCode: { contains: query.search, mode: 'insensitive' } },
              { barcodeValue: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
      ...(query.drawDate
        ? { items: { some: { drawDate: parseDateOnlyUtc(query.drawDate) } } }
        : {}),
    };

    const skip = (query.page - 1) * query.limit;
    const [items, totalItems] = await Promise.all([
      prisma.ticket.findMany({
        where,
        include: {
          items: { include: { draw: { select: { id: true, slug: true, name: true, shortName: true } } } },
          banca: { select: { id: true, code: true, name: true } },
          seller: { select: { id: true, fullName: true } },
          customer: { select: { id: true, name: true, phone: true, currentBalance: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      prisma.ticket.count({ where }),
    ]);

    return { items, totalItems, page: query.page, limit: query.limit };
  }

  async getTicketById(user: AuthenticatedUser, ticketId: string) {
    const organizationId = user.organizationId;
    if (!organizationId) {
      throw new ForbiddenError('Contexto de organización requerido.');
    }

    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, organizationId, deletedAt: null },
      include: {
        items: {
          include: {
            draw: { include: { company: { select: { id: true, slug: true, name: true, logoKey: true } } } },
            secondaryDraw: { select: { id: true, slug: true, name: true, shortName: true } },
            result: true,
            secondaryResult: true,
          },
          orderBy: { createdAt: 'asc' },
        },
        banca: {
          select: {
            id: true,
            code: true,
            name: true,
            creditPrizeOffsetPolicy: true,
            ticketExpirationDays: true,
            cancelWindowMinutes: true,
            receiptHeader: true,
            receiptFooter: true,
          },
        },
        seller: { select: { id: true, fullName: true } },
        paidByUser: { select: { id: true, fullName: true } },
        cancelledByUser: { select: { id: true, fullName: true } },
        customer: { select: { id: true, name: true, phone: true, currentBalance: true } },
      },
    });

    if (!ticket) {
      throw new NotFoundError('Ticket no encontrado.', { code: 'TICKET_NOT_FOUND' });
    }

    await assertBancaAccess(user, ticket.bancaId);
    return ticket;
  }

  async validateTicket(user: AuthenticatedUser, input: ValidateTicketInput) {
    const organizationId = user.organizationId;
    if (!organizationId) {
      throw new ForbiddenError('Contexto de organización requerido.');
    }

    let lookupCode = input.ticketCode ?? input.barcodeValue;
    if (input.qrPayload) {
      const check = verifyTicketQr(input.qrPayload, env.TICKET_QR_SECRET);
      if (!check.valid || !check.ticketCode) {
        throw new BadRequestError('Firma QR inválida o alterada.', {
          code: 'INVALID_QR_SIGNATURE',
          details: check.ticketCode ? { ticketCode: check.ticketCode } : undefined,
        });
      }
      lookupCode = check.ticketCode;
    }

    const ticket = await prisma.ticket.findFirst({
      where: {
        organizationId,
        deletedAt: null,
        OR: [{ ticketCode: lookupCode }, { barcodeValue: lookupCode }],
      },
      include: {
        items: {
          include: {
            draw: { select: { id: true, slug: true, name: true, shortName: true } },
            secondaryDraw: { select: { id: true, slug: true, name: true, shortName: true } },
            result: {
              select: {
                id: true,
                firstPrize: true,
                secondPrize: true,
                thirdPrize: true,
                centena: true,
                status: true,
              },
            },
          },
        },
        banca: {
          select: {
            id: true,
            code: true,
            name: true,
            creditPrizeOffsetPolicy: true,
            currentCapital: true,
            allowNegativeCapital: true,
          },
        },
        customer: { select: { id: true, name: true, phone: true, currentBalance: true } },
      },
    });

    if (!ticket) {
      throw new NotFoundError('Ticket no encontrado.', {
        code: 'TICKET_NOT_FOUND',
        details: { ticketCode: lookupCode },
      });
    }

    if (input.qrPayload && ticket.qrPayload !== input.qrPayload) {
      throw new BadRequestError('Firma QR no coincide con el boleto registrado.', {
        code: 'INVALID_QR_SIGNATURE',
        details: { ticketCode: ticket.ticketCode },
      });
    }

    await assertBancaAccess(user, ticket.bancaId);

    const now = new Date();
    const isExpired =
      ticket.status === TicketStatus.EXPIRED ||
      Boolean(ticket.expiresAt && ticket.expiresAt.getTime() < now.getTime());
    const totalWon = dec(ticket.totalWonAmount);
    const pendingItemsCount = ticket.items.filter((i) => i.status === TicketItemStatus.PENDING).length;

    let claimBlockReason: string | null = null;
    if (ticket.status === TicketStatus.PAID || ticket.paidAt) {
      claimBlockReason = 'TICKET_ALREADY_PAID';
    } else if (ticket.status === TicketStatus.CANCELLED) {
      claimBlockReason = 'TICKET_CANCELLED';
    } else if (isExpired) {
      claimBlockReason = 'TICKET_EXPIRED';
    } else if (ticket.status === TicketStatus.PARTIAL) {
      claimBlockReason = 'TICKET_HAS_PENDING_DRAWS';
    } else if (ticket.status !== TicketStatus.WINNER) {
      claimBlockReason = 'TICKET_NOT_WINNER';
    } else if (totalWon.lte(ZERO)) {
      claimBlockReason = 'TICKET_ZERO_PRIZE';
    }

    const customerBalance = ticket.customer ? dec(ticket.customer.currentBalance) : ZERO;
    const requiresOffsetDecision =
      claimBlockReason === null &&
      ticket.paymentType === PaymentType.CREDIT &&
      Boolean(ticket.customerId) &&
      customerBalance.gt(ZERO) &&
      ticket.banca.creditPrizeOffsetPolicy === CreditPrizeOffsetPolicy.ASK_CASHIER;

    return {
      ticket,
      eligibleForClaim: claimBlockReason === null,
      claimBlockReason,
      pendingItemsCount,
      requiresOffsetDecision,
      creditPrizeOffsetPolicy: ticket.banca.creditPrizeOffsetPolicy,
      customerDebt: customerBalance.toFixed(2),
    };
  }

  async claimTicketByActor(
    user: AuthenticatedUser,
    ticketId: string,
    body: { qrPayload?: string; offsetChoice?: CreditOffsetChoice },
  ) {
    const organizationId = user.organizationId;
    if (!organizationId) {
      throw new ForbiddenError('Contexto de organización requerido.');
    }

    const existing = await prisma.ticket.findFirst({
      where: { id: ticketId, organizationId, deletedAt: null },
      select: { id: true, bancaId: true },
    });
    if (!existing) {
      throw new NotFoundError('Ticket no encontrado.', { code: 'TICKET_NOT_FOUND' });
    }
    await assertBancaAccess(user, existing.bancaId);

    const result = await claimTicket(prisma, {
      organizationId,
      ticketId,
      actorUserId: user.id,
      qrPayload: body.qrPayload,
      qrSecret: env.TICKET_QR_SECRET,
      offsetChoice: body.offsetChoice,
    });

    emitToBanca(result.ticket.bancaId, 'ticket:paid', {
      ticketId: result.ticket.id,
      ticketCode: result.ticket.ticketCode,
      status: result.ticket.status,
      paidAmount: result.cashPayout.toFixed(2),
      creditOffsetAmount: result.creditOffsetAmount.toFixed(2),
      bancaCurrentCapital: result.bancaCurrentCapital.toFixed(2),
    });

    return result;
  }

  /**
   * Anula un ticket dentro de `Banca.cancelWindowMinutes` y antes del cierre de cualquiera de sus sorteos.
   * Revierte el asiento `CapitalMovement` (`TICKET_VOID`) si era `CASH` o la deuda del cliente si era `CREDIT`.
   */
  async voidTicket(user: AuthenticatedUser, ticketId: string, reason: string) {
    const organizationId = user.organizationId;
    if (!organizationId) {
      throw new ForbiddenError('Contexto de organización requerido.');
    }

    const result = await prisma.$transaction(async (tx) => {
      const now = new Date();
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "tickets" WHERE "id" = ${ticketId} FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new NotFoundError('Ticket no encontrado.', { code: 'TICKET_NOT_FOUND' });
      }

      const ticket = await tx.ticket.findFirst({
        where: { id: ticketId, organizationId, deletedAt: null },
        include: {
          items: { include: { draw: true, secondaryDraw: true } },
        },
      });
      if (!ticket) {
        throw new NotFoundError('Ticket no encontrado.', { code: 'TICKET_NOT_FOUND' });
      }

      await assertBancaAccess(user, ticket.bancaId);

      if (ticket.status === TicketStatus.CANCELLED) {
        throw new ConflictError('El ticket ya se encuentra anulado.', {
          code: 'TICKET_CANCELLED',
          details: {
            ticketCode: ticket.ticketCode,
            cancelledAt: ticket.cancelledAt,
            cancelledReason: ticket.cancelledReason,
          },
        });
      }

      if (ticket.status === TicketStatus.PAID || ticket.paidAt) {
        throw new ConflictError('No se puede anular un ticket ya pagado.', {
          code: 'TICKET_ALREADY_PAID',
          details: { ticketCode: ticket.ticketCode, paidAt: ticket.paidAt },
        });
      }

      if (ticket.status === TicketStatus.EXPIRED) {
        throw new ConflictError('No se puede anular un ticket expirado.', {
          code: 'TICKET_EXPIRED',
          details: { ticketCode: ticket.ticketCode },
        });
      }

      if (ticket.items.some((i) => i.status !== TicketItemStatus.PENDING)) {
        throw new ConflictError('No se puede anular un ticket con sorteos ya evaluados.', {
          code: 'DRAW_CLOSED',
          details: { ticketCode: ticket.ticketCode },
        });
      }

      // Lock banca (orden fijo tickets -> bancas -> customers)
      await tx.$queryRaw`SELECT "id" FROM "bancas" WHERE "id" = ${ticket.bancaId} FOR UPDATE`;
      const banca = await tx.banca.findUniqueOrThrow({ where: { id: ticket.bancaId } });

      // Validar ventana de anulación (cancelWindowMinutes)
      const cancelDeadline = new Date(
        ticket.createdAt.getTime() + banca.cancelWindowMinutes * 60_000,
      );
      if (now.getTime() > cancelDeadline.getTime()) {
        throw new ConflictError(
          `La ventana de anulación (${banca.cancelWindowMinutes} min) ya expiró.`,
          {
            code: 'DRAW_CLOSED',
            details: {
              ticketCode: ticket.ticketCode,
              cancelWindowMinutes: banca.cancelWindowMinutes,
              cancelDeadline: cancelDeadline.toISOString(),
            },
          },
        );
      }

      // Validar que todos los sorteos del ticket continúen abiertos antes de su cutoff
      for (const item of ticket.items) {
        const drawDateStr = item.drawDate.toISOString().slice(0, 10);
        const primaryWindow = isDrawOpenForSale(item.draw, drawDateStr, now);
        if (!primaryWindow.open) {
          throw new ConflictError(
            `No se puede anular: el sorteo ${item.draw.name} ya cerró.`,
            {
              code: 'DRAW_CLOSED',
              details: {
                drawId: item.draw.id,
                drawSlug: item.draw.slug,
                closedAt: primaryWindow.closeUtc.toISOString(),
                cutoffMinutes: item.draw.cutoffMinutesBeforeDraw,
              },
            },
          );
        }
        if (item.secondaryDraw) {
          const secWindow = isDrawOpenForSale(item.secondaryDraw, drawDateStr, now);
          if (!secWindow.open) {
            throw new ConflictError(
              `No se puede anular: el sorteo ${item.secondaryDraw.name} ya cerró.`,
              {
                code: 'DRAW_CLOSED',
                details: {
                  drawId: item.secondaryDraw.id,
                  drawSlug: item.secondaryDraw.slug,
                  closedAt: secWindow.closeUtc.toISOString(),
                  cutoffMinutes: item.secondaryDraw.cutoffMinutesBeforeDraw,
                },
              },
            );
          }
        }
      }

      const totalAmount = dec(ticket.totalAmount);
      let bancaCurrentCapital = dec(banca.currentCapital);

      if (ticket.paymentType === PaymentType.CASH) {
        const balanceBefore = bancaCurrentCapital;
        if (!banca.allowNegativeCapital && balanceBefore.lt(totalAmount)) {
          throw new ConflictError('Capital insuficiente en banca para revertir el ticket.', {
            code: 'INSUFFICIENT_CAPITAL',
            details: {
              bancaId: banca.id,
              currentCapital: balanceBefore.toFixed(2),
              requiredAmount: totalAmount.toFixed(2),
              shortfall: totalAmount.sub(balanceBefore).toFixed(2),
            },
          });
        }
        bancaCurrentCapital = balanceBefore.sub(totalAmount).toDecimalPlaces(2);
        await tx.banca.update({
          where: { id: banca.id },
          data: { currentCapital: bancaCurrentCapital },
        });
        await tx.capitalMovement.create({
          data: {
            organizationId,
            bancaId: banca.id,
            type: CapitalMovementType.TICKET_VOID,
            direction: MovementDirection.DEBIT,
            amount: totalAmount,
            signedDelta: totalAmount.neg(),
            balanceBefore,
            balanceAfter: bancaCurrentCapital,
            referenceType: CapitalReferenceType.TICKET,
            referenceId: ticket.id,
            idempotencyKey: `TICKET_VOID:${ticket.id}`,
            businessDate: getAstBusinessDate(now),
            description: `Anulación ticket ${ticket.ticketCode}: ${reason}`,
            createdByUserId: user.id,
          },
        });
      } else if (ticket.paymentType === PaymentType.CREDIT && ticket.customerId) {
        await tx.$queryRaw`SELECT "id" FROM "customers" WHERE "id" = ${ticket.customerId} FOR UPDATE`;
        const customer = await tx.customer.findUnique({ where: { id: ticket.customerId } });
        if (customer) {
          const nextBalance = Prisma.Decimal.max(
            ZERO,
            dec(customer.currentBalance).sub(totalAmount),
          ).toDecimalPlaces(2);
          await tx.customer.update({
            where: { id: customer.id },
            data: { currentBalance: nextBalance },
          });
        }
      }

      await tx.ticketItem.updateMany({
        where: { ticketId: ticket.id },
        data: { status: TicketItemStatus.VOID },
      });

      const updatedTicket = await tx.ticket.update({
        where: { id: ticket.id },
        data: {
          status: TicketStatus.CANCELLED,
          cancelledAt: now,
          cancelledByUserId: user.id,
          cancelledReason: reason,
        },
        include: { items: true },
      });

      await tx.auditLog.create({
        data: {
          organizationId,
          userId: user.id,
          action: 'TICKET_VOIDED',
          entity: 'Ticket',
          entityId: ticket.id,
          newValues: {
            ticketCode: ticket.ticketCode,
            reason,
            reversedAmount: totalAmount.toFixed(2),
          },
        },
      });

      return { ticket: updatedTicket, bancaCurrentCapital };
    });

    emitToBanca(result.ticket.bancaId, 'ticket:cancelled', {
      ticketId: result.ticket.id,
      ticketCode: result.ticket.ticketCode,
      status: result.ticket.status,
      bancaCurrentCapital: result.bancaCurrentCapital.toFixed(2),
    });

    return result.ticket;
  }
}

export const ticketsService = new TicketsService();
