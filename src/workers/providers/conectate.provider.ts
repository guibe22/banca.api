import type { LotteryDraw } from '@prisma/client';
import { logger } from '../../config/logger.js';
import { ProviderCircuitBreaker } from '../circuit-breaker.js';
import { parseDrawSourceConfig, type NormalizedDrawPayload } from './types.js';

const CONECTATE_BASE_URL = 'https://api.conectate.com.do/conectate/sessions';

export const conectateCircuitBreaker = new ProviderCircuitBreaker(5, 120_000);

interface ConectateGame {
  id?: number | string;
  name?: string;
  slug?: string;
  seo?: { url?: string };
  url?: string;
}

interface ConectateSession {
  id?: number | string;
  date?: string;
  score?: unknown;
  game?: ConectateGame;
  game_id?: number | string;
}

function normalizePathKey(raw?: string | null): string | null {
  if (!raw) return null;
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/[^/]+/, '')
    .replace(/^\/+/, '')
    .replace(/^loterias\//, '')
    .replace(/\/+$/, '');
}

/**
 * Extrae bolos como strings válidos preservando "00" y "01"-"09".
 * Sanitiza arreglos anidados `score.flat()` tal como entrega Conectate.
 */
export function extractConectateBalls(rawScore: unknown): string[] {
  if (!rawScore) return [];
  const list = Array.isArray(rawScore) ? rawScore.flat(Infinity) : [rawScore];
  const balls: string[] = [];
  for (const entry of list) {
    if (entry === null || entry === undefined) continue;
    const raw = String(entry).trim();
    if (!/^\d{1,3}$/.test(raw)) continue;
    balls.push(raw.length === 1 ? raw.padStart(2, '0') : raw);
  }
  return balls;
}

function buildDrawLookup(draws: LotteryDraw[]): Map<string, LotteryDraw> {
  const map = new Map<string, LotteryDraw>();
  for (const draw of draws) {
    const cfg = parseDrawSourceConfig(draw.sourceConfig);
    const keys = [
      normalizePathKey(draw.slug),
      normalizePathKey(cfg.conectateSlug),
      ...draw.aliases.map((a) => normalizePathKey(a)),
    ].filter((k): k is string => Boolean(k));
    for (const key of keys) {
      if (!map.has(key)) map.set(key, draw);
    }
    if (cfg.conectateGameId !== undefined) {
      map.set(`id:${String(cfg.conectateGameId)}`, draw);
    }
  }
  return map;
}

function parseSessionsResponse(json: unknown): ConectateSession[] {
  if (Array.isArray(json)) return json as ConectateSession[];
  if (json && typeof json === 'object') {
    const obj = json as Record<string, unknown>;
    if (Array.isArray(obj.sessions)) return obj.sessions as ConectateSession[];
    if (Array.isArray(obj.data)) return obj.data as ConectateSession[];
    if (Array.isArray(obj.results)) return obj.results as ConectateSession[];
  }
  return [];
}

/**
 * Consulta la API JSON de Conectate para una fecha `YYYY-MM-DD` (AST = T04:00:00.000Z)
 * y retorna los resultados normalizados por `drawId`.
 */
export async function fetchConectateResults(
  draws: LotteryDraw[],
  drawDateStr: string,
  breaker: ProviderCircuitBreaker = conectateCircuitBreaker,
): Promise<Map<string, NormalizedDrawPayload>> {
  const results = new Map<string, NormalizedDrawPayload>();
  if (draws.length === 0) return results;

  const lookup = buildDrawLookup(draws);
  const url = `${CONECTATE_BASE_URL}?date=${encodeURIComponent(`${drawDateStr}T04:00:00.000Z`)}`;

  try {
    const payload = await breaker.exec(async () => {
      const res = await fetch(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'BancaRD-ResultsWorker/1.0',
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        throw new Error(`CONECTATE_HTTP_${res.status}`);
      }
      return (await res.json()) as unknown;
    });

    const sessions = parseSessionsResponse(payload);
    for (const session of sessions) {
      const sessionDate = typeof session.date === 'string' ? session.date.slice(0, 10) : '';
      if (sessionDate !== drawDateStr) continue;

      const game = session.game;
      const candidateKeys = [
        game?.id !== undefined ? `id:${String(game.id)}` : null,
        session.game_id !== undefined ? `id:${String(session.game_id)}` : null,
        normalizePathKey(game?.seo?.url),
        normalizePathKey(game?.url),
        normalizePathKey(game?.slug),
      ].filter((k): k is string => Boolean(k));

      let matchedDraw: LotteryDraw | undefined;
      for (const key of candidateKeys) {
        matchedDraw = lookup.get(key);
        if (matchedDraw) break;
      }
      if (!matchedDraw) continue;

      const balls = extractConectateBalls(session.score);
      if (balls.length < matchedDraw.expectedBallCount) continue;

      results.set(matchedDraw.id, {
        provider: 'CONECTATE',
        drawDateStr,
        balls,
      });
    }
  } catch (err) {
    logger.warn({ err, drawDateStr }, 'Fallo al consultar resultados en Conectate');
  }

  return results;
}
