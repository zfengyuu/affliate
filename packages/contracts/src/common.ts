/**
 * Bòn Bon Automation — Shared Contracts: Common Types & Utilities
 * Schema Version: 1
 */

export const SCHEMA_VERSION = 1 as const;

/**
 * ISO 8601 UTC timestamp string representation (e.g. 2026-11-16T14:47:19.000Z).
 */
export type IsoUtcTimestamp = string & { readonly __brand: unique symbol };

/**
 * Creates an IsoUtcTimestamp from a Date object or the current time.
 */
export function createIsoUtcTimestamp(date: Date = new Date()): IsoUtcTimestamp {
  return date.toISOString() as IsoUtcTimestamp;
}

/**
 * Validates whether a string conforms to the ISO 8601 UTC timestamp format
 * and corresponds to an actual, existing calendar date and time (no rollover).
 */
export function isValidIsoUtcTimestamp(value: string): value is IsoUtcTimestamp {
  if (typeof value !== 'string') return false;

  // Match ISO 8601 UTC format ending with Z or +00:00
  const isoUtcRegex = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:Z|\+00:00)$/;
  const match = value.match(isoUtcRegex);
  if (!match) return false;

  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const day = parseInt(match[3], 10);
  const hour = parseInt(match[4], 10);
  const minute = parseInt(match[5], 10);
  const second = parseInt(match[6], 10);

  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  if (hour < 0 || hour > 23) return false;
  if (minute < 0 || minute > 59) return false;
  if (second < 0 || second > 59) return false;

  // Construct UTC date and verify that components did not roll over (e.g. Feb 31 -> March 3)
  const d = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (isNaN(d.getTime())) return false;

  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day &&
    d.getUTCHours() === hour &&
    d.getUTCMinutes() === minute &&
    d.getUTCSeconds() === second
  );
}

/**
 * Standard Application Error structure for IPC & Sidecar RPC.
 */
export interface AppError {
  /** Machine-readable error code */
  code: string;
  /** Human-readable message in Vietnamese for user/admin facing */
  message: string;
  /** Safe diagnostic details without secrets */
  details?: Record<string, unknown>;
  /** Whether the operation is safe to automatically retry */
  retryable: boolean;
  /** When the error occurred */
  timestamp: IsoUtcTimestamp;
}

/**
 * Canonical Result pattern: Ok<T> | Err<E>
 */
export type AppResult<T, E = AppError> =
  | { ok: true; data: T; error?: never }
  | { ok: false; error: E; data?: never };

/**
 * Factory for Ok results.
 */
export function ok<T>(data: T): AppResult<T, never> {
  return { ok: true, data };
}

/**
 * Factory for Err results.
 */
export function err<E = AppError>(error: E): AppResult<never, E> {
  return { ok: false, error };
}

/**
 * Standard pagination query options.
 */
export interface PaginationQuery {
  limit?: number;
  offset?: number;
}

/**
 * Standard paginated response envelope.
 */
export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
}

/**
 * Base interface for traceable entities.
 */
export interface Traceable {
  trace_id: string;
  created_at: IsoUtcTimestamp;
}
