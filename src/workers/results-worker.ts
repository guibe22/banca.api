import crypto from 'node:crypto';
import type { ScheduledTask } from 'node-cron';
import type { Server as SocketIOServer } from 'socket.io';
import {
  DeviceStatus,
  DrawResultStatus,
  type LotteryDraw,
  NotificationCategory,
  Prisma,
  type PrismaClient,
  TicketItemStatus,
  TicketStatus,
} from '@prisma/client';
import { logger } from '../config/logger.js';
import { programarCron } from '../config/zona-horaria.js';
import { NotFoundError } from '../shared/errors/custom.error.js';
import {
  computeTicketAggregate,
  evaluateTicketItem,
  type PayoutSnapshot,
} from '../modules/tickets/ticket-evaluator.js';
import { ProviderCircuitBreaker } from './circuit-breaker.js';
import { fetchConectateResults } from './providers/conectate.provider.js';
import { fetchLoteriasDominicanasResults } from './providers/loterias-dominicanas.provider.js';
import type { NormalizedDrawPayload, ResultProviderName } from './providers/types.js';
import { resolveUsCentena } from './providers/us-centena.provider.js';
import { sendExpoPush as defaultSendExpoPush, type ExpoPushSender } from './push.service.js';
import {
  getAstDateString,
  getDrawCloseUtc,
  isDrawInPollingWindow,
  parseDateOnlyUtc,
  zonedTimeToUtc,
} from './time-utils.js';

export { zonedTimeToUtc, isDrawInPollingWindow, ProviderCircuitBreaker };
export type { NormalizedDrawPayload, ResultProviderName };

export interface ValidatedDrawResult {
  firstPrize: string;
  secondPrize: string | null;
  thirdPrize: string | null;
  extraNumbers: string[];
  centena: string | null;
  checksum: string;
}

export interface DrawSourceEvidence {
  provider: string;
  numbers: string[];
  centena: string | null;
  fetchedAt: string;
  rawHash: string;
}

/**
 * Valida bolos preservando "00"-"99" como String, valida rango [ballMin, ballMax]
 * y genera el checksum SHA-256 canónico del resultado normalizado.
 */
export function validateAndChecksum(
  draw: Pick<LotteryDraw, 'id' | 'expectedBallCount' | 'ballMin' | 'ballMax' | 'hasCentena'>,
  payload: NormalizedDrawPayload,
): ValidatedDrawResult {
  if (payload.balls.length < draw.expectedBallCount) {
    throw new Error('INSUFFICIENT_BALLS');
  }

  const mainCount = Math.min(3, draw.expectedBallCount);
  const main = payload.balls.slice(0, mainCount).map((raw) => {
    const padded = raw.trim().padStart(2, '0');
    if (!/^\d{2}$/.test(padded)) {
      throw new Error(`MALFORMED_BALL:${raw}`);
    }
    const n = parseInt(padded, 10);
    if (n < draw.ballMin || n > draw.ballMax) {
      throw new Error(`BALL_OUT_OF_RANGE:${padded}`);
    }
    return padded;
  });

  const extraNumbers = payload.balls.slice(main.length).map((raw) => {
    const trimmed = raw.trim();
    if (!/^\d{1,3}$/.test(trimmed)) {
      throw new Error(`MALFORMED_BALL:${raw}`);
    }
    return trimmed.length === 1 ? trimmed.padStart(2, '0') : trimmed;
  });

  const centena =
    draw.hasCentena && payload.centena && /^\d$/.test(payload.centena.trim())
      ? payload.centena.trim()
      : null;

  const [firstPrize, secondPrize = null, thirdPrize = null] = main;
  const checksum = crypto
    .createHash('sha256')
    .update(
      JSON.stringify([
        draw.id,
        payload.drawDateStr,
        firstPrize,
        secondPrize,
        thirdPrize,
        extraNumbers,
        centena,
      ]),
    )
    .digest('hex');

  return { firstPrize, secondPrize, thirdPrize, extraNumbers, centena, checksum };
}

/**
 * Resuelve la configuración de pagos con prioridad explícita en memoria:
 * `DRAW:<drawId>` -> `COMPANY:<companyId>` -> `DEFAULT`.
 */
export async function resolvePayoutConfig(
  prisma: PrismaClient | Prisma.TransactionClient,
  bancaId: string,
  drawId: string,
  companyId: string,
): Promise<PayoutSnapshot> {
  const priority = [`DRAW:${drawId}`, `COMPANY:${companyId}`, 'DEFAULT'] as const;
  const rows = await prisma.payoutConfig.findMany({
    where: {
      bancaId,
      scopeKey: { in: [...priority] },
      isActive: true,
      deletedAt: null,
    },
  });
  for (const key of priority) {
    const hit = rows.find((r) => r.scopeKey === key);
    if (hit) return hit;
  }
  throw new NotFoundError('Configuración de pagos no encontrada para la banca', {
    code: 'PAYOUT_CONFIG_NOT_FOUND',
    details: { bancaId, drawId, companyId },
  });
}

/**
 * Liquida por lotes (keyset pagination `id > lastId`, 500 por lote) los `TicketItem` afectados por un `DrawResult`.
 * - Inmutabilidad histórica: nunca muta `Ticket` ni `TicketItem` de tickets en estado `PAID`.
 * - En correcciones sobre tickets `PAID`, registra `AuditLog`, `Notification` (idempotente con `checksum`) y emite `risk:paid_ticket_conflict`.
 * - Emite `result:published` o `result:corrected` sobre la sala canónica `lotteries:feed`.
 */
export async function settleDrawResultBatch(
  prisma: PrismaClient,
  io: SocketIOServer | null,
  sendExpoPush: ExpoPushSender,
  drawResultId: string,
  opts: {
    includeAlreadyEvaluated?: boolean;
    isCorrection?: boolean;
    previousPrizes?: {
      firstPrize: string;
      secondPrize: string | null;
      thirdPrize: string | null;
      centena: string | null;
    } | null;
  } = {},
): Promise<{ affectedPaidTicketsCount: number }> {
  const result = await prisma.drawResult.findUniqueOrThrow({
    where: { id: drawResultId },
    include: { draw: true },
  });

  const statusFilter = opts.includeAlreadyEvaluated
    ? { not: TicketItemStatus.VOID }
    : TicketItemStatus.PENDING;

  let affectedPaidTicketsCount = 0;
  let lastId: string | undefined;
  const paidRecalcByTicket = new Map<
    string,
    Map<string, { status: TicketItemStatus; wonAmount: Prisma.Decimal }>
  >();

  while (true) {
    const items = await prisma.ticketItem.findMany({
      where: {
        ...(lastId ? { id: { gt: lastId } } : {}),
        drawDate: result.drawDate,
        status: statusFilter,
        OR: [{ drawId: result.drawId }, { secondaryDrawId: result.drawId }],
      },
      include: { ticket: true },
      orderBy: { id: 'asc' },
      take: 500,
    });

    if (items.length === 0) break;
    lastId = items[items.length - 1].id;

    const touchedUnpaidTickets = new Set<string>();
    for (const item of items) {
      const isSecondary = item.secondaryDrawId === result.drawId;
      const primaryRes = isSecondary
        ? await prisma.drawResult.findUnique({
            where: { drawId_drawDate: { drawId: item.drawId, drawDate: result.drawDate } },
          })
        : result;
      const secondaryRes = item.secondaryDrawId
        ? isSecondary
          ? result
          : await prisma.drawResult.findUnique({
              where: {
                drawId_drawDate: { drawId: item.secondaryDrawId, drawDate: result.drawDate },
              },
            })
        : null;

      if (!primaryRes || (item.secondaryDrawId && !secondaryRes)) continue;

      const snapshot =
        item.payoutSnapshot && typeof item.payoutSnapshot === 'object' && !Array.isArray(item.payoutSnapshot)
          ? (item.payoutSnapshot as unknown as PayoutSnapshot)
          : null;
      const cfg =
        snapshot ??
        (await resolvePayoutConfig(prisma, item.bancaId, item.drawId, result.draw.companyId));

      const evalRes = evaluateTicketItem(
        {
          betType: item.betType,
          numbers: item.numbers,
          betAmount: item.betAmount,
          payoutSnapshot: snapshot,
        },
        primaryRes,
        cfg,
        secondaryRes,
      );
      if (!evalRes) continue;

      // Inmutabilidad histórica: si el ticket ya está PAID, evaluar solo en memoria sin mutar TicketItem
      if (item.ticket.status === TicketStatus.PAID) {
        let map = paidRecalcByTicket.get(item.ticketId);
        if (!map) {
          map = new Map();
          paidRecalcByTicket.set(item.ticketId, map);
        }
        map.set(item.id, { status: evalRes.status, wonAmount: evalRes.wonAmount });
        continue;
      }

      await prisma.ticketItem.update({
        where: { id: item.id },
        data: {
          status: evalRes.status,
          matchedTier: evalRes.matchedTier,
          matchDetails: evalRes.matchDetails ?? Prisma.JsonNull,
          appliedMultiplier: evalRes.appliedMultiplier,
          wonAmount: evalRes.wonAmount,
          resultId: primaryRes.id,
          secondaryResultId: secondaryRes?.id ?? null,
          evaluatedAt: new Date(),
        },
      });
      touchedUnpaidTickets.add(item.ticketId);
    }

    for (const ticketId of touchedUnpaidTickets) {
      const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        include: { items: true },
      });
      if (!ticket || ticket.status === TicketStatus.PAID) continue;

      const agg = computeTicketAggregate(ticket.status, ticket.items);
      const becameWinner =
        (agg.status === TicketStatus.WINNER || agg.status === TicketStatus.PARTIAL) &&
        agg.totalWonAmount.gt(ticket.totalWonAmount);

      await prisma.ticket.update({
        where: { id: ticket.id },
        data: { status: agg.status, totalWonAmount: agg.totalWonAmount },
      });

      if (becameWinner) {
        const winningItemsCount = ticket.items.filter((i) => i.status === TicketItemStatus.WON).length;
        io?.to(`org:${ticket.organizationId}`)
          .to(`banca:${ticket.bancaId}`)
          .emit('ticket:winner_alert', {
            ticketId: ticket.id,
            ticketCode: ticket.ticketCode,
            bancaId: ticket.bancaId,
            totalWonAmount: agg.totalWonAmount.toString(),
            status: agg.status,
            winningItemsCount,
          });

        const devices = await prisma.userDevice.findMany({
          where: {
            organizationId: ticket.organizationId,
            status: DeviceStatus.ACTIVE,
            pushToken: { not: null },
          },
          select: { pushToken: true },
        });
        const tokens = devices.map((d) => d.pushToken).filter((t): t is string => Boolean(t));
        if (tokens.length > 0) {
          await sendExpoPush(
            tokens,
            `¡Ticket ganador ${ticket.ticketCode}!`,
            `Premio acumulado RD$${agg.totalWonAmount.toFixed(2)}`,
            { ticketId: ticket.id, ticketCode: ticket.ticketCode, bancaId: ticket.bancaId },
          );
        }
      }
    }
  }

  // Auditoría consolidada de conflictos en tickets PAID (sin mutar Ticket ni TicketItem, seguro ante doble corrección)
  const drawDateIso = result.drawDate.toISOString().slice(0, 10);
  const conflictPayloads: Array<{
    organizationId: string;
    ticketId: string;
    ticketCode: string;
    paidAmount: string;
    recalculatedWonAmount: string;
  }> = [];

  for (const [ticketId, overrides] of paidRecalcByTicket.entries()) {
    const ticket = await prisma.ticket.findUnique({
      where: { id: ticketId },
      include: { items: true },
    });
    if (!ticket) continue;

    const simulatedItems = ticket.items.map((it) => overrides.get(it.id) ?? it);
    const agg = computeTicketAggregate(ticket.status, simulatedItems);
    const alreadySettled = new Prisma.Decimal(ticket.paidAmount).add(ticket.creditOffsetAmount);

    if (!agg.totalWonAmount.eq(alreadySettled)) {
      affectedPaidTicketsCount += 1;

      await prisma.auditLog.create({
        data: {
          organizationId: ticket.organizationId,
          action: 'RESULT_CORRECTION_PAID_TICKET_CONFLICT',
          entity: 'Ticket',
          entityId: ticket.id,
          previousValues: {
            paidAmount: ticket.paidAmount.toString(),
            creditOffsetAmount: ticket.creditOffsetAmount.toString(),
          },
          newValues: {
            recalculatedWonAmount: agg.totalWonAmount.toString(),
            drawResultId,
            checksum: result.checksum,
          },
        },
      });

      const idempotencyKey = `PAID_CONFLICT:${drawResultId}:${result.checksum}:${ticket.id}`;
      await prisma.notification.upsert({
        where: { idempotencyKey },
        create: {
          organizationId: ticket.organizationId,
          category: NotificationCategory.RISK_ALERT,
          title: `Alerta crítica: ticket ${ticket.ticketCode} ya pagado afectado por corrección`,
          body: `Pagado ${alreadySettled.toFixed(2)} vs recalculado ${agg.totalWonAmount.toFixed(2)}.`,
          data: { ticketId: ticket.id, drawResultId, checksum: result.checksum },
          idempotencyKey,
        },
        update: {},
      });

      conflictPayloads.push({
        organizationId: ticket.organizationId,
        ticketId: ticket.id,
        ticketCode: ticket.ticketCode,
        paidAmount: alreadySettled.toFixed(2),
        recalculatedWonAmount: agg.totalWonAmount.toFixed(2),
      });
    }
  }

  for (const conflict of conflictPayloads) {
    io?.to(`org:${conflict.organizationId}`).emit('risk:paid_ticket_conflict', {
      drawResultId,
      drawId: result.drawId,
      drawDate: drawDateIso,
      ticketId: conflict.ticketId,
      ticketCode: conflict.ticketCode,
      paidAmount: conflict.paidAmount,
      recalculatedWonAmount: conflict.recalculatedWonAmount,
      checksum: result.checksum,
      affectedPaidTicketsCount,
    });
  }

  await prisma.drawResult.update({
    where: { id: drawResultId },
    data: { settledAt: new Date() },
  });

  const isCorrection = Boolean(opts.isCorrection || result.status === DrawResultStatus.CORRECTED);
  if (isCorrection) {
    io?.to('lotteries:feed').emit('result:corrected', {
      drawResultId: result.id,
      drawId: result.drawId,
      drawSlug: result.draw.slug,
      drawDate: drawDateIso,
      previousPrizes: opts.previousPrizes ?? null,
      newPrizes: {
        firstPrize: result.firstPrize,
        secondPrize: result.secondPrize,
        thirdPrize: result.thirdPrize,
        centena: result.centena,
      },
      firstPrize: result.firstPrize,
      secondPrize: result.secondPrize,
      thirdPrize: result.thirdPrize,
      centena: result.centena,
      status: result.status,
      checksum: result.checksum,
      affectedPaidTicketsCount,
    });
  } else {
    io?.to('lotteries:feed').emit('result:published', {
      drawResultId: result.id,
      drawId: result.drawId,
      drawSlug: result.draw.slug,
      drawDate: drawDateIso,
      firstPrize: result.firstPrize,
      secondPrize: result.secondPrize,
      thirdPrize: result.thirdPrize,
      centena: result.centena,
      status: result.status,
      checksum: result.checksum,
      publishedAt: (result.publishedAt ?? new Date()).toISOString(),
    });
  }

  return { affectedPaidTicketsCount };
}

/**
 * Carga inicial o rectificación manual por SUPER_ADMIN con `DrawResultAudit` inmutable
 * y re-liquidación segura (respetando inmutabilidad de tickets `PAID`).
 */
export async function manualOverrideDrawResult(
  prisma: PrismaClient,
  io: SocketIOServer | null,
  sendExpoPush: ExpoPushSender,
  input: {
    drawId: string;
    drawDateStr: string;
    balls: string[];
    centena?: string | null;
    reason: string;
    adminUserId: string;
  },
) {
  const draw = await prisma.lotteryDraw.findUnique({ where: { id: input.drawId } });
  if (!draw) {
    throw new NotFoundError('Sorteo no encontrado', {
      code: 'NOT_FOUND',
      details: { drawId: input.drawId },
    });
  }

  const v = validateAndChecksum(draw, {
    provider: 'MANUAL_ADMIN',
    drawDateStr: input.drawDateStr,
    balls: input.balls,
    centena: input.centena,
  });

  const drawDate = parseDateOnlyUtc(input.drawDateStr);
  const prev = await prisma.drawResult.findUnique({
    where: { drawId_drawDate: { drawId: draw.id, drawDate } },
  });

  const isCorrection = Boolean(prev);
  const nextStatus = isCorrection ? DrawResultStatus.CORRECTED : DrawResultStatus.VERIFIED;
  const now = new Date();
  const prevSources = Array.isArray(prev?.sources) ? (prev.sources as unknown as DrawSourceEvidence[]) : [];
  const nextSources: DrawSourceEvidence[] = [
    ...prevSources,
    {
      provider: 'MANUAL_ADMIN',
      numbers: input.balls,
      centena: v.centena,
      fetchedAt: now.toISOString(),
      rawHash: v.checksum,
    },
  ];

  const saved = await prisma.drawResult.upsert({
    where: { drawId_drawDate: { drawId: draw.id, drawDate } },
    create: {
      drawId: draw.id,
      drawDate,
      firstPrize: v.firstPrize,
      secondPrize: v.secondPrize,
      thirdPrize: v.thirdPrize,
      extraNumbers: v.extraNumbers,
      centena: v.centena,
      checksum: v.checksum,
      status: nextStatus,
      consensusCount: 1,
      sources: nextSources as unknown as Prisma.InputJsonValue,
      manualOverrideByUserId: input.adminUserId,
      manualOverrideReason: input.reason,
      publishedAt: now,
      verifiedAt: now,
    },
    update: {
      firstPrize: v.firstPrize,
      secondPrize: v.secondPrize,
      thirdPrize: v.thirdPrize,
      extraNumbers: v.extraNumbers,
      centena: v.centena,
      checksum: v.checksum,
      status: nextStatus,
      sources: nextSources as unknown as Prisma.InputJsonValue,
      manualOverrideByUserId: input.adminUserId,
      manualOverrideReason: input.reason,
      verifiedAt: now,
    },
  });

  const { affectedPaidTicketsCount } = await settleDrawResultBatch(
    prisma,
    io,
    sendExpoPush,
    saved.id,
    {
      includeAlreadyEvaluated: isCorrection,
      isCorrection,
      previousPrizes: prev
        ? {
            firstPrize: prev.firstPrize,
            secondPrize: prev.secondPrize,
            thirdPrize: prev.thirdPrize,
            centena: prev.centena,
          }
        : null,
    },
  );

  await prisma.drawResultAudit.create({
    data: {
      drawResultId: saved.id,
      previousFirstPrize: prev?.firstPrize ?? null,
      previousSecondPrize: prev?.secondPrize ?? null,
      previousThirdPrize: prev?.thirdPrize ?? null,
      previousExtraNumbers: prev?.extraNumbers ?? [],
      previousCentena: prev?.centena ?? null,
      previousStatus: prev?.status ?? null,
      previousChecksum: prev?.checksum ?? null,
      newFirstPrize: saved.firstPrize,
      newSecondPrize: saved.secondPrize,
      newThirdPrize: saved.thirdPrize,
      newExtraNumbers: saved.extraNumbers,
      newCentena: saved.centena,
      newStatus: saved.status,
      newChecksum: saved.checksum,
      changeSource: 'MANUAL_ADMIN',
      reason: input.reason,
      affectedPaidTicketsCount,
      changedByUserId: input.adminUserId,
    },
  });

  return { drawResult: saved, affectedPaidTicketsCount };
}

function parseSourcesList(raw: unknown): DrawSourceEvidence[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is DrawSourceEvidence => Boolean(x && typeof x === 'object'));
}

/**
 * Integra evidencia de proveedores externos para un sorteo, calcula consenso multi-fuente,
 * persiste auditoría y liquida respetando `SystemConfig.requireConsensusForAutoSettle`.
 */
export async function ingestProviderPayloads(
  prisma: PrismaClient,
  io: SocketIOServer | null,
  sendExpoPush: ExpoPushSender,
  draw: LotteryDraw,
  drawDateStr: string,
  payloads: NormalizedDrawPayload[],
  requireConsensusForAutoSettle: boolean,
): Promise<boolean> {
  if (payloads.length === 0) return false;

  const validatedEntries: Array<{ payload: NormalizedDrawPayload; validated: ValidatedDrawResult }> = [];
  for (const payload of payloads) {
    try {
      const validated = validateAndChecksum(draw, payload);
      validatedEntries.push({ payload, validated });
    } catch (err) {
      logger.warn(
        { err, drawSlug: draw.slug, provider: payload.provider, drawDateStr },
        'Payload descartado por validación de bolos/rango',
      );
    }
  }
  if (validatedEntries.length === 0) return false;

  // Preferir el checksum con mayor cantidad de proveedores concordantes (o el primario CONECTATE).
  const byChecksum = new Map<string, Array<{ payload: NormalizedDrawPayload; validated: ValidatedDrawResult }>>();
  for (const entry of validatedEntries) {
    const group = byChecksum.get(entry.validated.checksum) ?? [];
    group.push(entry);
    byChecksum.set(entry.validated.checksum, group);
  }

  let winningGroup = Array.from(byChecksum.values())[0];
  for (const group of byChecksum.values()) {
    const currentProviders = new Set(winningGroup.map((g) => g.payload.provider)).size;
    const candidateProviders = new Set(group.map((g) => g.payload.provider)).size;
    if (candidateProviders > currentProviders) {
      winningGroup = group;
    }
  }

  const chosen = winningGroup[0].validated;
  const drawDate = parseDateOnlyUtc(drawDateStr);
  const prev = await prisma.drawResult.findUnique({
    where: { drawId_drawDate: { drawId: draw.id, drawDate } },
  });

  // Si un SUPER_ADMIN realizó override manual, los scrapers automáticos no lo sobreescriben.
  if (prev?.manualOverrideByUserId) return false;

  const now = new Date();
  const prevSources = parseSourcesList(prev?.sources);
  const mergedSources: DrawSourceEvidence[] = [...prevSources];
  for (const entry of validatedEntries) {
    const alreadyRecorded = mergedSources.some(
      (s) => s.provider === entry.payload.provider && s.rawHash === entry.validated.checksum,
    );
    if (!alreadyRecorded) {
      mergedSources.push({
        provider: entry.payload.provider,
        numbers: entry.payload.balls,
        centena: entry.validated.centena,
        fetchedAt: now.toISOString(),
        rawHash: entry.validated.checksum,
      });
    }
  }

  const consensusProviders = new Set(
    mergedSources.filter((s) => s.rawHash === chosen.checksum).map((s) => s.provider),
  );
  const consensusCount = consensusProviders.size;

  const checksumChanged = Boolean(prev && prev.checksum !== chosen.checksum);
  let nextStatus: DrawResultStatus;
  if (checksumChanged && prev?.settledAt) {
    nextStatus = DrawResultStatus.CORRECTED;
  } else if (consensusCount >= 2) {
    nextStatus = DrawResultStatus.VERIFIED;
  } else {
    nextStatus = DrawResultStatus.PUBLISHED;
  }

  const statusChanged = !prev || prev.status !== nextStatus;
  const sourcesChanged = mergedSources.length !== prevSources.length;

  if (prev && !checksumChanged && !statusChanged && !sourcesChanged && prev.settledAt) {
    return false;
  }

  const saved = await prisma.drawResult.upsert({
    where: { drawId_drawDate: { drawId: draw.id, drawDate } },
    create: {
      drawId: draw.id,
      drawDate,
      firstPrize: chosen.firstPrize,
      secondPrize: chosen.secondPrize,
      thirdPrize: chosen.thirdPrize,
      extraNumbers: chosen.extraNumbers,
      centena: chosen.centena,
      checksum: chosen.checksum,
      status: nextStatus,
      consensusCount,
      sources: mergedSources as unknown as Prisma.InputJsonValue,
      publishedAt: now,
      verifiedAt: nextStatus === DrawResultStatus.VERIFIED ? now : null,
    },
    update: {
      firstPrize: chosen.firstPrize,
      secondPrize: chosen.secondPrize,
      thirdPrize: chosen.thirdPrize,
      extraNumbers: chosen.extraNumbers,
      centena: chosen.centena,
      checksum: chosen.checksum,
      status: nextStatus,
      consensusCount,
      sources: mergedSources as unknown as Prisma.InputJsonValue,
      publishedAt: prev?.publishedAt ?? now,
      verifiedAt: nextStatus === DrawResultStatus.VERIFIED ? (prev?.verifiedAt ?? now) : prev?.verifiedAt ?? null,
    },
  });

  const canAutoSettle =
    !requireConsensusForAutoSettle ||
    saved.status === DrawResultStatus.VERIFIED ||
    saved.status === DrawResultStatus.CORRECTED;

  let affectedPaidTicketsCount = 0;
  if (canAutoSettle && (!saved.settledAt || checksumChanged)) {
    const res = await settleDrawResultBatch(prisma, io, sendExpoPush, saved.id, {
      includeAlreadyEvaluated: checksumChanged,
      isCorrection: checksumChanged,
      previousPrizes: prev
        ? {
            firstPrize: prev.firstPrize,
            secondPrize: prev.secondPrize,
            thirdPrize: prev.thirdPrize,
            centena: prev.centena,
          }
        : null,
    });
    affectedPaidTicketsCount = res.affectedPaidTicketsCount;
  }

  if (!prev || checksumChanged || statusChanged) {
    await prisma.drawResultAudit.create({
      data: {
        drawResultId: saved.id,
        previousFirstPrize: prev?.firstPrize ?? null,
        previousSecondPrize: prev?.secondPrize ?? null,
        previousThirdPrize: prev?.thirdPrize ?? null,
        previousExtraNumbers: prev?.extraNumbers ?? [],
        previousCentena: prev?.centena ?? null,
        previousStatus: prev?.status ?? null,
        previousChecksum: prev?.checksum ?? null,
        newFirstPrize: saved.firstPrize,
        newSecondPrize: saved.secondPrize,
        newThirdPrize: saved.thirdPrize,
        newExtraNumbers: saved.extraNumbers,
        newCentena: saved.centena,
        newStatus: saved.status,
        newChecksum: saved.checksum,
        changeSource: winningGroup[0].payload.provider,
        reason: checksumChanged ? 'Rectificación detectada por proveedor' : null,
        affectedPaidTicketsCount,
      },
    });
  }

  return true;
}

/**
 * Consulta proveedores externos para los sorteos actualmente en ventana activa (o rezagados del día),
 * enriquece centena US solo en backend y dispara liquidación automática.
 */
export async function pollActiveDraws(
  prisma: PrismaClient,
  io: SocketIOServer | null,
  sendExpoPush: ExpoPushSender = defaultSendExpoPush,
  opts: { now?: Date; includeLagging?: boolean } = {},
): Promise<{ checkedDraws: number; updatedResults: number }> {
  const now = opts.now ?? new Date();
  const [sysConfig, allDraws] = await Promise.all([
    prisma.systemConfig.findUnique({
      where: { id: 'default' },
      select: { requireConsensusForAutoSettle: true },
    }),
    prisma.lotteryDraw.findMany({
      where: { isActive: true, deletedAt: null },
    }),
  ]);

  const requireConsensus = sysConfig?.requireConsensusForAutoSettle ?? false;

  // Agrupar sorteos elegibles por fecha local del sorteo (`drawDateStr`).
  const drawsByDate = new Map<string, LotteryDraw[]>();
  for (const draw of allDraws) {
    const win = isDrawInPollingWindow(draw, now);
    let targetDateStr: string | null = null;

    if (win.active) {
      targetDateStr = win.drawDateStr;
    } else if (opts.includeLagging) {
      const todayAst = getAstDateString(now);
      const { drawUtc } = getDrawCloseUtc(draw, todayAst);
      const diffMs = now.getTime() - drawUtc.getTime();
      if (diffMs >= 0 && diffMs <= 18 * 3_600_000) {
        targetDateStr = todayAst;
      }
    }

    if (!targetDateStr) continue;
    const list = drawsByDate.get(targetDateStr) ?? [];
    list.push(draw);
    drawsByDate.set(targetDateStr, list);
  }

  let checkedDraws = 0;
  let updatedResults = 0;

  for (const [drawDateStr, candidateDraws] of drawsByDate.entries()) {
    const drawDate = parseDateOnlyUtc(drawDateStr);
    const existingResults = await prisma.drawResult.findMany({
      where: {
        drawDate,
        drawId: { in: candidateDraws.map((d) => d.id) },
      },
      select: { drawId: true, status: true, settledAt: true },
    });

    const confirmedIds = new Set(
      existingResults
        .filter((r) => r.status === DrawResultStatus.VERIFIED && r.settledAt !== null)
        .map((r) => r.drawId),
    );

    const pendingDraws = candidateDraws.filter((d) => !confirmedIds.has(d.id));
    if (pendingDraws.length === 0) continue;

    checkedDraws += pendingDraws.length;

    const [conectateMap, lotDomMap] = await Promise.all([
      fetchConectateResults(pendingDraws, drawDateStr),
      fetchLoteriasDominicanasResults(pendingDraws, drawDateStr),
    ]);

    for (const draw of pendingDraws) {
      const payloads: NormalizedDrawPayload[] = [];
      const cPayload = conectateMap.get(draw.id);
      const lPayload = lotDomMap.get(draw.id);

      let resolvedCentena: string | null = null;
      const firstBall = cPayload?.balls[0] ?? lPayload?.balls[0];
      if (draw.hasCentena && firstBall) {
        const paddedFirst = firstBall.trim().padStart(2, '0');
        const centenaRes = await resolveUsCentena(draw, drawDateStr, paddedFirst);
        resolvedCentena = centenaRes?.centena ?? null;
      }

      if (cPayload) {
        payloads.push({ ...cPayload, centena: resolvedCentena ?? cPayload.centena ?? null });
      }
      if (lPayload) {
        payloads.push({ ...lPayload, centena: resolvedCentena ?? lPayload.centena ?? null });
      }

      if (payloads.length === 0) continue;

      const updated = await ingestProviderPayloads(
        prisma,
        io,
        sendExpoPush,
        draw,
        drawDateStr,
        payloads,
        requireConsensus,
      );
      if (updated) updatedResults += 1;
    }
  }

  return { checkedDraws, updatedResults };
}

export interface ResultsSchedulerHandle {
  fastTask: ScheduledTask;
  laggingTask: ScheduledTask;
  stop: () => void;
}

/**
 * Arranque del scheduler cron (cada 15s sin solapamiento + barrido de rezagados cada 10m)
 * en zona horaria `America/Santo_Domingo`.
 */
export function startResultsScheduler(
  tickFn: () => Promise<void>,
  laggingTickFn?: () => Promise<void>,
): ResultsSchedulerHandle {
  let fastRunning = false;
  let laggingRunning = false;

  const fastTask = programarCron('*/15 * * * * *', async () => {
    if (fastRunning) return;
    fastRunning = true;
    try {
      await tickFn();
    } catch (err) {
      logger.error({ err }, 'Error en tick rápido del worker de resultados');
    } finally {
      fastRunning = false;
    }
  });

  const laggingTask = programarCron('*/10 * * * *', async () => {
    if (laggingRunning) return;
    laggingRunning = true;
    try {
      await (laggingTickFn ? laggingTickFn() : tickFn());
    } catch (err) {
      logger.error({ err }, 'Error en barrido de rezagados del worker de resultados');
    } finally {
      laggingRunning = false;
    }
  });

  return {
    fastTask,
    laggingTask,
    stop: () => {
      fastTask.stop();
      laggingTask.stop();
    },
  };
}
