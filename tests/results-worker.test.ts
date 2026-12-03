import { describe, expect, it, vi } from 'vitest';
import type { LotteryDraw } from '@prisma/client';
import { ProviderCircuitBreaker } from '../src/workers/circuit-breaker.js';
import { extractVerifiedCentena } from '../src/workers/providers/us-centena.provider.js';
import { validateAndChecksum } from '../src/workers/results-worker.js';
import { isDrawInPollingWindow, zonedTimeToUtc } from '../src/workers/time-utils.js';

function makeDraw(overrides: Partial<LotteryDraw> = {}): LotteryDraw {
  return {
    id: 'draw-test-1',
    companyId: 'company-1',
    slug: 'americanas/georgia-noche',
    aliases: [],
    name: 'Georgia Noche',
    shortName: 'Georgia Noche',
    drawTime: '23:34',
    sundayDrawTime: null,
    sourceTimezone: 'America/New_York',
    sourceDrawTime: '23:34',
    daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
    cutoffMinutesBeforeDraw: 10,
    expectedBallCount: 3,
    ballMin: 0,
    ballMax: 99,
    hasCentena: true,
    supportsQuiniela: true,
    supportsPale: true,
    supportsTripleta: true,
    supportsSuperPale: true,
    sourceConfig: null,
    sortOrder: 1,
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    deletedBy: null,
    ...overrides,
  };
}

describe('results-worker & time-utils', () => {
  describe('zonedTimeToUtc (DST real EDT vs EST)', () => {
    it('convierte correctamente America/New_York en verano (EDT = UTC-4) e invierno (EST = UTC-5)', () => {
      const summerUtc = zonedTimeToUtc('2026-07-15', '14:30', 'America/New_York');
      expect(summerUtc.toISOString()).toBe('2026-07-15T18:30:00.000Z');

      const winterUtc = zonedTimeToUtc('2026-01-15', '14:30', 'America/New_York');
      expect(winterUtc.toISOString()).toBe('2026-01-15T19:30:00.000Z');
    });

    it('mantiene America/Santo_Domingo en UTC-4 fijo todo el año', () => {
      const summerAst = zonedTimeToUtc('2026-07-15', '21:00', 'America/Santo_Domingo');
      const winterAst = zonedTimeToUtc('2026-01-15', '21:00', 'America/Santo_Domingo');
      expect(summerAst.toISOString()).toBe('2026-07-16T01:00:00.000Z');
      expect(winterAst.toISOString()).toBe('2026-01-16T01:00:00.000Z');
    });
  });

  describe('isDrawInPollingWindow (fix medianoche EST→AST)', () => {
    it('detecta Georgia Noche (23:34 EST) cruzando medianoche hacia AST con drawDateStr del día EST correcto', () => {
      const georgiaNoche = makeDraw({
        sourceTimezone: 'America/New_York',
        sourceDrawTime: '23:34',
        drawTime: '23:34',
      });

      // 2026-01-15 23:34 EST = 2026-01-16T04:34:00Z (= 2026-01-16 00:34 AST, ya es otro día en RD)
      // 16 minutos después del sorteo: 2026-01-16T04:50:00Z (00:50 AST, 23:50 EST del 15-ene)
      const nowAfterDraw = new Date('2026-01-16T04:50:00.000Z');
      const win = isDrawInPollingWindow(georgiaNoche, nowAfterDraw);
      expect(win.active).toBe(true);
      expect(win.drawDateStr).toBe('2026-01-15');

      // También a las 00:05 EST del 16-ene (2026-01-16T05:05:00Z -> +31m post-23:34 del 15-ene)
      const nowPastEstMidnight = new Date('2026-01-16T05:05:00.000Z');
      const winPastMidnight = isDrawInPollingWindow(georgiaNoche, nowPastEstMidnight);
      expect(winPastMidnight.active).toBe(true);
      expect(winPastMidnight.drawDateStr).toBe('2026-01-15');

      // 50 minutos después (+50m > +45m): fuera de ventana
      const nowTooLate = new Date('2026-01-16T05:25:00.000Z');
      expect(isDrawInPollingWindow(georgiaNoche, nowTooLate).active).toBe(false);
    });

    it('respeta sundayDrawTime para sorteos RD en domingo', () => {
      const nacionalNoche = makeDraw({
        slug: 'nacional/quiniela',
        sourceTimezone: 'America/Santo_Domingo',
        sourceDrawTime: null,
        drawTime: '21:00',
        sundayDrawTime: '18:00',
      });

      // 2026-01-18 es domingo: 18:05 AST = 22:05 UTC -> dentro de ventana
      const sunday1805Ast = new Date('2026-01-18T22:05:00.000Z');
      const winSun = isDrawInPollingWindow(nacionalNoche, sunday1805Ast);
      expect(winSun.active).toBe(true);
      expect(winSun.drawDateStr).toBe('2026-01-18');

      // Domingo a las 21:05 AST = 2026-01-19T01:05:00Z -> fuera de ventana (el sorteo fue a las 18:00)
      const sunday2105Ast = new Date('2026-01-19T01:05:00.000Z');
      expect(isDrawInPollingWindow(nacionalNoche, sunday2105Ast).active).toBe(false);
    });
  });

  describe('validateAndChecksum & extractVerifiedCentena', () => {
    it('preserva "00", hace pad a "05", valida centena y produce checksum determinista', () => {
      const draw = makeDraw({ expectedBallCount: 3, ballMin: 0, ballMax: 99, hasCentena: true });

      const v1 = validateAndChecksum(draw, {
        provider: 'CONECTATE',
        drawDateStr: '2026-01-15',
        balls: ['00', '5', '99'],
        centena: '7',
      });
      const v2 = validateAndChecksum(draw, {
        provider: 'LOTERIAS_DOMINICANAS',
        drawDateStr: '2026-01-15',
        balls: ['00', '05', '99'],
        centena: '7',
      });

      expect(v1.firstPrize).toBe('00');
      expect(v1.secondPrize).toBe('05');
      expect(v1.thirdPrize).toBe('99');
      expect(v1.centena).toBe('7');
      expect(v1.checksum).toBe(v2.checksum);
    });

    it('rechaza bolos faltantes, malformados o fuera de rango', () => {
      const draw = makeDraw({ expectedBallCount: 3, ballMin: 0, ballMax: 99 });

      expect(() =>
        validateAndChecksum(draw, {
          provider: 'CONECTATE',
          drawDateStr: '2026-01-15',
          balls: ['00', '12'],
        }),
      ).toThrow('INSUFFICIENT_BALLS');

      expect(() =>
        validateAndChecksum(draw, {
          provider: 'CONECTATE',
          drawDateStr: '2026-01-15',
          balls: ['00', 'XX', '12'],
        }),
      ).toThrow('MALFORMED_BALL:XX');

      const restrictedDraw = makeDraw({ expectedBallCount: 3, ballMin: 1, ballMax: 40 });
      expect(() =>
        validateAndChecksum(restrictedDraw, {
          provider: 'CONECTATE',
          drawDateStr: '2026-01-15',
          balls: ['00', '10', '20'],
        }),
      ).toThrow('BALL_OUT_OF_RANGE:00');
    });

    it('valida cruzadamente centena US contra firstPrize', () => {
      expect(extractVerifiedCentena('705', '05')).toBe('7');
      expect(extractVerifiedCentena('000', '00')).toBe('0');
      expect(extractVerifiedCentena('712', '05')).toBeNull();
      expect(extractVerifiedCentena('12', '12')).toBeNull();
    });
  });

  describe('ProviderCircuitBreaker', () => {
    it('reintenta fallos transitorios y resetea contador al tener éxito', async () => {
      const cb = new ProviderCircuitBreaker(3, 5_000, { maxAttempts: 3, baseDelayMs: 0, jitterMs: 0 });
      let calls = 0;

      const value = await cb.exec(async () => {
        calls += 1;
        if (calls < 3) throw new Error('TRANSIENT');
        return 'OK';
      });

      expect(value).toBe('OK');
      expect(calls).toBe(3);
      expect(cb.getFailureCount()).toBe(0);
      expect(cb.getState()).toBe('CLOSED');
    });

    it('abre el circuito tras alcanzar threshold y bloquea llamadas durante cooldown', async () => {
      vi.useFakeTimers();
      try {
        const cb = new ProviderCircuitBreaker(2, 10_000, {
          maxAttempts: 2,
          baseDelayMs: 0,
          jitterMs: 0,
        });

        const alwaysFail = async () => {
          throw new Error('DOWN');
        };

        await expect(cb.exec(alwaysFail)).rejects.toThrow('DOWN');
        expect(cb.getState()).toBe('CLOSED');

        await expect(cb.exec(alwaysFail)).rejects.toThrow('DOWN');
        expect(cb.getState()).toBe('OPEN');

        // Durante cooldown falla inmediatamente con CIRCUIT_OPEN sin ejecutar fn
        const spy = vi.fn(async () => 'SHOULD_NOT_RUN');
        await expect(cb.exec(spy)).rejects.toThrow('CIRCUIT_OPEN');
        expect(spy).not.toHaveBeenCalled();

        // Al pasar el cooldown entra en HALF_OPEN y cierra al tener éxito
        vi.advanceTimersByTime(10_001);
        expect(cb.getState()).toBe('HALF_OPEN');

        const recovered = await cb.exec(async () => 'RECOVERED');
        expect(recovered).toBe('RECOVERED');
        expect(cb.getState()).toBe('CLOSED');
        expect(cb.getFailureCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
