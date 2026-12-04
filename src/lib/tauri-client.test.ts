import { describe, expect, it, vi } from "vitest";
import { createIsoUtcTimestamp, TAURI_COMMANDS } from "@bonbon/contracts";
import { createTauriClient, TauriClientError } from "./tauri-client";

describe("typed Tauri client", () => {
  it("uses canonical command names and validates a successful response", async () => {
    const invoke = vi.fn().mockResolvedValue({
      schema_version: 1,
      is_paused: false,
      operating_mode: "MANUAL_REVIEW",
      active_accounts_count: 0,
      queued_jobs_count: 0,
      unreviewed_deals_count: 0,
      last_activity_at: "2026-11-17T00:00:00Z",
    });
    const client = createTauriClient(invoke, () => true);

    const result = await client.getAppStatus();

    expect(invoke).toHaveBeenCalledWith(
      TAURI_COMMANDS.GET_APP_STATUS,
      undefined,
    );
    expect(result.schema_version).toBe(1);
  });

  it("validates requests before invoking Rust", async () => {
    const invoke = vi.fn();
    const client = createTauriClient(invoke, () => true);

    await expect(client.getDeal({ id: "bad id" })).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("requests the full local activity summary and validates all source counters", async () => {
    const counts = {
      approved: 2,
      sent: 1,
      simulated: 1,
      failed: 0,
      unknown: 0,
    };
    const invoke = vi
      .fn()
      .mockResolvedValueOnce(counts)
      .mockResolvedValueOnce({ ...counts, simulated: -1 });
    const client = createTauriClient(invoke, () => true);
    const request = {
      from: createIsoUtcTimestamp(new Date("2026-12-01T17:00:00Z")),
      to: createIsoUtcTimestamp(new Date("2026-12-02T17:00:00Z")),
    };
    await expect(client.getLocalActivitySummary(request)).resolves.toEqual(
      counts,
    );
    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      TAURI_COMMANDS.GET_LOCAL_ACTIVITY_SUMMARY,
      { request },
    );
    await expect(client.getLocalActivitySummary(request)).rejects.toThrow();
    await expect(
      client.getLocalActivitySummary({
        ...request,
        to: "not a date" as typeof request.to,
      }),
    ).rejects.toThrow();
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("requires Shopee report consent and never accepts credentials or references in responses", async () => {
    const request = {
      profile_id: "profile-a",
      app_id: "123",
      app_secret: "synthetic-fixture",
      consent: true,
    } as const;
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({
        success: true,
        credential_ref: "secure-store://fixture",
      })
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({
        grant: "ACTIVE",
        rows: [],
        has_more: false,
        app_secret: "synthetic-fixture",
      });
    const client = createTauriClient(invoke, () => true);
    await expect(
      client.grantShopeeReport({ ...request, consent: false as never }),
    ).rejects.toThrow();
    await expect(
      createTauriClient(invoke, () => false).grantShopeeReport(request),
    ).rejects.toThrow(TauriClientError);
    expect(invoke).not.toHaveBeenCalled();
    await expect(client.grantShopeeReport(request)).rejects.toThrow();
    await expect(client.grantShopeeReport(request)).resolves.toEqual({
      success: true,
    });
    const from = createIsoUtcTimestamp(new Date("2026-12-01T17:00:00Z"));
    const to = createIsoUtcTimestamp(new Date("2026-12-02T17:00:00Z"));
    await expect(
      client.shopeeReportStatus({ profile_id: "profile-a", page: 0, from, to }),
    ).rejects.toThrow();
    await expect(
      client.syncShopeeReport({
        profile_id: "profile-a",
        source: "VALIDATED",
        validation_id: "1){}",
        from,
        to,
      }),
    ).rejects.toThrow();
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it("rejects invalid history filters and reversed ranges before IPC", async () => {
    const invoke = vi.fn();
    const client = createTauriClient(invoke, () => true);

    await expect(
      client.listJobs({ status: "RETRYABLE_FAILED" as never }),
    ).rejects.toThrow();
    await expect(client.listJobs({ sub_id: "*" })).rejects.toThrow();
    await expect(
      client.listJobs({
        from: createIsoUtcTimestamp(new Date("2026-11-22T00:00:00Z")),
        to: createIsoUtcTimestamp(new Date("2026-11-21T00:00:00Z")),
      }),
    ).rejects.toThrow();
    await expect(
      client.listJobs({ source_channel: "NOT_A_CHANNEL" as never }),
    ).rejects.toThrow();
    await expect(
      client.listJobs({ source_group_id: "same-group" }),
    ).rejects.toThrow();
    await expect(
      client.listJobs({ destination_group_id: "same-destination" }),
    ).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("accepts history export filters and requires dates for activity exports", async () => {
    const invoke = vi.fn().mockResolvedValue({
      csv_path: "/private/exports/history.csv",
      row_count: 2,
      truncated: false,
    });
    const client = createTauriClient(invoke, () => true);

    await expect(
      client.exportActivity({
        kind: "HISTORY",
        source_account_id: "source-a",
        route_id: "route-a",
        sub_id: "campaign_1",
      }),
    ).resolves.toMatchObject({ row_count: 2, truncated: false });
    expect(invoke).toHaveBeenCalledWith(TAURI_COMMANDS.EXPORT_ACTIVITY, {
      request: {
        kind: "HISTORY",
        source_account_id: "source-a",
        route_id: "route-a",
        sub_id: "campaign_1",
      },
    });

    await expect(client.exportActivity({})).rejects.toThrow();
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("requires account-scoped targeting when granting a group permission", async () => {
    const expiresAt = createIsoUtcTimestamp(new Date("2099-01-01T00:00:00Z"));
    const invoke = vi.fn().mockResolvedValue({
      id: "row-b",
      channel: "MOCK",
      account_id: "account-b",
      group_id: "shared-group-id",
      group_name: "Second account group",
      role: "SOURCE",
      enabled: true,
      authorized_at: "2026-11-18T10:05:00Z",
      expires_at: expiresAt,
      notes: "The owner approved source intake",
    });
    const client = createTauriClient(invoke, () => true);

    await expect(
      client.setGroupPermission({
        account_id: "account-b",
        group_id: "shared-group-id",
        role: "SOURCE",
        enabled: true,
        expires_at: expiresAt,
        notes: "The owner approved source intake",
      }),
    ).resolves.toMatchObject({
      account_id: "account-b",
      group_id: "shared-group-id",
    });
    expect(invoke).toHaveBeenCalledWith(TAURI_COMMANDS.SET_GROUP_PERMISSION, {
      request: {
        account_id: "account-b",
        group_id: "shared-group-id",
        role: "SOURCE",
        enabled: true,
        expires_at: expiresAt,
        notes: "The owner approved source intake",
      },
    });

    await expect(
      client.setGroupPermission({
        group_id: "shared-group-id",
        role: "SOURCE",
        enabled: true,
        notes: "The owner approved source intake",
      } as never),
    ).rejects.toThrow();
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("rejects source consent without an explicit expiry before invoking Rust", async () => {
    const invoke = vi.fn();
    const client = createTauriClient(invoke, () => true);

    await expect(
      client.setGroupPermission({
        account_id: "account-a",
        group_id: "group-a",
        role: "SOURCE",
        enabled: true,
        notes: "The owner approved source intake",
      }),
    ).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("rejects malformed backend DTOs at runtime", async () => {
    const client = createTauriClient(
      vi.fn().mockResolvedValue({ schema_version: 1 }),
      () => true,
    );

    await expect(client.getAppStatus()).rejects.toThrow();
  });

  it("accepts every durable queue lifecycle state in job DTOs", async () => {
    const queueStatuses = [
      "PENDING_REVIEW",
      "APPROVED",
      "QUEUED",
      "SENDING",
      "SENT",
      "FAILED",
      "UNKNOWN",
      "SKIPPED",
      "CANCELLED",
    ] as const;

    for (const status of queueStatuses) {
      const client = createTauriClient(
        vi.fn().mockResolvedValue({
          id: "job-1",
          deal_id: "deal-1",
          route_id: "route-1",
          destination_channel: "MOCK",
          destination_account_id: "account-1",
          destination_group_id: "group-1",
          status,
          payload_text: "fixture payload",
          scheduled_at: null,
          schedule_timezone: null,
          lease_until: null,
          attempts: 0,
          last_error: null,
          sent_at: null,
          external_sent_message_id: null,
          created_at: "2026-11-17T00:00:00Z",
          updated_at: "2026-11-17T00:00:00Z",
          source_channel: "MOCK",
          source_account_id: "source-account",
          source_group_id: "source-group",
          sub_id: null,
          timeline: [],
          timeline_truncated: false,
        }),
        () => true,
      );

      await expect(client.getJob({ id: "job-1" })).resolves.toMatchObject({
        status,
      });
    }
  });

  it("uses typed affiliate profile CRUD and generated deal conversion commands", async () => {
    const profile = {
      id: "profile-1",
      name: "Fixture profile",
      marketplace: "SHOPEE" as const,
      affiliate_id: "123456",
      default_sub_id: "bonbon_fixture_1",
      converter_mode: "DRAFT_AN_REDIR" as const,
      enabled: true,
      is_default: false,
      created_at: "2026-11-17T00:00:00Z",
    };
    const profileInput = {
      name: profile.name,
      marketplace: profile.marketplace,
      affiliate_id: profile.affiliate_id,
      default_sub_id: profile.default_sub_id,
      converter_mode: profile.converter_mode,
      enabled: profile.enabled,
      is_default: profile.is_default,
    };
    const convertedDeal = {
      id: "deal-1",
      source_message_id: undefined,
      raw_url: "https://shopee.vn/product-i.501.601?sub_id=untrusted",
      canonical_url: "https://shopee.vn/product-i.501.601",
      affiliate_url:
        "https://s.shopee.vn/an_redir?origin_link=https%3A%2F%2Fshopee.vn%2Fproduct-i.501.601&affiliate_id=123456&sub_id=bonbon_fixture_1",
      sub_id: "bonbon_fixture_1",
      shop_id: "501",
      item_id: "601",
      attribution: "UNVERIFIED" as const,
      status: "NEEDS_REVIEW" as const,
      created_at: "2026-11-17T00:00:00Z",
      updated_at: "2026-11-17T00:00:00Z",
    };
    const invoke = vi.fn().mockImplementation((command: string) => {
      if (command === TAURI_COMMANDS.DELETE_AFFILIATE_PROFILE) {
        return Promise.resolve({ success: true });
      }
      if (command === TAURI_COMMANDS.CONVERT_DEAL)
        return Promise.resolve(convertedDeal);
      if (command === TAURI_COMMANDS.LIST_AFFILIATE_PROFILES) {
        return Promise.resolve({
          items: [profile],
          total: 1,
          limit: 50,
          offset: 0,
          has_more: false,
        });
      }
      return Promise.resolve(profile);
    });
    const client = createTauriClient(invoke, () => true);

    await expect(
      client.listAffiliateProfiles({ marketplace: "SHOPEE" }),
    ).resolves.toMatchObject({
      items: [{ id: "profile-1", converter_mode: "DRAFT_AN_REDIR" }],
    });
    await expect(
      client.createAffiliateProfile(profileInput),
    ).resolves.toMatchObject({ id: "profile-1" });
    await expect(
      client.updateAffiliateProfile({ ...profileInput, id: profile.id }),
    ).resolves.toMatchObject({ id: "profile-1" });
    await expect(
      client.deleteAffiliateProfile({ id: "profile-1" }),
    ).resolves.toEqual({ success: true });
    await expect(
      client.convertDeal({ id: "deal-1", profile_id: "profile-1" }),
    ).resolves.toMatchObject({
      affiliate_url: convertedDeal.affiliate_url,
      sub_id: "bonbon_fixture_1",
      attribution: "UNVERIFIED",
    });

    expect(invoke).toHaveBeenNthCalledWith(5, TAURI_COMMANDS.CONVERT_DEAL, {
      request: { id: "deal-1", profile_id: "profile-1" },
    });
  });

  it("rejects invalid affiliate profile and conversion inputs before Rust IPC", async () => {
    const invoke = vi.fn();
    const client = createTauriClient(invoke, () => true);
    await expect(
      client.createAffiliateProfile({
        name: "Invalid fixture",
        marketplace: "SHOPEE",
        affiliate_id: "not-digits",
        default_sub_id: "valid_sub",
        converter_mode: "DRAFT_AN_REDIR",
        enabled: true,
        is_default: false,
      } as never),
    ).rejects.toThrow();
    await expect(
      client.convertDeal({ id: "bad id", profile_id: "profile-1" } as never),
    ).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("requires an explicit publish allow and the supported schedule timezone before IPC", async () => {
    const invoke = vi.fn();
    const client = createTauriClient(invoke, () => true);

    await expect(
      client.approveDeal({ id: "deal-1", allow_publish: false as never }),
    ).rejects.toThrow();
    await expect(
      client.scheduleDeal({
        id: "deal-1",
        scheduled_at: createIsoUtcTimestamp(new Date("2099-01-01T00:00:00Z")),
        schedule_timezone: "UTC" as never,
        allow_publish: true,
      }),
    ).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("keeps the mock-send IPC explicit and validates its persisted queue result", async () => {
    const invoke = vi.fn().mockResolvedValue({
      id: "job-1",
      deal_id: "deal-1",
      route_id: "route-1",
      destination_channel: "MOCK",
      destination_account_id: "test-account",
      destination_group_id: "mock-group",
      status: "SENT",
      payload_text: "mock fixture only",
      scheduled_at: null,
      schedule_timezone: null,
      lease_until: null,
      attempts: 0,
      last_error: null,
      sent_at: "2099-01-01T00:00:00Z",
      external_sent_message_id: null,
      created_at: "2026-11-17T00:00:00Z",
      updated_at: "2099-01-01T00:00:00Z",
    });
    const client = createTauriClient(invoke, () => true);

    await expect(
      client.simulateMockSend({ id: "job-1" }),
    ).resolves.toMatchObject({
      destination_channel: "MOCK",
      status: "SENT",
      external_sent_message_id: null,
    });
    expect(invoke).toHaveBeenCalledWith(TAURI_COMMANDS.SIMULATE_MOCK_SEND, {
      request: { id: "job-1" },
    });
  });

  it("fails gracefully outside the Tauri WebView without fabricating data", async () => {
    const invoke = vi.fn();
    const client = createTauriClient(invoke, () => false);

    const failure = await client
      .listAccounts()
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TauriClientError);
    expect((failure as TauriClientError).appError.code).toBe(
      "CONNECTOR_UNAVAILABLE",
    );
    expect(invoke).not.toHaveBeenCalled();
  });

  it("preserves a structured AppError returned by Rust", async () => {
    const expected = {
      code: "VALIDATION_FAILED",
      message: "Dữ liệu không hợp lệ.",
      retryable: false,
      timestamp: "2026-11-17T00:00:00Z",
    };
    const client = createTauriClient(
      vi.fn().mockRejectedValue(expected),
      () => true,
    );

    const failure = await client
      .getAppStatus()
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TauriClientError);
    expect((failure as TauriClientError).appError).toEqual(expected);
  });

  it("redacts diagnostic secrets and strips credential references from returned DTOs", async () => {
    const client = createTauriClient(
      vi.fn().mockResolvedValue([
        {
          id: "account-1",
          channel: "MOCK",
          display_name: "Local sample",
          status: "DISCONNECTED",
          is_test_account: true,
          last_heartbeat: null,
          last_error: null,
          created_at: "2026-11-17T00:00:00Z",
          secret_ref: "secure-store://opaque-ref",
          token: "must-not-reach-ui",
        },
      ]),
      () => true,
    );
    const accounts = await client.listAccounts();
    expect(accounts[0]).not.toHaveProperty("secret_ref");
    expect(accounts[0]).not.toHaveProperty("token");

    const leakingError = {
      code: "VALIDATION_FAILED",
      message:
        "bad token=private-value https://example.test/?auth=another-value",
      retryable: false,
      timestamp: "2026-11-17T00:00:00Z",
    };
    const errorClient = createTauriClient(
      vi.fn().mockRejectedValue(leakingError),
      () => true,
    );
    const failure = await errorClient
      .getAppStatus()
      .catch((error: unknown) => error);
    expect((failure as TauriClientError).appError.message).not.toContain(
      "private-value",
    );
    expect((failure as TauriClientError).appError.message).not.toContain(
      "another-value",
    );
  });

  it("validates backup and retention commands through the allowlisted client", async () => {
    const artifact = {
      id: "a4a51c23-050f-46cb-b542-83f734707c48",
      created_at: "2026-11-17T00:00:00Z",
      size_bytes: 4096,
    };
    const invoke = vi
      .fn()
      .mockResolvedValueOnce(artifact)
      .mockResolvedValueOnce({
        source_messages_days: 7,
        deals_days: 30,
        completed_jobs_days: 14,
        activity_events_days: 30,
        schedule: "MANUAL",
        is_default: true,
        last_cleanup_at: null,
      });
    const client = createTauriClient(invoke, () => true);

    expect(await client.backupDatabase()).toEqual(artifact);
    expect(await client.getRetentionPolicy()).toMatchObject({
      is_default: true,
      deals_days: 30,
      schedule: "MANUAL",
    });
    expect(invoke).toHaveBeenNthCalledWith(
      1,
      TAURI_COMMANDS.BACKUP_DATABASE,
      undefined,
    );
    expect(invoke).toHaveBeenNthCalledWith(
      2,
      TAURI_COMMANDS.GET_RETENTION_POLICY,
      undefined,
    );
  });

  it("rejects out-of-range retention values before Rust is invoked", async () => {
    const invoke = vi.fn();
    const client = createTauriClient(invoke, () => true);

    await expect(
      client.setRetentionPolicy({
        source_messages_days: 0,
        deals_days: 30,
        completed_jobs_days: 14,
        activity_events_days: 30,
        schedule: "MANUAL",
      }),
    ).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("rejects an unsupported automatic cleanup cadence before Rust is invoked", async () => {
    const invoke = vi.fn();
    const client = createTauriClient(invoke, () => true);

    await expect(
      client.setRetentionPolicy({
        source_messages_days: 7,
        deals_days: 30,
        completed_jobs_days: 14,
        activity_events_days: 30,
        schedule: "HOURLY" as never,
      }),
    ).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("invokes cleanup_activity_exports through cleanupActivityExports", async () => {
    const invoke = vi.fn().mockResolvedValue({
      deleted_files: ["activity-1.csv", "activity-2.csv"],
      deleted_count: 2,
      bytes_freed: 2048,
    });
    const client = createTauriClient(invoke, () => true);

    const result = await client.cleanupActivityExports();
    expect(invoke).toHaveBeenCalledWith(
      TAURI_COMMANDS.CLEANUP_ACTIVITY_EXPORTS,
      undefined,
    );
    expect(result.deleted_count).toBe(2);
    expect(result.deleted_files).toEqual(["activity-1.csv", "activity-2.csv"]);
    expect(result.bytes_freed).toBe(2048);
  });
});
