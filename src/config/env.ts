import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const isProd = process.env.NODE_ENV === 'production';

const DEV_DATABASE_URL = 'postgresql://postgres:postgres@localhost:5432/banca_rd?schema=public';
const DEV_JWT_SECRET = 'dev-banca-rd-jwt-secret-change-me-in-production-32chars';
const DEV_JWT_REFRESH_SECRET = 'dev-banca-rd-refresh-secret-change-me-in-production-32chars';
const DEV_TICKET_QR_SECRET = 'dev-banca-rd-ticket-qr-secret-change-me-in-production';

const envSchema = z
  .object({
    PORT: z.coerce.number().int().positive().default(3030),
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default(process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
    TZ: z.string().default('America/Santo_Domingo'),

    DATABASE_URL: z
      .string()
      .url()
      .default(isProd ? (undefined as unknown as string) : DEV_DATABASE_URL),

    JWT_SECRET: z
      .string()
      .min(32)
      .default(isProd ? (undefined as unknown as string) : DEV_JWT_SECRET),
    JWT_EXPIRES_IN: z.string().default('15m'),

    JWT_REFRESH_SECRET: z
      .string()
      .min(32)
      .default(isProd ? (undefined as unknown as string) : DEV_JWT_REFRESH_SECRET),
    JWT_REFRESH_EXPIRES_IN: z.string().default('7d'),

    TICKET_QR_SECRET: z
      .string()
      .min(32)
      .default(isProd ? (undefined as unknown as string) : DEV_TICKET_QR_SECRET),

    CORS_ORIGINS: z.string().optional(),
    PANEL_WEB_URL: z.string().url().default('https://banca.galvezwilber.com'),
    APP_STORE_URL: z
      .string()
      .url()
      .default('https://play.google.com/store/apps/details?id=com.bancard.app'),

    REVENUECAT_WEBHOOK_SECRET: z.string().optional(),
    REVENUECAT_ANDROID_API_KEY: z.string().optional(),
    REVENUECAT_SECRET_API_KEY: z.string().optional(),
    REVENUECAT_PROJECT_ID: z.string().optional(),

    EXPO_ACCESS_TOKEN: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === 'production') {
      if (/change-me/i.test(data.JWT_SECRET)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_SECRET'],
          message: 'JWT_SECRET no puede usar un valor placeholder en producción.',
        });
      }
      if (/change-me/i.test(data.JWT_REFRESH_SECRET)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_REFRESH_SECRET'],
          message: 'JWT_REFRESH_SECRET no puede usar un valor placeholder en producción.',
        });
      }
      if (/change-me/i.test(data.TICKET_QR_SECRET)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['TICKET_QR_SECRET'],
          message: 'TICKET_QR_SECRET no puede usar un valor placeholder en producción.',
        });
      }
    }
  });

function parseEnv() {
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    console.error('Error de validación en variables de entorno:', result.error.format());
    process.exit(1);
  }
  return result.data;
}

export const env = parseEnv();
export type Env = typeof env;
