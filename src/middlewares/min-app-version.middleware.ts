import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../config/database.js';
import { env } from '../config/env.js';
import { UpgradeRequiredError } from '../shared/errors/custom.error.js';

const CACHE_TTL_MS = 60_000;
let cachedMinVersion: { value: string | null; fetchedAt: number } | null = null;

export function invalidateMinAppVersionCache(): void {
  cachedMinVersion = null;
}

function parseSemver(version: string): [number, number, number] | null {
  const cleaned = version.trim().replace(/^v/i, '').split('-')[0];
  const parts = cleaned.split('.');
  if (parts.length < 2 || parts.length > 3) return null;
  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (nums.some((n) => Number.isNaN(n) || n < 0)) return null;
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0];
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

async function getMinAppVersion(): Promise<string | null> {
  const now = Date.now();
  if (cachedMinVersion && now - cachedMinVersion.fetchedAt < CACHE_TTL_MS) {
    return cachedMinVersion.value;
  }
  const config = await prisma.systemConfig.findUnique({
    where: { id: 'default' },
    select: { minAppVersion: true },
  });
  const value = config?.minAppVersion ?? null;
  cachedMinVersion = { value, fetchedAt: now };
  return value;
}

export async function requireMinAppVersion(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const clientHeader = req.headers['x-cliente'];
    const client = (Array.isArray(clientHeader) ? clientHeader[0] : clientHeader)?.toLowerCase();
    if (client === 'panel-web') {
      return next();
    }

    const versionHeader = req.headers['x-app-version'];
    const currentVersion = Array.isArray(versionHeader) ? versionHeader[0] : versionHeader;
    if (!currentVersion || !currentVersion.trim()) {
      return next();
    }

    const minAppVersion = await getMinAppVersion();
    if (!minAppVersion) {
      return next();
    }

    if (compareSemver(currentVersion, minAppVersion) < 0) {
      throw new UpgradeRequiredError(
        `Tu versión de la app (${currentVersion}) es obsoleta. Actualiza a ${minAppVersion} o superior.`,
        {
          code: 'APP_UPDATE_REQUIRED',
          details: {
            minAppVersion,
            currentVersion: currentVersion.trim(),
            storeUrl: env.APP_STORE_URL,
          },
        },
      );
    }

    return next();
  } catch (err) {
    return next(err);
  }
}
