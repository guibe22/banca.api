import rateLimit from 'express-rate-limit';
import { env } from '../config/env.js';

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

export const apiRateLimit = rateLimit({
  windowMs: FIFTEEN_MINUTES_MS,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.NODE_ENV === 'test',
  message: {
    success: false,
    code: 'RATE_LIMIT_EXCEEDED',
    message: 'Demasiadas solicitudes desde esta IP. Intenta nuevamente en unos minutos.',
  },
});

export const authRateLimit = rateLimit({
  windowMs: FIFTEEN_MINUTES_MS,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.NODE_ENV === 'test',
  message: {
    success: false,
    code: 'RATE_LIMIT_EXCEEDED',
    message: 'Demasiados intentos de autenticación. Espera unos minutos e intenta de nuevo.',
  },
});
