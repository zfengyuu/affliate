# P04-T09 — Zalo OA GMF Adapter Feasibility — QA Acceptance

- Verdict: **PASS** (metadata finding resolved in the closure update)
- Implementation/evidence: `60b5cfff94026c5576632246e364de91b0d5abd5`
- Final scoped metadata commit: `483afa38d3c019486587e911ab31740f23549b92`
- Earlier metadata commit: `79fd928` (report-only traceability correction)
- Linus PASS: replies `b3e09432-d359-48e6-9abe-4cb9f4e74f7d` and `d43fecfb-a261-493a-a01c-c08fff3941e3`
- QA request: `8d7bb890-e537-4cd4-9440-64912857ac82`
- QA PASS: reply `23116ecf-6430-4058-878c-5b9e0084001d`
- Date: 2026-11-18
- Method: read-only source/document inspection plus reruns of the reported test, typecheck, lint, and commit checks. No live Zalo call, sign-in, credential, or network request.

## Acceptance results

| Criterion | Result | Evidence |
|---|---|---|
| Authoritative-source citations and access notes | PASS | `docs/research/ZALO_GMF.md` "Official source register" lists 8 Zalo-owned sources (docs.zaloplatforms.com, oa.zalo.me, stc-developers.zdn.vn) with the claims each supports, an access date (2026-11-18), and a per-source access note. The two legacy-host pages are honestly flagged as text obtained from the search index because direct extraction rendered only the shell. |
| Explicit unknowns and NEEDS ACCESS decision gate | PASS | Decision gate stated twice (`ZALO_GMF.md` lines 5 and 59) with four concrete prerequisites; `NO-GO` fallback defined; 7 explicit `Unknown` markers cover entitlement, token lifetime/refresh, complete group inventory, ID spelling (`message.msg_id` vs `message_id`), attachment/reply fidelity, and signature wire details. |
| No unsupported personal-Zalo-group or API claims | PASS | Doc states the public docs "do not establish an API for arbitrary personal Zalo groups" and marks personal-group support **unsupported/unverified**, explicitly rejecting personal-session automation and reverse engineering. Eligibility, paid-plan, and app-permission statements are tied to cited pages; account binding is labelled "our design requirement, not an API guarantee". |
| Synthetic signature helper/test against documented formula, no production-readiness claim | PASS | `webhook-signature.mjs` computes `sha256(appId + data + timeStamp + oaSecretKey)` as hex and compares a supplied digest in constant time; it does not parse headers, canonicalize JSON, or touch the network. Test uses synthetic IDs/secret only; independent recomputation of the digest matched `9229f31b…a6360`; focused run `node --test sidecar/src/adapters/zalo-gmf/webhook-signature.test.mjs` → 2/2. Doc says **Not production-ready** and lists unconfirmed wire details (header parsing, `timeStamp` source, raw-body/canonical JSON, freshness, replay). |
| Metadata/status consistency | PASS | Closure metadata records the full Linus and Vera PASS chain in `.openbot/reports/P04-T09.md`, the P04-T09 `STATUS.json` entry, `TASK_BOARD.md`, and this audit; status is DONE. The live adapter decision remains NEEDS ACCESS. |
| Prior reported checks | PASS | Rerun: `pnpm -r test` → contracts 8/8, sidecar 11/11, affiliate-core 50/50; `pnpm -r typecheck` exit 0; `pnpm -r lint` exit 0; `git diff --check` exit 0; `git show --check 483afa3` exit 0. No app/Rust source changed since `60b5cff` (only P04-T03 commits), so the unchanged root suite is not a P04-T09 regression risk. |
| Scope containment | PASS | `60b5cff` touches only `.openbot/reports/P04-T09.md`, `STATUS.json`, `TASK_BOARD.md`, `docs/research/ZALO_GMF.md`, and the two `zalo-gmf` sidecar files; `483afa3` touches the report, STATUS, and board. The closure commit contains only P04-T09 report/status/board/QA-audit files. No live adapter or `ChannelAdapter` was implemented, matching the report. |

## Resolved finding (non-blocking)

At the time of the first QA read, commit `483afa3` did not yet record its Linus PASS reply or the subsequent Vera PASS. The Linus PASS records for `79fd928` and `483afa3`, and Vera's PASS reply, are now included in the closure metadata.

This was a traceability issue, not an acceptance failure. It is resolved by the task-closure commit, which records the full review chain and marks P04-T09 DONE.

## Limits

- No real OA, GMF group, app permission grant, webhook registration, or Zalo endpoint was used.
- Legacy-host webhook/signature details could not be re-read directly (search-index text only); both the research doc and this review treat them as unconfirmed until an authorized sample exists.
- Message IDs (`e4720f18…`, `d43fecfb…`, `b3e09432…`) were checked for consistency across report, STATUS, and board; they were not cryptographically verified.
