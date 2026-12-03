import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

export type ExpoPushSender = (
  tokens: string[],
  title: string,
  body: string,
  data?: Record<string, unknown>,
) => Promise<void>;

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const EXPO_TOKEN_RE = /^Expo(nent)?PushToken\[.+\]$/;
const CHUNK_SIZE = 100;

export function isValidExpoPushToken(token: string): boolean {
  return EXPO_TOKEN_RE.test(token.trim());
}

/**
 * Envía notificaciones push en lotes seguros a Expo Push API sin propagar fallos de red
 * que interrumpan el worker de liquidación de resultados.
 */
export async function sendExpoPush(
  tokens: string[],
  title: string,
  body: string,
  data: Record<string, unknown> = {},
): Promise<void> {
  const validTokens = Array.from(
    new Set(tokens.map((t) => t.trim()).filter((t) => isValidExpoPushToken(t))),
  );
  if (validTokens.length === 0) return;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (env.EXPO_ACCESS_TOKEN) {
    headers.Authorization = `Bearer ${env.EXPO_ACCESS_TOKEN}`;
  }

  for (let i = 0; i < validTokens.length; i += CHUNK_SIZE) {
    const chunk = validTokens.slice(i, i + CHUNK_SIZE);
    const messages = chunk.map((to) => ({
      to,
      sound: 'default',
      title,
      body,
      data,
    }));

    try {
      const response = await fetch(EXPO_PUSH_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify(messages),
        signal: AbortSignal.timeout(10_000),
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        logger.warn(
          { status: response.status, body: text.slice(0, 300), count: chunk.length },
          'Expo Push API respondió con error HTTP',
        );
      }
    } catch (err) {
      logger.warn({ err, count: chunk.length }, 'Error enviando notificaciones vía Expo Push API');
    }
  }
}
