import { describe, expect, it, vi } from 'vitest'
import { TAURI_COMMANDS } from '@bonbon/contracts'
import { createTauriClient, TauriClientError } from './tauri-client'

describe('typed Tauri client', () => {
  it('uses canonical command names and validates a successful response', async () => {
    const invoke = vi.fn().mockResolvedValue({
      schema_version: 1,
      is_paused: false,
      operating_mode: 'MANUAL_REVIEW',
      active_accounts_count: 0,
      queued_jobs_count: 0,
      unreviewed_deals_count: 0,
      last_activity_at: '2026-11-17T00:00:00Z',
    })
    const client = createTauriClient(invoke, () => true)

    const result = await client.getAppStatus()

    expect(invoke).toHaveBeenCalledWith(TAURI_COMMANDS.GET_APP_STATUS, undefined)
    expect(result.schema_version).toBe(1)
  })

  it('validates requests before invoking Rust', async () => {
    const invoke = vi.fn()
    const client = createTauriClient(invoke, () => true)

    await expect(client.getDeal({ id: 'bad id' })).rejects.toThrow()
    expect(invoke).not.toHaveBeenCalled()
  })

  it('rejects malformed backend DTOs at runtime', async () => {
    const client = createTauriClient(vi.fn().mockResolvedValue({ schema_version: 1 }), () => true)

    await expect(client.getAppStatus()).rejects.toThrow()
  })

  it('fails gracefully outside the Tauri WebView without fabricating data', async () => {
    const invoke = vi.fn()
    const client = createTauriClient(invoke, () => false)

    const failure = await client.listAccounts().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(TauriClientError)
    expect((failure as TauriClientError).appError.code).toBe('CONNECTOR_UNAVAILABLE')
    expect(invoke).not.toHaveBeenCalled()
  })

  it('preserves a structured AppError returned by Rust', async () => {
    const expected = {
      code: 'VALIDATION_FAILED',
      message: 'Dữ liệu không hợp lệ.',
      retryable: false,
      timestamp: '2026-11-17T00:00:00Z',
    }
    const client = createTauriClient(vi.fn().mockRejectedValue(expected), () => true)

    const failure = await client.getAppStatus().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(TauriClientError)
    expect((failure as TauriClientError).appError).toEqual(expected)
  })

  it('redacts diagnostic secrets and strips credential references from returned DTOs', async () => {
    const client = createTauriClient(vi.fn().mockResolvedValue([
      {
        id: 'account-1',
        channel: 'MOCK',
        display_name: 'Local sample',
        status: 'DISCONNECTED',
        is_test_account: true,
        last_heartbeat: null,
        last_error: null,
        created_at: '2026-11-17T00:00:00Z',
        secret_ref: 'secure-store://opaque-ref',
        token: 'must-not-reach-ui',
      },
    ]), () => true)
    const accounts = await client.listAccounts()
    expect(accounts[0]).not.toHaveProperty('secret_ref')
    expect(accounts[0]).not.toHaveProperty('token')

    const leakingError = {
      code: 'VALIDATION_FAILED',
      message: 'bad token=private-value https://example.test/?auth=another-value',
      retryable: false,
      timestamp: '2026-11-17T00:00:00Z',
    }
    const errorClient = createTauriClient(vi.fn().mockRejectedValue(leakingError), () => true)
    const failure = await errorClient.getAppStatus().catch((error: unknown) => error)
    expect((failure as TauriClientError).appError.message).not.toContain('private-value')
    expect((failure as TauriClientError).appError.message).not.toContain('another-value')
  })
})
