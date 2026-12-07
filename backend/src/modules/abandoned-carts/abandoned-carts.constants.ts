export const ABANDONED_CARTS_QUEUE = 'abandoned-carts';

export const ABANDONED_CARTS_JOBS = {
  SCAN_ABANDONED: 'scan-abandoned-carts',
} as const;

export const DEFAULT_ABANDONED_INACTIVE_MINUTES = 180; // 3 horas (HU-29)
export const RECOVERY_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 días
