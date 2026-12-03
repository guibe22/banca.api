import crypto from 'node:crypto';
import {
  BetType,
  MatchedTier,
  PaleRepeatedRule,
  Prisma,
  TicketItemStatus,
  TicketStatus,
} from '@prisma/client';

const BALL_RE = /^\d{2}$/;
const ZERO = new Prisma.Decimal(0);
const dec = (v: Prisma.Decimal.Value): Prisma.Decimal => new Prisma.Decimal(v);

export interface PayoutSnapshot {
  quinielaFirstMultiplier: Prisma.Decimal.Value;
  quinielaSecondMultiplier: Prisma.Decimal.Value;
  quinielaThirdMultiplier: Prisma.Decimal.Value;
  paleFirstSecondMultiplier: Prisma.Decimal.Value;
  paleFirstThirdMultiplier: Prisma.Decimal.Value;
  paleSecondThirdMultiplier: Prisma.Decimal.Value;
  tripletaThreeOfThreeMultiplier: Prisma.Decimal.Value;
  tripletaTwoOfThreeMultiplier: Prisma.Decimal.Value;
  superPaleMultiplier: Prisma.Decimal.Value;
  quinielaStackRepeatedPositions: boolean;
  paleRepeatedResultRule: PaleRepeatedRule;
}

export interface EvalResultInput {
  firstPrize: string;
  secondPrize?: string | null;
  thirdPrize?: string | null;
}

export interface EvalItemInput {
  betType: BetType;
  numbers: string[];
  betAmount: Prisma.Decimal.Value;
  payoutSnapshot?: PayoutSnapshot | null;
}

export interface ItemEvaluation {
  status: TicketItemStatus; // WON | LOST
  matchedTier: MatchedTier | null;
  appliedMultiplier: Prisma.Decimal;
  wonAmount: Prisma.Decimal;
  matchDetails: Prisma.InputJsonValue | null;
}

/** Valida estrictamente "00"-"99" como String; jamás convierte a Number (preserva "00" y "01"-"09"). */
export function assertBall(ball: string): string {
  if (!BALL_RE.test(ball)) {
    throw new Error(`INVALID_BALL:${ball}`);
  }
  return ball;
}

/** Genera la clave canónica ordenada para agregación de límites/riesgo preservando "00"-"99". */
export function buildNormalizedNumberKey(betType: BetType, numbers: string[]): string {
  const validated = numbers.map(assertBall);
  if (betType === BetType.QUINIELA) {
    if (validated.length !== 1) throw new Error('QUINIELA_REQUIRES_1_BALL');
    return validated[0];
  }
  if (betType === BetType.PALE || betType === BetType.SUPER_PALE) {
    if (validated.length !== 2) {
      throw new Error(betType === BetType.PALE ? 'PALE_REQUIRES_2_BALLS' : 'SUPER_PALE_REQUIRES_2_BALLS');
    }
    return [...validated].sort().join('-');
  }
  if (betType === BetType.TRIPLETA) {
    if (validated.length !== 3) throw new Error('TRIPLETA_REQUIRES_3_BALLS');
    return [...validated].sort().join('-');
  }
  throw new Error(`UNSUPPORTED_BET_TYPE:${String(betType)}`);
}

/** Calcula el máximo pago potencial de una jugada usando el PayoutSnapshot congelado. */
export function computePotentialMaxPayout(
  betType: BetType,
  betAmount: Prisma.Decimal.Value,
  cfg: PayoutSnapshot,
): Prisma.Decimal {
  const bet = dec(betAmount);
  switch (betType) {
    case BetType.QUINIELA: {
      const q1 = dec(cfg.quinielaFirstMultiplier);
      const q2 = dec(cfg.quinielaSecondMultiplier);
      const q3 = dec(cfg.quinielaThirdMultiplier);
      const maxMult = cfg.quinielaStackRepeatedPositions
        ? q1.add(q2).add(q3)
        : Prisma.Decimal.max(q1, q2, q3);
      return bet.mul(maxMult).toDecimalPlaces(2);
    }
    case BetType.PALE: {
      const p12 = dec(cfg.paleFirstSecondMultiplier);
      const p13 = dec(cfg.paleFirstThirdMultiplier);
      const p23 = dec(cfg.paleSecondThirdMultiplier);
      const maxMult =
        cfg.paleRepeatedResultRule === PaleRepeatedRule.SUM_ALL_PAIRS
          ? p12.add(p13).add(p23)
          : Prisma.Decimal.max(p12, p13, p23);
      return bet.mul(maxMult).toDecimalPlaces(2);
    }
    case BetType.TRIPLETA: {
      const maxMult = Prisma.Decimal.max(
        dec(cfg.tripletaThreeOfThreeMultiplier),
        dec(cfg.tripletaTwoOfThreeMultiplier),
      );
      return bet.mul(maxMult).toDecimalPlaces(2);
    }
    case BetType.SUPER_PALE: {
      return bet.mul(dec(cfg.superPaleMultiplier)).toDecimalPlaces(2);
    }
    default:
      throw new Error(`UNSUPPORTED_BET_TYPE:${String(betType)}`);
  }
}

export function serializePayoutSnapshot(cfg: PayoutSnapshot): Prisma.InputJsonObject {
  return {
    quinielaFirstMultiplier: dec(cfg.quinielaFirstMultiplier).toFixed(2),
    quinielaSecondMultiplier: dec(cfg.quinielaSecondMultiplier).toFixed(2),
    quinielaThirdMultiplier: dec(cfg.quinielaThirdMultiplier).toFixed(2),
    paleFirstSecondMultiplier: dec(cfg.paleFirstSecondMultiplier).toFixed(2),
    paleFirstThirdMultiplier: dec(cfg.paleFirstThirdMultiplier).toFixed(2),
    paleSecondThirdMultiplier: dec(cfg.paleSecondThirdMultiplier).toFixed(2),
    tripletaThreeOfThreeMultiplier: dec(cfg.tripletaThreeOfThreeMultiplier).toFixed(2),
    tripletaTwoOfThreeMultiplier: dec(cfg.tripletaTwoOfThreeMultiplier).toFixed(2),
    superPaleMultiplier: dec(cfg.superPaleMultiplier).toFixed(2),
    quinielaStackRepeatedPositions: Boolean(cfg.quinielaStackRepeatedPositions),
    paleRepeatedResultRule: cfg.paleRepeatedResultRule,
  };
}

/**
 * Evaluador determinista puro de una jugada (`TicketItem`) contra el resultado de un sorteo
 * (y un segundo resultado en caso de `SUPER_PALE`).
 */
export function evaluateTicketItem(
  item: EvalItemInput,
  result: EvalResultInput,
  fallbackConfig: PayoutSnapshot,
  secondaryResult?: EvalResultInput | null,
): ItemEvaluation | null {
  const cfg = item.payoutSnapshot ?? fallbackConfig;
  const bet = dec(item.betAmount);
  const nums = item.numbers.map(assertBall);
  const prizes: Array<{ pos: 1 | 2 | 3; ball: string }> = [
    { pos: 1, ball: assertBall(result.firstPrize) },
    ...(result.secondPrize ? [{ pos: 2 as const, ball: assertBall(result.secondPrize) }] : []),
    ...(result.thirdPrize ? [{ pos: 3 as const, ball: assertBall(result.thirdPrize) }] : []),
  ];

  const finish = (
    tier: MatchedTier | null,
    mult: Prisma.Decimal,
    details: Prisma.InputJsonValue | null,
  ): ItemEvaluation => ({
    status: mult.gt(ZERO) ? TicketItemStatus.WON : TicketItemStatus.LOST,
    matchedTier: mult.gt(ZERO) ? tier : null,
    appliedMultiplier: mult.toDecimalPlaces(2),
    wonAmount: bet.mul(mult).toDecimalPlaces(2),
    matchDetails: details,
  });

  if (item.betType === BetType.QUINIELA) {
    if (nums.length !== 1) throw new Error('QUINIELA_REQUIRES_1_BALL');
    const qMap = {
      1: { tier: MatchedTier.Q_1ST, mult: dec(cfg.quinielaFirstMultiplier) },
      2: { tier: MatchedTier.Q_2ND, mult: dec(cfg.quinielaSecondMultiplier) },
      3: { tier: MatchedTier.Q_3RD, mult: dec(cfg.quinielaThirdMultiplier) },
    };
    const hits = prizes.filter((p) => p.ball === nums[0]).map((p) => ({ ...p, ...qMap[p.pos] }));
    if (hits.length === 0) return finish(null, ZERO, null);
    if (cfg.quinielaStackRepeatedPositions) {
      const total = hits.reduce((acc, h) => acc.add(h.mult), ZERO);
      const tier = hits.length > 1 ? MatchedTier.Q_MULTI : hits[0].tier;
      return finish(tier, total, {
        hits: hits.map((h) => ({ pos: h.pos, tier: h.tier, mult: h.mult.toString() })),
      });
    }
    const best = hits.sort((a, b) => b.mult.comparedTo(a.mult))[0];
    return finish(best.tier, best.mult, {
      hits: [{ pos: best.pos, tier: best.tier, mult: best.mult.toString() }],
    });
  }

  if (item.betType === BetType.PALE) {
    if (nums.length !== 2) throw new Error('PALE_REQUIRES_2_BALLS');
    const [a, b] = nums;
    // Consumo estricto de posiciones distintas: "12-12" exige "12" en >=2 posiciones distintas.
    const pairDefs: Array<[1 | 2 | 3, 1 | 2 | 3, MatchedTier, Prisma.Decimal]> = [
      [1, 2, MatchedTier.P_12, dec(cfg.paleFirstSecondMultiplier)],
      [1, 3, MatchedTier.P_13, dec(cfg.paleFirstThirdMultiplier)],
      [2, 3, MatchedTier.P_23, dec(cfg.paleSecondThirdMultiplier)],
    ];
    const byPos = new Map(prizes.map((p) => [p.pos, p.ball]));
    const matched = pairDefs
      .map(([p1, p2, tier, mult]) => ({
        p1,
        p2,
        b1: byPos.get(p1),
        b2: byPos.get(p2),
        tier,
        mult,
      }))
      .filter(
        (x) =>
          x.b1 !== undefined &&
          x.b2 !== undefined &&
          ((x.b1 === a && x.b2 === b) || (x.b1 === b && x.b2 === a)),
      );
    if (matched.length === 0) return finish(null, ZERO, null);
    matched.sort((x, y) => y.mult.comparedTo(x.mult));
    const totalMult =
      cfg.paleRepeatedResultRule === PaleRepeatedRule.SUM_ALL_PAIRS
        ? matched.reduce((acc, m) => acc.add(m.mult), ZERO)
        : matched[0].mult;
    return finish(matched[0].tier, totalMult, {
      rule: cfg.paleRepeatedResultRule,
      pairs: matched.map((m) => ({
        positions: [m.p1, m.p2],
        tier: m.tier,
        mult: m.mult.toString(),
      })),
    });
  }

  if (item.betType === BetType.TRIPLETA) {
    if (nums.length !== 3) throw new Error('TRIPLETA_REQUIRES_3_BALLS');
    // Consumo multiconjunto: "12-12-34" sobre ["12","34","56"] consume solo 1x "12" y 1x "34" => 2 de 3.
    const pool = [...prizes];
    const consumed: Array<{ pos: number; ball: string }> = [];
    for (const n of nums) {
      const idx = pool.findIndex((p) => p.ball === n);
      if (idx >= 0) {
        consumed.push(pool.splice(idx, 1)[0]);
      }
    }
    if (consumed.length === 3) {
      return finish(MatchedTier.T_3OF3, dec(cfg.tripletaThreeOfThreeMultiplier), {
        matchedCount: 3,
        consumed,
      });
    }
    const twoMult = dec(cfg.tripletaTwoOfThreeMultiplier);
    if (consumed.length === 2 && twoMult.gt(ZERO)) {
      return finish(MatchedTier.T_2OF3, twoMult, {
        matchedCount: 2,
        consumed,
      });
    }
    return finish(null, ZERO, { matchedCount: consumed.length, consumed });
  }

  if (item.betType === BetType.SUPER_PALE) {
    if (nums.length !== 2) throw new Error('SUPER_PALE_REQUIRES_2_BALLS');
    if (!secondaryResult) return null; // Espera a que ambos sorteos publiquen 1ra.
    const r1 = assertBall(result.firstPrize);
    const r2 = assertBall(secondaryResult.firstPrize);
    const [a, b] = nums;
    const hit = (a === r1 && b === r2) || (a === r2 && b === r1);
    return hit
      ? finish(MatchedTier.SP_1ST, dec(cfg.superPaleMultiplier), {
          primaryFirst: r1,
          secondaryFirst: r2,
        })
      : finish(null, ZERO, null);
  }

  throw new Error(`UNSUPPORTED_BET_TYPE:${String(item.betType)}`);
}

/** Calcula el estado agregado del Ticket multi-sorteo (respeta estados terminales). */
export function computeTicketAggregate(
  currentStatus: TicketStatus,
  items: Array<{ status: TicketItemStatus; wonAmount: Prisma.Decimal.Value }>,
): { status: TicketStatus; totalWonAmount: Prisma.Decimal } {
  const active = items.filter((i) => i.status !== TicketItemStatus.VOID);
  const totalWonAmount = active
    .filter((i) => i.status === TicketItemStatus.WON)
    .reduce((acc, i) => acc.add(dec(i.wonAmount)), ZERO)
    .toDecimalPlaces(2);

  if (
    currentStatus === TicketStatus.PAID ||
    currentStatus === TicketStatus.CANCELLED ||
    currentStatus === TicketStatus.EXPIRED
  ) {
    return { status: currentStatus, totalWonAmount };
  }

  if (active.length === 0) {
    return { status: TicketStatus.CANCELLED, totalWonAmount: ZERO };
  }

  const hasPending = active.some((i) => i.status === TicketItemStatus.PENDING);
  const hasWon = active.some((i) => i.status === TicketItemStatus.WON);
  const status = hasPending
    ? hasWon
      ? TicketStatus.PARTIAL
      : TicketStatus.PENDING
    : hasWon
      ? TicketStatus.WINNER
      : TicketStatus.LOSER;

  return { status, totalWonAmount };
}

/** Firma corta HMAC-SHA256 truncada (16 chars base64url = 96 bits) -> v1|code|cents|epoch|hmac16 */
export function signTicketQr(
  ticketCode: string,
  totalCents: number,
  epochSec: number,
  secret: string,
): { qrPayload: string; qrSignature: string } {
  const body = `v1|${ticketCode}|${totalCents}|${epochSec}`;
  const qrSignature = crypto
    .createHmac('sha256', secret)
    .update(body)
    .digest('base64url')
    .slice(0, 16);
  return { qrPayload: `${body}|${qrSignature}`, qrSignature };
}

export interface VerifyTicketQrResult {
  valid: boolean;
  ticketCode?: string;
  totalCents?: number;
  epochSec?: number;
}

export function verifyTicketQr(qrPayload: string, secret: string): VerifyTicketQrResult {
  if (!qrPayload || typeof qrPayload !== 'string') return { valid: false };
  const parts = qrPayload.split('|');
  if (parts.length !== 5 || parts[0] !== 'v1') return { valid: false };
  const [v, ticketCode, cents, epoch, sig] = parts;
  if (!ticketCode || !/^\d+$/.test(cents) || !/^\d+$/.test(epoch) || sig.length !== 16) {
    return { valid: false };
  }
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${v}|${ticketCode}|${cents}|${epoch}`)
    .digest('base64url')
    .slice(0, 16);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  const valid = a.length === b.length && crypto.timingSafeEqual(a, b);
  return {
    valid,
    ticketCode,
    totalCents: Number(cents),
    epochSec: Number(epoch),
  };
}
