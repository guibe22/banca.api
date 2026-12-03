import type { LotteryDraw } from '@prisma/client';

export const AST_TIMEZONE = 'America/Santo_Domingo';
const AST_OFFSET_MS = 4 * 3_600_000;
const MS_PER_DAY = 86_400_000;

const WEEKDAY_ISO: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

export interface LocalDateIsoDay {
  dateStr: string;
  isoDay: number;
}

/**
 * Convierte fecha local YYYY-MM-DD + HH:mm en cualquier zona horaria IANA
 * (ej. America/New_York con DST real EDT/EST) a instante UTC exacto en dos pasos.
 */
export function zonedTimeToUtc(dateStr: string, hhmm: string, timeZone: string): Date {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  const offsetAt = (d: Date): number => {
    const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
    const utcFromLocal = Date.UTC(
      Number(p.year),
      Number(p.month) - 1,
      Number(p.day),
      Number(p.hour) % 24,
      Number(p.minute),
      Number(p.second),
    );
    return utcFromLocal - d.getTime();
  };

  const base = new Date(`${dateStr}T${hhmm}:00.000Z`);
  const first = new Date(base.getTime() - offsetAt(base));
  return new Date(base.getTime() - offsetAt(first));
}

/** Obtiene fecha local (YYYY-MM-DD) y día ISO-8601 (1=Lun..7=Dom) en una TZ IANA. */
export function getLocalDateAndIsoDay(d: Date, timeZone: string): LocalDateIsoDay {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
    })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return {
    dateStr: `${parts.year}-${parts.month}-${parts.day}`,
    isoDay: WEEKDAY_ISO[parts.weekday] ?? 1,
  };
}

/** Fecha operativa YYYY-MM-DD en America/Santo_Domingo (UTC-4 fijo). */
export function getAstDateString(now = new Date()): string {
  return new Date(now.getTime() - AST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Fecha operativa en America/Santo_Domingo como Date UTC 00:00:00 para columnas @db.Date. */
export function getAstBusinessDate(now = new Date()): Date {
  return new Date(`${getAstDateString(now)}T00:00:00.000Z`);
}

/** Convierte una fecha YYYY-MM-DD en Date UTC 00:00:00 para columnas @db.Date. */
export function parseDateOnlyUtc(dateStr: string): Date {
  return new Date(`${dateStr}T00:00:00.000Z`);
}

/** Día de la semana ISO-8601 (1=Lun..7=Dom) para una fecha calendario YYYY-MM-DD. */
export function getIsoDayForDateStr(dateStr: string): number {
  const d = new Date(`${dateStr}T12:00:00.000Z`);
  const day = d.getUTCDay();
  return day === 0 ? 7 : day;
}

export type DrawScheduleFields = Pick<
  LotteryDraw,
  | 'drawTime'
  | 'sundayDrawTime'
  | 'sourceTimezone'
  | 'sourceDrawTime'
  | 'cutoffMinutesBeforeDraw'
  | 'daysOfWeek'
>;

/**
 * Calcula los instantes UTC exactos de sorteo y cierre de ventas para un sorteo y fecha YYYY-MM-DD.
 * Respeta DST en `sourceTimezone` (ej. America/New_York) y horario dominical RD (`sundayDrawTime`).
 */
export function getDrawCloseUtc(
  draw: Pick<
    LotteryDraw,
    'drawTime' | 'sundayDrawTime' | 'sourceTimezone' | 'sourceDrawTime' | 'cutoffMinutesBeforeDraw'
  >,
  drawDateStr: string,
): { drawUtc: Date; closeUtc: Date; timeZone: string; hhmm: string } {
  const isoDay = getIsoDayForDateStr(drawDateStr);
  const useSourceTz = draw.sourceTimezone !== AST_TIMEZONE && Boolean(draw.sourceDrawTime);
  const timeZone = useSourceTz ? draw.sourceTimezone : AST_TIMEZONE;
  const hhmm = useSourceTz
    ? draw.sourceDrawTime!
    : isoDay === 7 && draw.sundayDrawTime
      ? draw.sundayDrawTime
      : draw.drawTime;

  const drawUtc = zonedTimeToUtc(drawDateStr, hhmm, timeZone);
  const closeUtc = new Date(drawUtc.getTime() - draw.cutoffMinutesBeforeDraw * 60_000);
  return { drawUtc, closeUtc, timeZone, hhmm };
}

/**
 * Determina si un sorteo está dentro de la ventana de polling activo `[drawUtc - 2m, drawUtc + 45m]`.
 * Evalúa `offsetDays` [-1, 0, 1] en `sourceTimezone` para cubrir cruces de medianoche EST→AST
 * (ej. Georgia Noche 23:34 EST = 00:34 AST del día siguiente).
 */
export function isDrawInPollingWindow(
  draw: Pick<LotteryDraw, 'daysOfWeek' | 'drawTime' | 'sundayDrawTime' | 'sourceTimezone' | 'sourceDrawTime'>,
  now = new Date(),
): { active: boolean; drawDateStr: string; drawUtc?: Date } {
  const useSourceTz = draw.sourceTimezone !== AST_TIMEZONE && Boolean(draw.sourceDrawTime);
  const tz = useSourceTz ? draw.sourceTimezone : AST_TIMEZONE;
  const today = getLocalDateAndIsoDay(now, tz);

  for (const offsetDays of [-1, 0, 1]) {
    const candidate = getLocalDateAndIsoDay(new Date(now.getTime() + offsetDays * MS_PER_DAY), tz);
    if (!draw.daysOfWeek.includes(candidate.isoDay)) continue;
    const hhmm = useSourceTz
      ? draw.sourceDrawTime!
      : candidate.isoDay === 7 && draw.sundayDrawTime
        ? draw.sundayDrawTime
        : draw.drawTime;
    const drawUtc = zonedTimeToUtc(candidate.dateStr, hhmm, tz);
    const diffMs = now.getTime() - drawUtc.getTime();
    if (diffMs >= -2 * 60_000 && diffMs <= 45 * 60_000) {
      return { active: true, drawDateStr: candidate.dateStr, drawUtc };
    }
  }

  return { active: false, drawDateStr: today.dateStr };
}

/** Evalúa si un sorteo está abierto para venta en la fecha dada respecto al instante `at`. */
export function isDrawOpenForSale(
  draw: DrawScheduleFields,
  drawDateStr: string,
  at = new Date(),
): {
  open: boolean;
  drawUtc: Date;
  closeUtc: Date;
  secondsToClose: number;
  isScheduledDay: boolean;
} {
  const isoDay = getIsoDayForDateStr(drawDateStr);
  const isScheduledDay = draw.daysOfWeek.includes(isoDay);
  const { drawUtc, closeUtc } = getDrawCloseUtc(draw, drawDateStr);
  const secondsToClose = Math.floor((closeUtc.getTime() - at.getTime()) / 1000);
  return {
    open: isScheduledDay && at.getTime() < closeUtc.getTime(),
    drawUtc,
    closeUtc,
    secondsToClose: Math.max(0, secondsToClose),
    isScheduledDay,
  };
}
