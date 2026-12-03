import cron, { type ScheduledTask } from 'node-cron';

/**
 * Zona horaria del negocio (República Dominicana, AST UTC-4 fijo todo el año).
 * Importar este archivo en la línea 1 de `src/server.ts`.
 */
export const ZONA_HORARIA_NEGOCIO = 'America/Santo_Domingo';

if (!process.env.TZ) {
  process.env.TZ = ZONA_HORARIA_NEGOCIO;
}

export const OPCIONES_CRON = {
  timezone: ZONA_HORARIA_NEGOCIO,
} as const;

/** Programa una tarea `node-cron` siempre bajo `America/Santo_Domingo`. */
export function programarCron(expresion: string, tarea: () => void | Promise<void>): ScheduledTask {
  return cron.schedule(expresion, tarea, OPCIONES_CRON);
}
