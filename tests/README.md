# Offline test harness and fixtures

These suites run against synthetic inputs, mocks, and temporary in-memory SQLite databases. They do not log in, use real accounts, call social connectors, or contact product/provider endpoints. CI may download development dependencies; test cases themselves remain offline.

## Shared fixtures

- `fixtures/chat/groups.json`, `messages.json`, and `failure-injection.json` provide fake accounts, groups, messages, and send-fault scenarios. Sidecar mock-adapter and JSONL dispatcher tests read these files.
- `fixtures/groups/paginated.json` provides two stable group-sync pages and cursors. Rust group-sync tests read this fixture.
- Account and group identifiers use `mock-*` or other synthetic fixture labels. Fixture JSON must not contain login or credential fields such as passwords, usernames, cookies, tokens, API keys, secrets, authorization headers, emails, or QR data. CI parses every fixture JSON file and rejects those field names.

Parser, contracts, queue, and UI tests keep type-specific expected values beside their tests; they run with the shared fixtures in the same CI job. This keeps package-specific schemas close to their owners while the shared directory supplies adapter and group-sync scenarios.

## Run locally

Install JavaScript dependencies once:

```sh
corepack pnpm@11.1.2 install --frozen-lockfile
```

Run the workspace package suites (contracts, affiliate parser/processor, and sidecar), the application/UI suite, and the Rust library suite:

```sh
corepack pnpm@11.1.2 -r test
corepack pnpm@11.1.2 test
TAURI_CONFIG='{"bundle":{"externalBin":[]}}' cargo test --manifest-path src-tauri/Cargo.toml --lib
```

After Cargo dependencies are cached, `TAURI_CONFIG='{"bundle":{"externalBin":[]}}' cargo test --manifest-path src-tauri/Cargo.toml --lib --offline` verifies that the Rust tests do not need network access. This test-only config overlay skips bundling the platform-specific sidecar binary; sidecar behavior is exercised by the fake-child Rust tests and the Node mock suite. CI runs the same Rust library tests on Ubuntu after installing Rust and Tauri's Linux build dependencies.

## CI coverage map

| Area                         | Test data and suite                                                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Parser and content processor | `packages/affiliate-core/test/` (fixed URLs/text and injected resolver mocks)                                                        |
| Contracts                    | `packages/contracts/tests/contracts.test.ts` (local schema fixtures)                                                                 |
| Queue and group sync         | `src-tauri/src/queue/` and `src-tauri/src/groups/tests.rs` (temporary SQLite plus `fixtures/groups/paginated.json`)                  |
| Sidecar                      | `sidecar/src/adapters/mock/mock-adapter.integration.test.mjs` and `sidecar/src/transport/dispatcher.test.mjs` (shared chat fixtures) |
| UI                           | `src/**/*.test.{ts,tsx}` (Vitest, jsdom, and repository mocks)                                                                       |
| End-to-end mock flows        | `tests/e2e/` (`corepack pnpm test:e2e`, 4 offline mock flows and artifacts)                                                           |
| Security & privacy QA        | `tests/security/` (`corepack pnpm test:security`, CSP policy, formula injection, and path traversal safety)                          |

The GitHub Actions workflow runs `pnpm -r test`, root `pnpm test`, and `cargo test --manifest-path src-tauri/Cargo.toml --lib`, in addition to lint, typecheck, and build steps.
