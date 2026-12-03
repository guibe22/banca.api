import { DevicePlatform } from '@prisma/client';
import { z } from 'zod';
import { BadRequestError } from '../../shared/errors/custom.error.js';

export const deviceHeadersSchema = z.object({
  deviceId: z.string().trim().min(8).max(128),
  model: z.string().trim().max(120).optional(),
  osVersion: z.string().trim().max(64).optional(),
  appVersion: z.string().trim().max(32).optional(),
  deviceName: z.string().trim().max(120).optional(),
  platform: z.nativeEnum(DevicePlatform).optional(),
});

export type DeviceContext = z.infer<typeof deviceHeadersSchema>;

function inferPlatform(osHeader?: string, clientHeader?: string): DevicePlatform {
  if (clientHeader?.toLowerCase() === 'panel-web') return DevicePlatform.WEB;
  const os = (osHeader ?? '').toLowerCase();
  if (os.includes('ios') || os.includes('iphone') || os.includes('ipad')) return DevicePlatform.IOS;
  if (os.includes('web') || os.includes('browser')) return DevicePlatform.WEB;
  return DevicePlatform.ANDROID;
}

export function extractDeviceHeaders(
  headers: Record<string, string | string[] | undefined>,
): DeviceContext {
  const pick = (key: string) => {
    const val = headers[key];
    return Array.isArray(val) ? val[0] : val;
  };
  const osHeader = pick('x-device-os');
  const parsed = deviceHeadersSchema.safeParse({
    deviceId: pick('x-device-id'),
    model: pick('x-device-model'),
    osVersion: osHeader,
    appVersion: pick('x-app-version'),
    deviceName: pick('x-device-name'),
    platform: pick('x-device-platform')?.toUpperCase() as DevicePlatform | undefined,
  });
  if (!parsed.success) {
    throw new BadRequestError('Header X-Device-Id inválido o ausente', {
      code: 'DEVICE_HEADERS_REQUIRED',
      errors: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }
  return {
    ...parsed.data,
    platform: parsed.data.platform ?? inferPlatform(osHeader, pick('x-cliente')),
  };
}
