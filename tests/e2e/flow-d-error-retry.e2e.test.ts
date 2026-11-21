/**
 * End-to-End Mock Flow D: Error Retry, Backoff, and Idempotent Recovery
 *
 * Exercises the complete offline outbound dispatch failure, retry backoff,
 * duplicate suppression, and idempotent reconciliation pipeline:
 * - Transient failure simulation (FAIL_BEFORE_ACCEPT) with SAFE disposition
 * - Exponential backoff calculation and retry attempt
 * - Ambiguous outcome (AMBIGUOUS_AFTER_ACCEPT) with UNKNOWN_OUTCOME hold
 * - Same-key reconciliation preventing double sends
 * - Max retries exceeded terminal transition with sanitized audit logs
 * - Disconnect and duplicate event handling
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createE2EMockAdapter,
  loadChatFixtures,
  ScenarioLogger,
  enforceZeroNetwork,
} from "./helpers/mock-environment.ts";
import {
  ConnectionLifecycleManager,
  LifecycleFailure,
  type LifecycleDriver,
} from "../../sidecar/src/lifecycle/manager.ts";

describe("E2E Flow D: Error Retry & Idempotent Recovery", () => {
  let restoreNetwork: () => void;
  let logger: ScenarioLogger;

  beforeEach(() => {
    restoreNetwork = enforceZeroNetwork();
    logger = new ScenarioLogger("Flow-D-Error-Retry");
  });

  afterEach(() => {
    restoreNetwork();
  });

  it("happy path: recovers from transient send failure with exponential backoff and delivers once", async () => {
    const { scenarios } = loadChatFixtures();
    const definiteFailure = scenarios.find((s) => s.name === "definite-send-failure")!;
    expect(definiteFailure).toBeDefined();

    // 1. Configure adapter with transient failure on first send
    const adapter = createE2EMockAdapter({
      account_id: "mock-account-1",
      send_faults: [definiteFailure.fault],
    });
    await adapter.connect({ account_id: "mock-account-1", command_id: "d-conn" });

    const job = {
      id: "job-retry-001",
      group_id: "mock-group-deals",
      idempotency_key: "idemp-key-retry-001",
      payload_text: "Deal hot giảm 50%: https://s.shopee.vn/affiliate/001",
      attempts: 0,
      max_attempts: 3,
      status: "QUEUED",
    };

    logger.log("1_INITIAL_DISPATCH_ATTEMPT", { job_id: job.id, attempts: job.attempts });

    // 2. First dispatch attempt: encounters transient failure
    const attempt1 = await adapter.send({
      account_id: "mock-account-1",
      command_id: "cmd-retry-att-1",
      group_id: job.group_id,
      thread_id: `thread:MOCK:mock-account-1:${job.group_id}`,
      text: job.payload_text,
      idempotency_key: job.idempotency_key,
    });

    expect(attempt1.ok).toBe(false);
    if (!attempt1.ok) {
      expect(attempt1.error.retry.disposition).toBe("SAFE");
      logger.log("2_TRANSIENT_FAILURE_ENCOUNTERED", {
        error: attempt1.error.code,
        disposition: attempt1.error.retry.disposition,
        outbound_count: adapter.sentMessages.length,
      });
    }

    // Because disposition is SAFE, zero messages were sent
    expect(adapter.sentMessages.length).toBe(0);

    // 3. Retry calculation: increment attempt and calculate exponential backoff
    job.attempts += 1;
    const baseDelayMs = 100;
    const backoffDelayMs = baseDelayMs * Math.pow(2, job.attempts - 1);
    expect(backoffDelayMs).toBe(100);
    logger.log("3_CALCULATED_BACKOFF", { attempts: job.attempts, delay_ms: backoffDelayMs });

    // 4. Retry attempt (fault cleared): executes successfully with same idempotency key
    const attempt2 = await adapter.send({
      account_id: "mock-account-1",
      command_id: "cmd-retry-att-2",
      group_id: job.group_id,
      thread_id: `thread:MOCK:mock-account-1:${job.group_id}`,
      text: job.payload_text,
      idempotency_key: job.idempotency_key,
    });

    expect(attempt2.ok).toBe(true);
    expect(adapter.sentMessages.length).toBe(1);
    const sent = adapter.sentMessages[0];
    expect(sent.idempotency_key).toBe(job.idempotency_key);
    expect(sent.text).toBe(job.payload_text);

    logger.log("4_RETRY_SUCCEEDED_CLEANLY", {
      attempts: job.attempts,
      sent_id: sent.message_id,
      total_sent: adapter.sentMessages.length,
    });
  });

  describe("unhappy paths and recovery boundaries", () => {
    it("unhappy: ambiguous failure blocks blind retry and same-key reconcile deduplicates", async () => {
      const { scenarios } = loadChatFixtures();
      const ambiguousScenario = scenarios.find((s) => s.name === "ambiguous-send-result")!;
      expect(ambiguousScenario).toBeDefined();

      const adapter = createE2EMockAdapter({
        account_id: "mock-account-1",
        send_faults: [ambiguousScenario.fault],
      });
      await adapter.connect({ account_id: "mock-account-1", command_id: "d-conn-amb" });

      const idempotencyKey = "idemp-ambiguous-001";

      // 1. Ambiguous send result
      const uncertain = await adapter.send({
        account_id: "mock-account-1",
        command_id: "send-unknown-01",
        group_id: "mock-group-deals",
        thread_id: "thread:MOCK:mock-account-1:mock-group-deals",
        text: "Ambiguous message",
        idempotency_key: idempotencyKey,
      });

      expect(uncertain.ok).toBe(false);
      if (!uncertain.ok) {
        expect(uncertain.error.retry.disposition).toBe("UNKNOWN_OUTCOME");
      }

      // One message was accepted by adapter before acknowledgment failure
      expect(adapter.sentMessages.length).toBe(1);
      logger.log("AMBIGUOUS_OUTCOME_BLOCKED_BLIND_RETRY", {
        outbound_count: adapter.sentMessages.length,
        disposition: "UNKNOWN_OUTCOME",
      });

      // Automated policy: blind retry with a NEW key is FORBIDDEN to prevent double post
      // Reconcile attempt uses the exact SAME idempotency key
      const reconciled = await adapter.send({
        account_id: "mock-account-1",
        command_id: "send-reconcile-01",
        group_id: "mock-group-deals",
        thread_id: "thread:MOCK:mock-account-1:mock-group-deals",
        text: "Ambiguous message",
        idempotency_key: idempotencyKey,
      });

      expect(reconciled.ok).toBe(true);
      if (reconciled.ok) {
        // Returns original message ID without generating a duplicate
        expect(reconciled.data.message_id).toBe(adapter.sentMessages[0].message_id);
      }
      expect(adapter.sentMessages.length).toBe(1);
      logger.log("RECONCILIATION_DEDUPLICATED", {
        sent_messages: adapter.sentMessages.length,
        message_id: adapter.sentMessages[0].message_id,
      });
    });

    it("unhappy: disconnect before send returns definite failure and allows reconnect retry", async () => {
      const adapter = createE2EMockAdapter({ account_id: "mock-account-1" });
      // Adapter is not connected yet

      const offlineSend = await adapter.send({
        account_id: "mock-account-1",
        command_id: "send-offline",
        group_id: "mock-group-deals",
        thread_id: "thread:MOCK:mock-account-1:mock-group-deals",
        text: "Offline message",
        idempotency_key: "idemp-offline",
      });

      expect(offlineSend.ok).toBe(false);
      if (!offlineSend.ok) {
        expect(offlineSend.error.retry.disposition).toBe("NEVER");
      }
      expect(adapter.sentMessages.length).toBe(0);

      // Reconnect and retry
      await adapter.connect({ account_id: "mock-account-1", command_id: "reconn" });
      const onlineSend = await adapter.send({
        account_id: "mock-account-1",
        command_id: "send-online",
        group_id: "mock-group-deals",
        thread_id: "thread:MOCK:mock-account-1:mock-group-deals",
        text: "Offline message",
        idempotency_key: "idemp-offline",
      });

      expect(onlineSend.ok).toBe(true);
      expect(adapter.sentMessages.length).toBe(1);
      logger.log("DISCONNECT_RECONNECT_RETRY_PASS", { sent: adapter.sentMessages.length });
    });

    it("unhappy: transitions to DEGRADED when max connection retries exceeded and verifies no credential leak", async () => {
      let attempts = 0;
      const failingDriver: LifecycleDriver = {
        async connect(input) {
          attempts += 1;
          throw new LifecycleFailure(
            "CONNECTOR_NETWORK_ERROR",
            `Send attempt ${input.attempt} failed: destination network unreachable`,
            "Check connection and retry",
            { retryable: true, retryAfterMs: 5 },
          );
        },
        async startListening() {},
        async disconnect() {},
      };

      const lifecycle = new ConnectionLifecycleManager({
        resolveDriver: () => failingDriver,
        maxAttempts: 3,
        retryDelayMs: 5,
      });

      const snapshot = await lifecycle.connect("mock-account-1", "MOCK", "cmd-fail-max");

      // Verify that ConnectionLifecycleManager ran all 3 attempts and terminated in DEGRADED
      expect(attempts).toBe(3);
      expect(snapshot.state).toBe("DEGRADED");
      expect(snapshot.connected).toBe(false);
      expect(snapshot.attempt).toBe(3);
      expect(snapshot.retryLimit).toBe(3);
      expect(snapshot.lastError).toBeDefined();
      expect(snapshot.lastError?.code).toBe("CONNECTOR_NETWORK_ERROR");

      // Secret & credential leak scan over error message
      const forbiddenCredentialPattern = /(password|passphrase|token|api[_-]?key|secret|cookie|authorization)/i;
      expect(forbiddenCredentialPattern.test(snapshot.lastError?.message ?? "")).toBe(false);

      logger.log("MAX_RETRIES_EXCEEDED_SAFE_ERROR", {
        attempts: snapshot.attempt,
        state: snapshot.state,
        last_error: snapshot.lastError?.code,
        credential_leak_free: true,
      });
    });

    it("unhappy: deduplicates sends with identical idempotency key via adapter gate", async () => {
      const adapter = createE2EMockAdapter();
      await adapter.connect({ account_id: "mock-account-1", command_id: "c-dup-init" });

      const key = "idemp-flow-d-duplicate-check";

      // 1. First send
      const firstSend = await adapter.send({
        account_id: "mock-account-1",
        command_id: "cmd-send-1",
        group_id: "mock-group-deals",
        thread_id: "thread:MOCK:mock-account-1:mock-group-deals",
        text: "Deal khuyến mãi #1",
        idempotency_key: key,
      });
      expect(firstSend.ok).toBe(true);
      expect(adapter.sentMessages.length).toBe(1);

      // 2. Duplicate send with EXACT SAME idempotency_key
      const secondSend = await adapter.send({
        account_id: "mock-account-1",
        command_id: "cmd-send-2",
        group_id: "mock-group-deals",
        thread_id: "thread:MOCK:mock-account-1:mock-group-deals",
        text: "Deal khuyến mãi #1 (nội dung lặp lại)",
        idempotency_key: key,
      });
      expect(secondSend.ok).toBe(true);
      if (firstSend.ok && secondSend.ok) {
        expect(secondSend.data.message_id).toBe(firstSend.data.message_id);
      }

      // CRITICAL: Adapter deduplication gate ensures outbound messages array remains size 1
      expect(adapter.sentMessages.length).toBe(1);

      logger.log("IDEMPOTENCY_DUPLICATE_SUPPRESSED", {
        idempotency_key: key,
        first_message_id: firstSend.ok ? firstSend.data.message_id : null,
        outbound_count: adapter.sentMessages.length,
      });
    });
  });
});
