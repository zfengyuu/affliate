/**
 * Offline E2E Mock Environment & Telemetry Helpers
 *
 * Provides synthetic fixtures, in-memory adapters, scenario loggers,
 * and zero-network assertion guards for P07-T02 E2E flows.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import dgram from "node:dgram";
import { MockChannelAdapter } from "../../../sidecar/src/adapters/mock/mock-adapter.ts";
import type {
  MockGroupFixture,
  MockMessageFixture,
  MockSendFault,
} from "../../../sidecar/src/adapters/mock/mock-adapter.ts";
import type { Deal, Job, IsoUtcTimestamp } from "@bonbon/contracts";
import { AttributionStatus, ChannelType, JobStatus } from "@bonbon/contracts";

const fixturesDir = resolve(import.meta.dirname, "../../fixtures/chat");

export interface FailureScenario {
  name: string;
  fault: MockSendFault;
  expected_disposition: "SAFE" | "UNKNOWN_OUTCOME" | "NEVER";
  expected_outbound_count: number;
}

export function loadChatFixtures() {
  const groups: MockGroupFixture[] = JSON.parse(
    readFileSync(resolve(fixturesDir, "groups.json"), "utf8"),
  );
  const messages: MockMessageFixture[] = JSON.parse(
    readFileSync(resolve(fixturesDir, "messages.json"), "utf8"),
  );
  const injection = JSON.parse(
    readFileSync(resolve(fixturesDir, "failure-injection.json"), "utf8"),
  ) as { scenarios: FailureScenario[] };

  return { groups, messages, scenarios: injection.scenarios };
}

export interface ScenarioStepLog {
  step: string;
  timestamp: string;
  details: Record<string, unknown>;
}

export const DETERMINISTIC_TIMESTAMP = "2026-11-21T15:00:00.000Z";

export class ScenarioLogger {
  private readonly logs: ScenarioStepLog[] = [];
  public readonly name: string;

  constructor(name: string) {
    this.name = name;
  }

  log(step: string, details: Record<string, unknown> = {}): void {
    const entry: ScenarioStepLog = {
      step,
      timestamp: DETERMINISTIC_TIMESTAMP,
      details,
    };
    this.logs.push(entry);
  }

  getEntries(): readonly ScenarioStepLog[] {
    return this.logs;
  }

  formatLog(): string {
    const header = `=== SCENARIO EXECUTION LOG: ${this.name} ===\nExecuted: ${DETERMINISTIC_TIMESTAMP}\nOffline Mock Mode: ACTIVE (Zero Network / Zero External Calls)\n\n`;
    const body = this.logs
      .map(
        (entry, index) =>
          `[${entry.timestamp}] STEP ${index + 1}: ${entry.step}\n` +
          Object.entries(entry.details)
            .map(([k, v]) => `  • ${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`)
            .join("\n"),
      )
      .join("\n\n");
    return header + body + `\n\n=== END OF LOG: ${this.name} ===\n`;
  }
}

export function createE2EMockAdapter(options: {
  account_id?: string;
  send_faults?: readonly MockSendFault[];
} = {}) {
  const { groups, messages } = loadChatFixtures();
  const account_id = options.account_id ?? "mock-account-1";
  return new MockChannelAdapter({
    account_id,
    groups,
    messages,
    send_faults: options.send_faults,
  });
}

export function createSampleDeal(overrides: Partial<Deal> = {}): Deal {
  const now = "2026-11-21T12:00:00.000Z" as IsoUtcTimestamp;
  return {
    id: "deal-e2e-001",
    raw_url: "https://shopee.vn/product/12345/67890",
    canonical_url: "https://shopee.vn/product/12345/67890",
    affiliate_url: "https://s.shopee.vn/affiliate/mock67890?sub_id=sub_e2e_01",
    shop_id: "12345",
    item_id: "67890",
    title: "Áo sơ mi lụa công sở cao cấp",
    original_caption: "Áo sơ mi lụa siêu xinh giá hời 199k: https://shopee.vn/product/12345/67890",
    attribution: AttributionStatus.UNVERIFIED,
    status: JobStatus.NEEDS_REVIEW,
    variant_warning: "Kiểm tra kích thước S/M/L trước khi duyệt bài đăng.",
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

export function createSampleJob(deal: Deal, overrides: Partial<Job> = {}): Job {
  const now = "2026-11-21T12:00:00.000Z" as IsoUtcTimestamp;
  return {
    id: "job-e2e-001",
    deal_id: deal.id,
    route_id: "route-cross-group-001",
    destination_channel: ChannelType.MOCK,
    destination_account_id: "mock-account-1",
    destination_group_id: "mock-group-team",
    status: JobStatus.PENDING_REVIEW,
    payload_text: `${deal.title}\n\nGiá tham khảo: 199.000 đ\nLink đặt hàng: ${deal.affiliate_url}\n\nTiết lộ: Đây là liên kết tiếp thị liên kết; tôi có thể nhận hoa hồng nếu bạn mua hàng qua liên kết này.`,
    scheduled_at: null,
    schedule_timezone: null,
    lease_until: null,
    attempts: 0,
    last_error: null,
    sent_at: null,
    external_sent_message_id: null,
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

/** Guard that throws if any network call is attempted during offline test */
export function enforceZeroNetwork(): () => void {
  const originalFetch = globalThis.fetch;
  const originalHttpRequest = http.request;
  const originalHttpGet = http.get;
  const originalHttpsRequest = https.request;
  const originalHttpsGet = https.get;
  const originalNetConnect = net.connect;
  const originalNetCreateConnection = net.createConnection;
  const originalSocketConnect = net.Socket.prototype.connect;
  const originalTlsConnect = tls.connect;
  const originalDgramSend = dgram.Socket.prototype.send;
  const originalWebSocket = globalThis.WebSocket;
  const originalXHR = globalThis.XMLHttpRequest;
  const originalXhrOpen =
    typeof globalThis.XMLHttpRequest !== "undefined"
      ? globalThis.XMLHttpRequest.prototype.open
      : undefined;
  const originalEventSource = globalThis.EventSource;

  const throwIllegalNetwork = (method: string): never => {
    throw new Error(
      `ILLEGAL_NETWORK_ACCESS[${method}]: Offline E2E mock tests must not make network requests.`
    );
  };

  globalThis.fetch = (() => throwIllegalNetwork("fetch")) as typeof globalThis.fetch;

  if (typeof globalThis.WebSocket !== "undefined") {
    // @ts-expect-error Mocking WebSocket constructor
    globalThis.WebSocket = function () {
      throwIllegalNetwork("WebSocket");
    };
  }

  // @ts-expect-error Mocking EventSource constructor
  globalThis.EventSource = function () {
    throwIllegalNetwork("EventSource");
  };

  if (typeof globalThis.XMLHttpRequest !== "undefined") {
    globalThis.XMLHttpRequest.prototype.open = function () {
      throwIllegalNetwork("XMLHttpRequest.open");
    };
  }

  // @ts-expect-error Monkey patching http.request
  http.request = function () {
    throwIllegalNetwork("http.request");
  };
  // @ts-expect-error Monkey patching http.get
  http.get = function () {
    throwIllegalNetwork("http.get");
  };

  // @ts-expect-error Monkey patching https.request
  https.request = function () {
    throwIllegalNetwork("https.request");
  };
  // @ts-expect-error Monkey patching https.get
  https.get = function () {
    throwIllegalNetwork("https.get");
  };

  // @ts-expect-error Monkey patching net.connect
  net.connect = function () {
    throwIllegalNetwork("net.connect");
  };
  // @ts-expect-error Monkey patching net.createConnection
  net.createConnection = function () {
    throwIllegalNetwork("net.createConnection");
  };
  // @ts-expect-error Monkey patching Socket.prototype.connect
  net.Socket.prototype.connect = function () {
    throwIllegalNetwork("net.Socket.connect");
  };

  // @ts-expect-error Monkey patching tls.connect
  tls.connect = function () {
    throwIllegalNetwork("tls.connect");
  };

  // @ts-expect-error Monkey patching dgram.Socket.prototype.send
  dgram.Socket.prototype.send = function () {
    throwIllegalNetwork("dgram.send");
  };

  return () => {
    globalThis.fetch = originalFetch;
    if (typeof globalThis.WebSocket !== "undefined") {
      globalThis.WebSocket = originalWebSocket;
    }
    if (typeof originalEventSource !== "undefined") {
      globalThis.EventSource = originalEventSource;
    } else {
      // @ts-expect-error cleanup EventSource
      delete globalThis.EventSource;
    }
    if (typeof globalThis.XMLHttpRequest !== "undefined" && originalXhrOpen) {
      globalThis.XMLHttpRequest.prototype.open = originalXhrOpen;
    }
    http.request = originalHttpRequest;
    http.get = originalHttpGet;
    https.request = originalHttpsRequest;
    https.get = originalHttpsGet;
    net.connect = originalNetConnect;
    net.createConnection = originalNetCreateConnection;
    net.Socket.prototype.connect = originalSocketConnect;
    tls.connect = originalTlsConnect;
    dgram.Socket.prototype.send = originalDgramSend;
  };
}
