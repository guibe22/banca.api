import type { LotteryDraw } from '@prisma/client';
import * as cheerio from 'cheerio';
import { logger } from '../../config/logger.js';
import { ProviderCircuitBreaker } from '../circuit-breaker.js';
import { parseDrawSourceConfig, type NormalizedDrawPayload } from './types.js';

const LOTERIAS_DOMINICANAS_BASE = 'https://loteriasdominicanas.com';

export const loteriasDominicanasCircuitBreaker = new ProviderCircuitBreaker(5, 120_000);

function toDdMmYyyy(drawDateStr: string): string {
  const [y, m, d] = drawDateStr.split('-');
  return `${d}-${m}-${y}`;
}

function normalizePathKey(raw?: string | null): string | null {
  if (!raw) return null;
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/[^/]+/, '')
    .replace(/\?.*$/, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
}

function normalizeTitle(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function matchesExpectedDate(dateText: string, drawDateStr: string): boolean {
  const clean = dateText.trim();
  if (!clean) return false;
  const [yyyy, mm, dd] = drawDateStr.split('-');
  return (
    clean.includes(`${dd}-${mm}-${yyyy}`) ||
    clean.includes(`${dd}/${mm}/${yyyy}`) ||
    clean.includes(`${dd}-${mm}`) ||
    clean.includes(`${dd}/${mm}`)
  );
}

/**
 * Parsea el HTML de `loteriasdominicanas.com` (bloques `div.game-block`) preservando "00".
 */
export function parseLoteriasDominicanasHtml(
  html: string,
  draws: LotteryDraw[],
  drawDateStr: string,
): Map<string, NormalizedDrawPayload> {
  const results = new Map<string, NormalizedDrawPayload>();
  const $ = cheerio.load(html);

  const byPath = new Map<string, LotteryDraw[]>();
  const byTitle = new Map<string, LotteryDraw>();

  for (const draw of draws) {
    const cfg = parseDrawSourceConfig(draw.sourceConfig);
    const paths = [
      normalizePathKey(cfg.loteriasDominicanasPath),
      normalizePathKey(draw.slug),
      ...draw.aliases.map((a) => normalizePathKey(a)),
    ].filter((p): p is string => Boolean(p));

    for (const p of paths) {
      const list = byPath.get(p) ?? [];
      list.push(draw);
      byPath.set(p, list);
    }

    byTitle.set(normalizeTitle(draw.name), draw);
    byTitle.set(normalizeTitle(draw.shortName), draw);
  }

  $('div.game-block').each((_idx, el) => {
    const block = $(el);
    const titleAnchor = block.find('a.game-title').first();
    const titleText = titleAnchor.text().trim();
    const href = normalizePathKey(titleAnchor.attr('href'));
    const sessionDateText = block.find('div.session-date').first().text().trim();

    if (!matchesExpectedDate(sessionDateText, drawDateStr)) return;

    const balls: string[] = [];
    block.find('span.score').each((_sIdx, scoreEl) => {
      const txt = $(scoreEl).text().trim();
      if (/^\d{1,3}$/.test(txt)) {
        balls.push(txt.length === 1 ? txt.padStart(2, '0') : txt);
      }
    });

    if (balls.length === 0) return;

    let matchedDraw: LotteryDraw | undefined;
    if (titleText) {
      matchedDraw = byTitle.get(normalizeTitle(titleText));
    }
    if (!matchedDraw && href) {
      const candidates = byPath.get(href);
      if (candidates && candidates.length === 1) {
        matchedDraw = candidates[0];
      } else if (candidates && candidates.length > 1 && titleText) {
        const normTitle = normalizeTitle(titleText);
        matchedDraw = candidates.find(
          (c) =>
            normTitle.includes(normalizeTitle(c.shortName)) ||
            normalizeTitle(c.name).includes(normTitle),
        );
      }
    }

    if (!matchedDraw || balls.length < matchedDraw.expectedBallCount) return;

    results.set(matchedDraw.id, {
      provider: 'LOTERIAS_DOMINICANAS',
      drawDateStr,
      balls,
    });
  });

  return results;
}

/**
 * Scrapea `loteriasdominicanas.com` (página principal + `/anguila` cuando hay sorteos de Anguila)
 * como proveedor secundario para consenso multi-fuente.
 */
export async function fetchLoteriasDominicanasResults(
  draws: LotteryDraw[],
  drawDateStr: string,
  breaker: ProviderCircuitBreaker = loteriasDominicanasCircuitBreaker,
): Promise<Map<string, NormalizedDrawPayload>> {
  const combined = new Map<string, NormalizedDrawPayload>();
  if (draws.length === 0) return combined;

  const ddMmYyyy = toDdMmYyyy(drawDateStr);
  const pages = [`${LOTERIAS_DOMINICANAS_BASE}/?date=${encodeURIComponent(ddMmYyyy)}`];

  const needsAnguila = draws.some((d) => {
    const cfg = parseDrawSourceConfig(d.sourceConfig);
    return (
      d.slug.startsWith('anguilla/') ||
      normalizePathKey(cfg.loteriasDominicanasPath) === 'anguila'
    );
  });
  if (needsAnguila) {
    pages.push(`${LOTERIAS_DOMINICANAS_BASE}/anguila?date=${encodeURIComponent(ddMmYyyy)}`);
  }

  for (const url of pages) {
    try {
      const html = await breaker.exec(async () => {
        const res = await fetch(url, {
          headers: {
            Accept: 'text/html,application/xhtml+xml',
            'User-Agent': 'BancaRD-ResultsWorker/1.0',
          },
          signal: AbortSignal.timeout(12_000),
        });
        if (!res.ok) {
          throw new Error(`LOTERIAS_DOMINICANAS_HTTP_${res.status}`);
        }
        return await res.text();
      });

      const pageResults = parseLoteriasDominicanasHtml(html, draws, drawDateStr);
      for (const [drawId, payload] of pageResults.entries()) {
        if (!combined.has(drawId)) {
          combined.set(drawId, payload);
        }
      }
    } catch (err) {
      logger.warn({ err, url, drawDateStr }, 'Fallo al consultar Loterías Dominicanas');
    }
  }

  return combined;
}
