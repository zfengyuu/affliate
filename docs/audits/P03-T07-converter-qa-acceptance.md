# P03-T07 — QA Acceptance: Converter UI, batch paste, routing

**Verdict:** PASS — retest on `5760497` clears the remaining row-copy label defect; document-scope axe on `/converter` reports 0 violations in default, copy-all copied, and row-copied states.
**Reviewer:** Vera QA
**Date:** 2026-11-17
**Base:** `767cf1d` · follow-ups `a666f81`, `235e730`, `d69dbcb`
**Retests:** `6d2dec7` (batch labels), `5760497` (row copy label)
**Report under review:** `.openbot/reports/P03-T07.md`

## Blocking finding

**AC 1 full-document axe audit is not clean.** The repo test
(`src/app/router.test.tsx:97`) calls `axe.run(container)` in jsdom, which does not catch
WCAG 2.5.3 ("Label in Name"). A real browser run on `http://localhost:5199/#/converter`
with the repo's own `axe-core@4.14.1` against `document` reports:

| Rule | Impact | Nodes |
|---|---|---|
| `label-content-name-mismatch` | serious | `button[data-testid="export-csv-btn"]`, `button[data-testid="export-json-btn"]` (and `copy-all-btn` while showing "Đã sao chép tất cả") |

Cause: visible labels are "Xuất CSV" / "Xuất JSON" / "Sao chép tất cả (3)" / "Đã sao
chép tất cả", while `aria-label` is "Xuất danh sách hợp lệ sang CSV" / "Xuất danh sách
hợp lệ sang JSON" / "Sao chép tất cả liên kết hợp lệ". WCAG 2.5.3 requires the visible
text to be part of the accessible name.

Fix (small, in `src/components/converter/batch-actions-bar.tsx`): make each aria-label
start with the visible text, e.g. `Xuất CSV danh sách liên kết hợp lệ`,
`Xuất JSON danh sách liên kết hợp lệ`, and make the copy label track its state
(`Sao chép tất cả ${validCount} liên kết hợp lệ` / `Đã sao chép tất cả liên kết hợp lệ`),
or drop `aria-label` where the visible text already names the action.
Re-run: `axe.run(document)` on `/converter` must show 0 violations.

## Passing criteria (independently checked)

| Criterion | Result | Evidence |
|---|---|---|
| AC 4 route mounts real page, H1, mock badge | PASS (except axe) | Real browser: H1 "Chuyển đổi liên kết", badge "MẪU · KHÔNG PHẢI DỮ LIỆU THỰC", no placeholder |
| AC 1 preview transparency | PASS | Real render: redirects trace (2 steps), shop_id/item_id, exact `https://shopee.vn/product-i.{shopId}.{itemId}`, sub_id |
| AC 2 exact copy + success feedback | PASS | Row copy showed "Đã chép" only after clipboard resolved; failed-write case covered by test; clipboard contents could not be read back (permission denied) |
| AC 3 disabled actions on failure | PASS | Fresh page: copy-all/CSV/JSON disabled at 0 valid; invalid rows 4–5 copy disabled; exports filter invalid rows |
| Variant handling | PASS | Real render shows `model_id: 999` + SKU warning; canonical URL excludes SKU |
| Prose URLs | PASS | Reviewer probe: 37/37 incl. `. , ; ! ? "` and unmatched `)` |
| P03-T06 invariants | PASS | Every row and header show "Chưa xác minh"; no KPI fields; 4 reference cards show Level 1–4 only |

## Independent runs

| Command | Result |
|---|---|
| `corepack pnpm@11.1.2 test` | 11/11 files, 101/101 tests |
| `--filter @bonbon/contracts test` | 6/6 |
| `--filter @bonbon/affiliate-core test` | 44/44 |
| `typecheck` / `lint` / `build` | exit 0 / 0 / 0 |
| `git show --check HEAD` | exit 0 |
| Reviewer engine probe (`converter-engine.ts`) | 37/37 assertions |
| Real browser, axe 4.14.1 `document` scope | **2 persistent violations (serious)** |

Variant probes that fail closed as required: 21-digit ID, `1.5`, `1e3`, direct
`?display_model_id=`, duplicate keys, nested `display_model_id`, non-exact `extraParams`
key. 20-digit string and numeric token accepted; metadata preserved.

## Not verified / notes

- Clipboard payload could not be read back in the real browser (read permission denied);
  exact batch payload is asserted by the repo test.
- Download of CSV/JSON not exercised end-to-end in the browser (would write a file);
  formatting verified by tests and the engine probe.
- `formatRowsAsCsv` returns a header-only string for all-invalid input; the export guard
  `if (!csvContent) return` is therefore dead code. No user impact because the buttons
  are disabled at 0 valid rows.

## Retest 2 on `5760497` (row copy label)

- Row button now flips to `aria-label="Đã chép liên kết hàng 1"` with visible "Đã chép";
  `axe.run(document, { runOnly: ["label-content-name-mismatch"] })` immediately after the
  click reports 0 violations. Default row-copy state also clean.
- Full document audit, three consecutive runs (immediately after sample render, at 300 ms,
  and settled): 0 violations, 46 passes each.
- One `color-contrast` violation appeared in the very first audit right after the sample
  rows inserted, then could not be reproduced in three subsequent identical runs. Treated
  as a first-paint timing artifact, not a finding. `color-contrast` stays "incomplete"
  (21 nodes) in axe's own classification and still needs manual review by design.

Retest commands: `corepack pnpm@11.1.2 test` → 11 files / 103 tests pass; contracts 6/6;
affiliate-core 44/44; typecheck, lint, build exit 0; `git show --check HEAD` clean.

## Retest on `6d2dec7` (aria-label fix)

Fixed and verified in a real browser (axe 4.14.1, `document` scope, 46 passes):

- `export-csv-btn` / `export-json-btn`: visible "Xuất CSV" / "Xuất JSON" is now a prefix of
  the accessible name. Document audit: 0 violations.
- `copy-all-btn`: visible "Sao chép tất cả (3)" ↔ `aria-label` "Sao chép tất cả (3) liên kết
  hợp lệ"; success state visible "Đã sao chép tất cả" ↔ "Đã sao chép tất cả liên kết hợp lệ".
  Both states audited: 0 violations.

**Still failing — same rule, different control:** `copy-row-btn-*` keeps the static
`aria-label` "Sao chép liên kết hàng 1" while its visible text becomes "Đã chép" for 2 s
after a successful copy. `axe.run(document, { runOnly: ["label-content-name-mismatch"] })`
immediately after clicking row 1 reports the node. The new regression test only covers the
batch action bar, so it does not catch this state.

Fix: make the row button's label track `copiedRowId` (e.g. `Đã chép liên kết hàng ${n}`)
and extend the axe test to the row-copied state. Then re-run the same document audit.

Retest commands: `corepack pnpm@11.1.2 test` → 11 files / 102 tests pass; contracts 6/6;
affiliate-core 44/44; typecheck, lint, build exit 0; `git show --check HEAD` clean.

## Files written by this review

- This report.
- Temp probe `$TMPDIR/opencode/vera_p03t07_probe.mjs`; Vite log in the same directory.
- `dist/` from `pnpm build` (gitignored). Dev server stopped; browser tab closed.
- No source, test, or report file was modified.
