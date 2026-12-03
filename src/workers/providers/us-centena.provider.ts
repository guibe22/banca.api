import type { LotteryDraw } from '@prisma/client';
import * as cheerio from 'cheerio';
import { logger } from '../../config/logger.js';
import { ProviderCircuitBreaker } from '../circuit-breaker.js';
import { parseDrawSourceConfig } from './types.js';

export const nyGovCircuitBreaker = new ProviderCircuitBreaker(5, 120_000);
export const lotteryUsaCircuitBreaker = new ProviderCircuitBreaker(5, 120_000);

const DEFAULT_NY_GOV_ENDPOINT = 'https://data.ny.gov/resource/hsys-3def.json';

/**
 * Validación cruzada de centena US (Pick 3 / Numbers):
 * Exige exactamente 3 dígitos (`d0 d1 d2`) y verifica que `d1 + d2 === expectedFirstPrize`
 * antes de aceptar `centena = d0`.
 */
export function extractVerifiedCentena(
  threeDigitRaw: string,
  expectedFirstPrize?: string | null,
): string | null {
  const digits = threeDigitRaw.replace(/\D/g, '');
  if (digits.length !== 3) return null;
  const centena = digits[0];
  const lastTwo = digits.slice(1, 3);
  if (expectedFirstPrize && lastTwo !== expectedFirstPrize) {
    return null;
  }
  return centena;
}

/**
 * Obtiene la centena oficial del Estado de Nueva York (`data.ny.gov`) con validación cruzada.
 * Uso exclusivo backend (nunca se expone ni se llama desde la app móvil).
 */
export async function fetchNyGovCentena(
  draw: LotteryDraw,
  drawDateStr: string,
  expectedFirstPrize?: string | null,
  breaker: ProviderCircuitBreaker = nyGovCircuitBreaker,
): Promise<string | null> {
  const cfg = parseDrawSourceConfig(draw.sourceConfig);
  if (!cfg.nyGovField) return null;

  const endpoint = cfg.nyGovEndpoint ?? DEFAULT_NY_GOV_ENDPOINT;
  const url = `${endpoint}?$limit=10&$order=draw_date%20DESC`;

  try {
    const rows = await breaker.exec(async () => {
      const res = await fetch(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'BancaRD-ResultsWorker/1.0',
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`DATA_NY_GOV_HTTP_${res.status}`);
      return (await res.json()) as Array<Record<string, unknown>>;
    });

    for (const row of rows) {
      const rowDate = typeof row.draw_date === 'string' ? row.draw_date.slice(0, 10) : '';
      if (rowDate !== drawDateStr) continue;
      const rawVal = row[cfg.nyGovField];
      if (rawVal === null || rawVal === undefined) continue;
      const rawStr = String(rawVal).trim().padStart(3, '0');
      const verified = extractVerifiedCentena(rawStr, expectedFirstPrize);
      if (verified) return verified;
    }
  } catch (err) {
    logger.warn({ err, drawSlug: draw.slug, drawDateStr }, 'Error consultando centena en data.ny.gov');
  }

  return null;
}

function parseLotteryUsaDate(text: string): string | null {
  const parsed = new Date(text.trim());
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 10);
}

/**
 * Parsea el HTML de `lotteryusa.com` (`tr.c-draw-card` / `li.c-ball`) buscando el sorteo
 * de `drawDateStr` y valida cruzadamente la centena contra `expectedFirstPrize`.
 */
export function parseLotteryUsaCentenaHtml(
  html: string,
  drawDateStr: string,
  expectedFirstPrize?: string | null,
): string | null {
  const $ = cheerio.load(html);
  let matchedCentena: string | null = null;

  $('tr.c-draw-card, .c-draw-card').each((_idx, el) => {
    if (matchedCentena) return;
    const card = $(el);
    const timeEl = card.find('time').first();
    const datetimeAttr = timeEl.attr('datetime');
    const dateText = datetimeAttr ?? timeEl.text() ?? card.find('.c-draw-card__date').text();
    const cardDate = dateText ? parseLotteryUsaDate(dateText) : null;
    if (cardDate && cardDate !== drawDateStr) return;

    const digits: string[] = [];
    card.find('li.c-ball, .c-ball').each((_bIdx, ballEl) => {
      const val = $(ballEl).text().trim();
      if (/^\d$/.test(val) && digits.length < 3) {
        digits.push(val);
      }
    });

    if (digits.length === 3) {
      const verified = extractVerifiedCentena(digits.join(''), expectedFirstPrize);
      if (verified) {
        matchedCentena = verified;
      }
    }
  });

  return matchedCentena;
}

/**
 * Obtiene centena desde `lotteryusa.com` (backend only) con validación cruzada contra `firstPrize`.
 */
export async function fetchLotteryUsaCentena(
  draw: LotteryDraw,
  drawDateStr: string,
  expectedFirstPrize?: string | null,
  breaker: ProviderCircuitBreaker = lotteryUsaCircuitBreaker,
): Promise<string | null> {
  const cfg = parseDrawSourceConfig(draw.sourceConfig);
  if (!cfg.lotteryUsaUrl) return null;

  try {
    const html = await breaker.exec(async () => {
      const res = await fetch(cfg.lotteryUsaUrl!, {
        headers: {
          Accept: 'text/html,application/xhtml+xml',
          'User-Agent': 'BancaRD-ResultsWorker/1.0',
        },
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) throw new Error(`LOTTERY_USA_HTTP_${res.status}`);
      return await res.text();
    });

    return parseLotteryUsaCentenaHtml(html, drawDateStr, expectedFirstPrize);
  } catch (err) {
    logger.warn({ err, drawSlug: draw.slug, drawDateStr }, 'Error consultando centena en lotteryusa.com');
    return null;
  }
}

/**
 * Resuelve la centena para sorteos US (`hasCentena = true`):
 * intenta primero la API oficial `data.ny.gov` (si está configurada) y luego `lotteryusa.com`.
 */
export async function resolveUsCentena(
  draw: LotteryDraw,
  drawDateStr: string,
  expectedFirstPrize: string,
): Promise<{ centena: string; provider: 'DATA_NY_GOV' | 'LOTTERY_USA' } | null> {
  if (!draw.hasCentena) return null;

  const nyCentena = await fetchNyGovCentena(draw, drawDateStr, expectedFirstPrize);
  if (nyCentena) {
    return { centena: nyCentena, provider: 'DATA_NY_GOV' };
  }

  const usaCentena = await fetchLotteryUsaCentena(draw, drawDateStr, expectedFirstPrize);
  if (usaCentena) {
    return { centena: usaCentena, provider: 'LOTTERY_USA' };
  }

  return null;
}
