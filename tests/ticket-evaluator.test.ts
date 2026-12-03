import { describe, expect, it } from 'vitest';
import {
  BetType,
  MatchedTier,
  PaleRepeatedRule,
  Prisma,
  TicketItemStatus,
  TicketStatus,
} from '@prisma/client';
import {
  assertBall,
  buildNormalizedNumberKey,
  computeTicketAggregate,
  evaluateTicketItem,
  signTicketQr,
  verifyTicketQr,
  type PayoutSnapshot,
} from '../src/modules/tickets/ticket-evaluator.js';

const DEFAULT_PAYOUT: PayoutSnapshot = {
  quinielaFirstMultiplier: '60.00',
  quinielaSecondMultiplier: '8.00',
  quinielaThirdMultiplier: '4.00',
  paleFirstSecondMultiplier: '1000.00',
  paleFirstThirdMultiplier: '1000.00',
  paleSecondThirdMultiplier: '100.00',
  tripletaThreeOfThreeMultiplier: '20000.00',
  tripletaTwoOfThreeMultiplier: '100.00',
  superPaleMultiplier: '1500.00',
  quinielaStackRepeatedPositions: true,
  paleRepeatedResultRule: PaleRepeatedRule.BEST_TIER,
};

describe('ticket-evaluator', () => {
  describe('assertBall & buildNormalizedNumberKey', () => {
    it('preserva estrictamente "00" y "05" como strings de 2 dígitos', () => {
      expect(assertBall('00')).toBe('00');
      expect(assertBall('05')).toBe('05');
      expect(assertBall('99')).toBe('99');
    });

    it('rechaza valores no conformes a /^\\d{2}$/', () => {
      expect(() => assertBall('0')).toThrow('INVALID_BALL:0');
      expect(() => assertBall('5')).toThrow('INVALID_BALL:5');
      expect(() => assertBall('100')).toThrow('INVALID_BALL:100');
      expect(() => assertBall('ab')).toThrow('INVALID_BALL:ab');
    });

    it('genera clave canónica ordenada preservando "00" y "05"', () => {
      expect(buildNormalizedNumberKey(BetType.QUINIELA, ['00'])).toBe('00');
      expect(buildNormalizedNumberKey(BetType.PALE, ['12', '00'])).toBe('00-12');
      expect(buildNormalizedNumberKey(BetType.TRIPLETA, ['89', '05', '00'])).toBe('00-05-89');
    });
  });

  describe('QUINIELA', () => {
    it('evalúa 1ra, 2da y 3ra preservando "00" y "05"', () => {
      const result = { firstPrize: '00', secondPrize: '05', thirdPrize: '42' };

      const hit1 = evaluateTicketItem(
        { betType: BetType.QUINIELA, numbers: ['00'], betAmount: '100' },
        result,
        DEFAULT_PAYOUT,
      );
      expect(hit1?.status).toBe(TicketItemStatus.WON);
      expect(hit1?.matchedTier).toBe(MatchedTier.Q_1ST);
      expect(hit1?.appliedMultiplier.toFixed(2)).toBe('60.00');
      expect(hit1?.wonAmount.toFixed(2)).toBe('6000.00');

      const hit2 = evaluateTicketItem(
        { betType: BetType.QUINIELA, numbers: ['05'], betAmount: '50' },
        result,
        DEFAULT_PAYOUT,
      );
      expect(hit2?.matchedTier).toBe(MatchedTier.Q_2ND);
      expect(hit2?.wonAmount.toFixed(2)).toBe('400.00');

      const hit3 = evaluateTicketItem(
        { betType: BetType.QUINIELA, numbers: ['42'], betAmount: '25' },
        result,
        DEFAULT_PAYOUT,
      );
      expect(hit3?.matchedTier).toBe(MatchedTier.Q_3RD);
      expect(hit3?.wonAmount.toFixed(2)).toBe('100.00');

      const miss = evaluateTicketItem(
        { betType: BetType.QUINIELA, numbers: ['99'], betAmount: '100' },
        result,
        DEFAULT_PAYOUT,
      );
      expect(miss?.status).toBe(TicketItemStatus.LOST);
      expect(miss?.matchedTier).toBeNull();
      expect(miss?.wonAmount.toFixed(2)).toBe('0.00');
    });

    it('aplica stacking Q_MULTI cuando quinielaStackRepeatedPositions=true y solo el mejor cuando es false', () => {
      const repeatedResult = { firstPrize: '00', secondPrize: '00', thirdPrize: '00' };

      const stacked = evaluateTicketItem(
        { betType: BetType.QUINIELA, numbers: ['00'], betAmount: '10' },
        repeatedResult,
        { ...DEFAULT_PAYOUT, quinielaStackRepeatedPositions: true },
      );
      expect(stacked?.status).toBe(TicketItemStatus.WON);
      expect(stacked?.matchedTier).toBe(MatchedTier.Q_MULTI);
      expect(stacked?.appliedMultiplier.toFixed(2)).toBe('72.00'); // 60 + 8 + 4
      expect(stacked?.wonAmount.toFixed(2)).toBe('720.00');

      const bestOnly = evaluateTicketItem(
        { betType: BetType.QUINIELA, numbers: ['00'], betAmount: '10' },
        repeatedResult,
        { ...DEFAULT_PAYOUT, quinielaStackRepeatedPositions: false },
      );
      expect(bestOnly?.matchedTier).toBe(MatchedTier.Q_1ST);
      expect(bestOnly?.appliedMultiplier.toFixed(2)).toBe('60.00');
      expect(bestOnly?.wonAmount.toFixed(2)).toBe('600.00');
    });
  });

  describe('PALE', () => {
    it('Palé 12-12 con un solo "12" en resultados NO gana (consumo estricto de posiciones)', () => {
      const res = evaluateTicketItem(
        { betType: BetType.PALE, numbers: ['12', '12'], betAmount: '20' },
        { firstPrize: '12', secondPrize: '34', thirdPrize: '56' },
        DEFAULT_PAYOUT,
      );
      expect(res?.status).toBe(TicketItemStatus.LOST);
      expect(res?.matchedTier).toBeNull();
      expect(res?.wonAmount.toFixed(2)).toBe('0.00');
    });

    it('Palé 12-12 con dos "12" en posiciones distintas SÍ gana P_12', () => {
      const res = evaluateTicketItem(
        { betType: BetType.PALE, numbers: ['12', '12'], betAmount: '20' },
        { firstPrize: '12', secondPrize: '12', thirdPrize: '56' },
        DEFAULT_PAYOUT,
      );
      expect(res?.status).toBe(TicketItemStatus.WON);
      expect(res?.matchedTier).toBe(MatchedTier.P_12);
      expect(res?.appliedMultiplier.toFixed(2)).toBe('1000.00');
      expect(res?.wonAmount.toFixed(2)).toBe('20000.00');
    });

    it('distingue BEST_TIER vs SUM_ALL_PAIRS cuando un resultado repetido forma múltiples pares ganadores', () => {
      const repeated = { firstPrize: '05', secondPrize: '00', thirdPrize: '00' };

      const bestTier = evaluateTicketItem(
        { betType: BetType.PALE, numbers: ['00', '05'], betAmount: '10' },
        repeated,
        { ...DEFAULT_PAYOUT, paleRepeatedResultRule: PaleRepeatedRule.BEST_TIER },
      );
      expect(bestTier?.status).toBe(TicketItemStatus.WON);
      expect(bestTier?.matchedTier).toBe(MatchedTier.P_12);
      expect(bestTier?.appliedMultiplier.toFixed(2)).toBe('1000.00');
      expect(bestTier?.wonAmount.toFixed(2)).toBe('10000.00');

      const sumAll = evaluateTicketItem(
        { betType: BetType.PALE, numbers: ['00', '05'], betAmount: '10' },
        repeated,
        { ...DEFAULT_PAYOUT, paleRepeatedResultRule: PaleRepeatedRule.SUM_ALL_PAIRS },
      );
      expect(sumAll?.status).toBe(TicketItemStatus.WON);
      expect(sumAll?.appliedMultiplier.toFixed(2)).toBe('2000.00'); // P_12 (1000) + P_13 (1000)
      expect(sumAll?.wonAmount.toFixed(2)).toBe('20000.00');
    });
  });

  describe('TRIPLETA', () => {
    it('evalúa 3-de-3 (T_3OF3) preservando "00" y "05"', () => {
      const res = evaluateTicketItem(
        { betType: BetType.TRIPLETA, numbers: ['05', '00', '77'], betAmount: '5' },
        { firstPrize: '77', secondPrize: '00', thirdPrize: '05' },
        DEFAULT_PAYOUT,
      );
      expect(res?.status).toBe(TicketItemStatus.WON);
      expect(res?.matchedTier).toBe(MatchedTier.T_3OF3);
      expect(res?.appliedMultiplier.toFixed(2)).toBe('20000.00');
      expect(res?.wonAmount.toFixed(2)).toBe('100000.00');
    });

    it('evalúa 2-de-3 activo vs desactivado (tripletaTwoOfThreeMultiplier = 0)', () => {
      const result = { firstPrize: '00', secondPrize: '05', thirdPrize: '99' };

      const active = evaluateTicketItem(
        { betType: BetType.TRIPLETA, numbers: ['00', '05', '88'], betAmount: '10' },
        result,
        { ...DEFAULT_PAYOUT, tripletaTwoOfThreeMultiplier: '100.00' },
      );
      expect(active?.status).toBe(TicketItemStatus.WON);
      expect(active?.matchedTier).toBe(MatchedTier.T_2OF3);
      expect(active?.wonAmount.toFixed(2)).toBe('1000.00');

      const disabled = evaluateTicketItem(
        { betType: BetType.TRIPLETA, numbers: ['00', '05', '88'], betAmount: '10' },
        result,
        { ...DEFAULT_PAYOUT, tripletaTwoOfThreeMultiplier: '0.00' },
      );
      expect(disabled?.status).toBe(TicketItemStatus.LOST);
      expect(disabled?.matchedTier).toBeNull();
      expect(disabled?.wonAmount.toFixed(2)).toBe('0.00');
    });

    it('consumo multiconjunto: 12-12-34 sobre [12, 34, 56] solo acierta 2-de-3 (no 3-de-3)', () => {
      const twoHits = evaluateTicketItem(
        { betType: BetType.TRIPLETA, numbers: ['12', '12', '34'], betAmount: '10' },
        { firstPrize: '12', secondPrize: '34', thirdPrize: '56' },
        DEFAULT_PAYOUT,
      );
      expect(twoHits?.status).toBe(TicketItemStatus.WON);
      expect(twoHits?.matchedTier).toBe(MatchedTier.T_2OF3);
      expect(twoHits?.wonAmount.toFixed(2)).toBe('1000.00');

      const threeHits = evaluateTicketItem(
        { betType: BetType.TRIPLETA, numbers: ['12', '12', '34'], betAmount: '10' },
        { firstPrize: '12', secondPrize: '12', thirdPrize: '34' },
        DEFAULT_PAYOUT,
      );
      expect(threeHits?.matchedTier).toBe(MatchedTier.T_3OF3);
      expect(threeHits?.wonAmount.toFixed(2)).toBe('200000.00');
    });
  });

  describe('SUPER_PALE', () => {
    it('retorna null mientras falte el resultado del segundo sorteo', () => {
      const pending = evaluateTicketItem(
        { betType: BetType.SUPER_PALE, numbers: ['00', '25'], betAmount: '25' },
        { firstPrize: '00', secondPrize: '10', thirdPrize: '20' },
        DEFAULT_PAYOUT,
        null,
      );
      expect(pending).toBeNull();
    });

    it('evalúa cruce de 1ra entre ambos sorteos en cualquier orden', () => {
      const won = evaluateTicketItem(
        { betType: BetType.SUPER_PALE, numbers: ['25', '00'], betAmount: '20' },
        { firstPrize: '00', secondPrize: '99', thirdPrize: '88' },
        DEFAULT_PAYOUT,
        { firstPrize: '25', secondPrize: '11', thirdPrize: '22' },
      );
      expect(won?.status).toBe(TicketItemStatus.WON);
      expect(won?.matchedTier).toBe(MatchedTier.SP_1ST);
      expect(won?.appliedMultiplier.toFixed(2)).toBe('1500.00');
      expect(won?.wonAmount.toFixed(2)).toBe('30000.00');

      const lostSecondPrize = evaluateTicketItem(
        { betType: BetType.SUPER_PALE, numbers: ['25', '00'], betAmount: '20' },
        { firstPrize: '00', secondPrize: '25', thirdPrize: '88' },
        DEFAULT_PAYOUT,
        { firstPrize: '77', secondPrize: '25', thirdPrize: '22' },
      );
      expect(lostSecondPrize?.status).toBe(TicketItemStatus.LOST);
      expect(lostSecondPrize?.wonAmount.toFixed(2)).toBe('0.00');
    });
  });

  describe('computeTicketAggregate', () => {
    it('calcula PENDING, PARTIAL, WINNER, LOSER y respeta estado terminal PAID', () => {
      const pending = computeTicketAggregate(TicketStatus.PENDING, [
        { status: TicketItemStatus.PENDING, wonAmount: '0' },
        { status: TicketItemStatus.LOST, wonAmount: '0' },
      ]);
      expect(pending.status).toBe(TicketStatus.PENDING);
      expect(pending.totalWonAmount.toFixed(2)).toBe('0.00');

      const partial = computeTicketAggregate(TicketStatus.PENDING, [
        { status: TicketItemStatus.WON, wonAmount: '600.00' },
        { status: TicketItemStatus.PENDING, wonAmount: '0' },
      ]);
      expect(partial.status).toBe(TicketStatus.PARTIAL);
      expect(partial.totalWonAmount.toFixed(2)).toBe('600.00');

      const winner = computeTicketAggregate(TicketStatus.PARTIAL, [
        { status: TicketItemStatus.WON, wonAmount: '600.00' },
        { status: TicketItemStatus.WON, wonAmount: '400.00' },
        { status: TicketItemStatus.LOST, wonAmount: '0' },
      ]);
      expect(winner.status).toBe(TicketStatus.WINNER);
      expect(winner.totalWonAmount.toFixed(2)).toBe('1000.00');

      const loser = computeTicketAggregate(TicketStatus.PENDING, [
        { status: TicketItemStatus.LOST, wonAmount: '0' },
        { status: TicketItemStatus.LOST, wonAmount: '0' },
      ]);
      expect(loser.status).toBe(TicketStatus.LOSER);
      expect(loser.totalWonAmount.toFixed(2)).toBe('0.00');

      const paid = computeTicketAggregate(TicketStatus.PAID, [
        { status: TicketItemStatus.LOST, wonAmount: '0' },
      ]);
      expect(paid.status).toBe(TicketStatus.PAID);
      expect(paid.totalWonAmount.eq(new Prisma.Decimal(0))).toBe(true);
    });
  });

  describe('signTicketQr & verifyTicketQr', () => {
    const SECRET = 'super-secret-ticket-qr-key-for-vitest-32chars';

    it('genera payload canónico de 5 campos y valida firma legítima', () => {
      const signed = signTicketQr('BNK-7X4K-9M2P', 15000, 1764768000, SECRET);
      const parts = signed.qrPayload.split('|');
      expect(parts).toHaveLength(5);
      expect(parts[0]).toBe('v1');
      expect(parts[1]).toBe('BNK-7X4K-9M2P');
      expect(parts[2]).toBe('15000');
      expect(parts[3]).toBe('1764768000');
      expect(parts[4]).toHaveLength(16);

      const verified = verifyTicketQr(signed.qrPayload, SECRET);
      expect(verified.valid).toBe(true);
      expect(verified.ticketCode).toBe('BNK-7X4K-9M2P');
    });

    it('rechaza QR alterado, secreto distinto o formato inválido', () => {
      const signed = signTicketQr('BNK-7X4K-9M2P', 15000, 1764768000, SECRET);
      const alteredAmount = signed.qrPayload.replace('|15000|', '|99999|');
      expect(verifyTicketQr(alteredAmount, SECRET).valid).toBe(false);
      expect(verifyTicketQr(signed.qrPayload, 'wrong-secret-key').valid).toBe(false);
      expect(verifyTicketQr('v2|BNK-7X4K-9M2P|15000|1764768000|abcdef1234567890', SECRET).valid).toBe(false);
      expect(verifyTicketQr('invalid-payload', SECRET).valid).toBe(false);
    });
  });
});
