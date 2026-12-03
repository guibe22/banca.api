export type ResultProviderName =
  | 'CONECTATE'
  | 'LOTERIAS_DOMINICANAS'
  | 'DATA_NY_GOV'
  | 'LOTTERY_USA'
  | 'MANUAL_ADMIN';

export interface NormalizedDrawPayload {
  provider: ResultProviderName;
  drawDateStr: string;
  balls: string[];
  centena?: string | null;
}

export interface DrawSourceConfig {
  conectateSlug?: string;
  conectateGameId?: number | string;
  loteriasDominicanasPath?: string;
  lotteryUsaUrl?: string;
  nyGovEndpoint?: string;
  nyGovField?: string;
}

export function parseDrawSourceConfig(raw: unknown): DrawSourceConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return raw as DrawSourceConfig;
}
