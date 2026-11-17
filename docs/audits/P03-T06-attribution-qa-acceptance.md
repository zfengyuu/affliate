# P03-T06 — QA Acceptance: Attribution validation states

**Verdict:** PASS (contract and component scope; see boundaries)
**Reviewer:** Vera QA
**Date:** 2026-11-17
**Reviewed commits:** `86dc991` (consistency + UI fail-closed), parent `9dcaa7f` (synthetic actions removed), `54353d2` (report reference)
**Report under review:** `.openbot/reports/P03-T06.md`

## Method

Independent re-run on this machine, plus a separate adversarial probe written by the
reviewer (not the author's tests). The probe imported `packages/contracts/src/affiliate.ts`
directly and asserted 20 cases covering the four named edge cases and the default state.

## Acceptance criteria

| Criterion | Result | Evidence |
|---|---|---|
| 4 verified states + UNVERIFIED, distinct labels, no conflation | PASS | `ATTRIBUTION_LEVELS`, `ATTRIBUTION_STATUS_METADATA`; 5 distinct `labelVi`/`labelEn`; state tests |
| Every verification records non-empty source + valid ISO 8601 UTC, append order | PASS | `recordAttributionEvidence` rejects blank source, `+07:00` offset, `2026-02-31`; trail appended |
| Zero fake dashboard-click KPI, zero fake demo action buttons | PASS | No counter/CTR/rate field in contract; `ConverterPage` has no action buttons; grep found KPI terms only in test assertions |
| Default UNVERIFIED without real provenance | PASS | `ConverterPage` validates `record` and else `createUnverifiedAttribution()`; no promotion path |
| Strict consistency, fail-closed | PASS | UNVERIFIED + evidence rejected; summary/status/final-entry mismatch rejected; regressing trail rejected; `{}` evidence rejected; UI falls back to UNVERIFIED |

## Independent runs

| Command | Result |
|---|---|
| `corepack pnpm test` | 10/10 files, 79/79 tests |
| `corepack pnpm vitest run src/pages/converter/attribution-state.test.ts` | 26/26 |
| `corepack pnpm vitest run src/pages/converter/attribution-ui.test.tsx` | 16/16 |
| `corepack pnpm --filter @bonbon/contracts test` | 6/6 |
| `corepack pnpm --filter @bonbon/affiliate-core test` | 44/44 |
| `corepack pnpm typecheck` | exit 0 |
| `corepack pnpm lint` | exit 0 |
| `corepack pnpm build` | exit 0; >500 kB chunk warning only |
| `git diff --check` | exit 0 |
| Reviewer adversarial probe | 20/20 assertions |

Environment here: Node 26.13.1, pnpm 11.1.2, Vitest 5.1.0. The report states Node 22.23.0;
both environments pass, so the counts are not version-specific.

## Findings (all non-blocking)

1. **Not reachable in the app yet.** `src/app/router.tsx` renders `PagePlaceholder` for
   every page except `/settings`; `ConverterPage` is mounted only in tests. The report
   assigns routing to P03-T07, so this is a scope boundary, not a regression — but no
   user can see these states until that lands.
2. **`AttributionBadge` trusts a `record` prop without validating it.** Both current
   callers pass a validated record (`ConverterPage`, `AttributionEvidenceCard`), so no
   fail-open path exists today. Hardening suggestion: validate inside the badge.
3. **Unknown extra keys are ignored** by `isValidAttributionRecord` (e.g. a rogue
   `clicks: 100` on an UNVERIFIED record is accepted). The UI only reads declared
   fields, so zero-fake-KPI still holds; reject unknown keys if strictness is wanted.
4. **Vietnamese-only labels.** `labelEn` is defined but unused; the repo has no i18n
   layer, so this is consistent today. A locale selector would need badge/card changes.

## Not verified / out of scope

- Live Shopee dashboard, order, or commission integration — no external account was
  contacted, by design of the task.
- Browser/visual check — the page has no route, so component tests are the available
  surface.

## Files written by this review

- This report.
- Temporary probe scripts under `$TMPDIR/opencode` (`vera_attr_probe.mjs`, `vera_dbg.mjs`).
- `dist/` output from `pnpm build` (gitignored).
- No source file or test file was modified.
