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
 * Validates whether a string conforms to the ISO 8601 UTC timestamp format.
 */
export function isValidIsoUtcTimestamp(value: string): value is IsoUtcTimestamp {
  if (typeof value !== 'string') return false;
  // Match standard ISO 8601 UTC format ending with Z or +00:00
  const isoUtcRegex = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$/;
  if (!isoUtcRegex.test(value)) return false;
  const d = new Date(value);
  return !isNaN(d.getTime());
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
