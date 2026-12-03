import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { getIO } from '../../config/socket.js';
import { BadRequestError, NotFoundError } from '../../shared/errors/custom.error.js';
import { sendExpoPush } from '../../workers/push.service.js';
import { manualOverrideDrawResult } from '../../workers/results-worker.js';
import {
  getAstDateString,
  getDrawCloseUtc,
  isDrawOpenForSale,
  parseDateOnlyUtc,
} from '../../workers/time-utils.js';
import type {
  CorrectResultBody,
  DrawsTodayQuery,
  ListResultsQuery,
  ManualResultInput,
} from './lotteries.schema.js';

function assembleBalls(input: {
  balls?: string[];
  firstPrize?: string;
  secondPrize?: string | null;
  thirdPrize?: string | null;
  extraNumbers?: string[];
}): string[] {
  if (input.balls && input.balls.length > 0) {
    return input.balls;
  }
  const out: string[] = [];
  if (input.firstPrize) out.push(input.firstPrize);
  if (input.secondPrize) out.push(input.secondPrize);
  if (input.thirdPrize) out.push(input.thirdPrize);
  if (input.extraNumbers && input.extraNumbers.length > 0) {
    out.push(...input.extraNumbers);
  }
  return out;
}

export class LotteriesService {
  async listCompanies() {
    return prisma.lotteryCompany.findMany({
      where: { isActive: true, deletedAt: null },
      include: {
        draws: {
          where: { isActive: true, deletedAt: null },
          orderBy: { sortOrder: 'asc' },
        },
      },
      orderBy: { sortOrder: 'asc' },
    });
  }

  async getDrawsToday(query: DrawsTodayQuery) {
    const now = new Date();
    const dateStr = query.date ?? getAstDateString(now);
    const drawDate = parseDateOnlyUtc(dateStr);

    const draws = await prisma.lotteryDraw.findMany({
      where: {
        isActive: true,
        deletedAt: null,
        ...(query.companyId ? { companyId: query.companyId } : {}),
      },
      include: {
        company: {
          select: {
            id: true,
            slug: true,
            name: true,
            shortName: true,
            country: true,
            logoKey: true,
            logoUrl: true,
          },
        },
        results: {
          where: { drawDate },
          take: 1,
        },
      },
      orderBy: [{ company: { sortOrder: 'asc' } }, { sortOrder: 'asc' }],
    });

    const mapped = draws.map((draw) => {
      const schedule = isDrawOpenForSale(draw, dateStr, now);
      const { timeZone, hhmm } = getDrawCloseUtc(draw, dateStr);
      const todayResult = draw.results[0] ?? null;
      const isOpen = schedule.open && !todayResult;

      return {
        id: draw.id,
        companyId: draw.companyId,
        company: draw.company,
        slug: draw.slug,
        name: draw.name,
        shortName: draw.shortName,
        drawDate: dateStr,
        drawTime: draw.drawTime,
        sundayDrawTime: draw.sundayDrawTime,
        effectiveLocalTime: hhmm,
        effectiveTimezone: timeZone,
        sourceTimezone: draw.sourceTimezone,
        sourceDrawTime: draw.sourceDrawTime,
        cutoffMinutesBeforeDraw: draw.cutoffMinutesBeforeDraw,
        drawUtc: schedule.drawUtc.toISOString(),
        closeUtc: schedule.closeUtc.toISOString(),
        isScheduledDay: schedule.isScheduledDay,
        isOpen,
        secondsToClose: isOpen ? schedule.secondsToClose : 0,
        expectedBallCount: draw.expectedBallCount,
        ballMin: draw.ballMin,
        ballMax: draw.ballMax,
        hasCentena: draw.hasCentena,
        supportsQuiniela: draw.supportsQuiniela,
        supportsPale: draw.supportsPale,
        supportsTripleta: draw.supportsTripleta,
        supportsSuperPale: draw.supportsSuperPale,
        result: todayResult,
      };
    });

    const filtered = query.onlyOpen ? mapped.filter((d) => d.isOpen) : mapped;

    return {
      date: dateStr,
      serverNowUtc: now.toISOString(),
      draws: filtered,
    };
  }

  async listResults(query: ListResultsQuery) {
    const where: Prisma.DrawResultWhereInput = {
      ...(query.drawId ? { drawId: query.drawId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.companyId ? { draw: { companyId: query.companyId } } : {}),
      ...(query.drawDate
        ? { drawDate: parseDateOnlyUtc(query.drawDate) }
        : query.fromDate || query.toDate
          ? {
              drawDate: {
                ...(query.fromDate ? { gte: parseDateOnlyUtc(query.fromDate) } : {}),
                ...(query.toDate ? { lte: parseDateOnlyUtc(query.toDate) } : {}),
              },
            }
          : {}),
    };

    const skip = (query.page - 1) * query.limit;
    const [items, totalItems] = await Promise.all([
      prisma.drawResult.findMany({
        where,
        include: {
          draw: {
            include: {
              company: {
                select: { id: true, slug: true, name: true, shortName: true, logoKey: true },
              },
            },
          },
        },
        orderBy: [{ drawDate: 'desc' }, { publishedAt: 'desc' }],
        skip,
        take: query.limit,
      }),
      prisma.drawResult.count({ where }),
    ]);

    return { items, totalItems, page: query.page, limit: query.limit };
  }

  async createManualResult(adminUserId: string, input: ManualResultInput) {
    const balls = assembleBalls(input);
    if (balls.length === 0) {
      throw new BadRequestError('Debe proporcionar los bolos ganadores del sorteo.');
    }

    try {
      return await manualOverrideDrawResult(prisma, getIO(), sendExpoPush, {
        drawId: input.drawId,
        drawDateStr: input.drawDate,
        balls,
        centena: input.centena ?? null,
        reason: input.reason,
        adminUserId,
      });
    } catch (err) {
      if (err instanceof Error && /^(INSUFFICIENT_BALLS|MALFORMED_BALL|BALL_OUT_OF_RANGE)/.test(err.message)) {
        throw new BadRequestError(`Resultado inválido: ${err.message}`);
      }
      throw err;
    }
  }

  async correctResultById(adminUserId: string, resultId: string, body: CorrectResultBody) {
    const existing = await prisma.drawResult.findUnique({ where: { id: resultId } });
    if (!existing) {
      throw new NotFoundError('Resultado no encontrado.', { details: { resultId } });
    }

    const balls = assembleBalls(body);
    if (balls.length === 0) {
      throw new BadRequestError('Debe proporcionar los bolos corregidos del sorteo.');
    }

    const drawDateStr = existing.drawDate.toISOString().slice(0, 10);
    try {
      return await manualOverrideDrawResult(prisma, getIO(), sendExpoPush, {
        drawId: existing.drawId,
        drawDateStr,
        balls,
        centena: body.centena !== undefined ? body.centena : existing.centena,
        reason: body.reason,
        adminUserId,
      });
    } catch (err) {
      if (err instanceof Error && /^(INSUFFICIENT_BALLS|MALFORMED_BALL|BALL_OUT_OF_RANGE)/.test(err.message)) {
        throw new BadRequestError(`Resultado inválido: ${err.message}`);
      }
      throw err;
    }
  }
}

export const lotteriesService = new LotteriesService();
