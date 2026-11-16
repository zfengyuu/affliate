/**
 * Bòn Bon Automation — Shared Contracts: Route Safety & Evaluation
 * Schema Version: 1
 */

import type { ChannelType, RouteMode } from './enums.ts';

export interface RouteValidationConstraint {
  sourceChannel: ChannelType;
  sourceGroupId: string;
  destChannel: ChannelType;
  destGroupId: string;
  mode: RouteMode;
}

/**
 * Validates whether a proposed route creates an illegal cycle or violates route constraints.
 * Rule: Source group must be distinct from destination group for cross-group republish.
 */
export function validateRouteSafety(route: RouteValidationConstraint): {
  valid: boolean;
  error?: string;
} {
  if (
    route.mode === 'CROSS_GROUP_REPUBLISH' &&
    route.sourceChannel === route.destChannel &&
    route.sourceGroupId === route.destGroupId
  ) {
    return {
      valid: false,
      error: `[ROUTE_CYCLE] Nguồn và đích không được trùng nhau đối với chế độ CROSS_GROUP_REPUBLISH (${route.sourceGroupId}).`,
    };
  }

  return { valid: true };
}
