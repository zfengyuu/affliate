/**
 * Bòn Bon Automation — Shared Contracts: Channel Adapters
 * Schema Version: 1
 */

import type { ChannelType, ChannelStatus } from './enums.ts';
import type { IsoUtcTimestamp } from './common.ts';

export interface ChannelCapabilities {
  channel: ChannelType;
  supportsInGroupReply: boolean;
  supportsCrossGroupRepublish: boolean;
  supportsQrLogin: boolean;
  supportsDirectCredentials: boolean;
  maxTextLength: number;
  rateLimitPerMinute: number;
  isExperimental: boolean;
}

export interface ChannelHeartbeat {
  accountId: string;
  channel: ChannelType;
  status: ChannelStatus;
  timestamp: IsoUtcTimestamp;
  metadata?: Record<string, unknown>;
}
