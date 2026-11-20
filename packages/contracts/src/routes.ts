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
  const hasExplicitGroups =
    /^[A-Za-z0-9_.:-]{1,128}$/.test(route.sourceGroupId) &&
    /^[A-Za-z0-9_.:-]{1,128}$/.test(route.destGroupId);

  if (!hasExplicitGroups) {
    return {
      valid: false,
      error: '[ROUTE_GROUP_REQUIRED] Nguồn và đích phải chỉ rõ từng nhóm.',
    };
  }

  const sameEndpoint =
    route.sourceChannel === route.destChannel &&
    route.sourceGroupId === route.destGroupId;

  if (route.mode === 'CROSS_GROUP_REPUBLISH' && sameEndpoint) {
    return {
      valid: false,
      error: `[ROUTE_CYCLE] Nguồn và đích không được trùng nhau đối với chế độ CROSS_GROUP_REPUBLISH (${route.sourceGroupId}).`,
    };
  }

  if (route.mode === 'IN_GROUP_REPLY' && !sameEndpoint) {
    return {
      valid: false,
      error: '[REPLY_GROUP_MISMATCH] Chế độ trả lời chỉ dùng trong đúng nhóm nguồn.',
    };
  }

  return { valid: true };
}
