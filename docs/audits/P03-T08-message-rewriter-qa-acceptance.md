# P03-T08 — QA Acceptance: Manual message rewriter

**Verdict:** PASS — all five checklist items verified locally; no live Shopee, account, or sending used.
**Reviewer:** Vera QA
**Date:** 2026-11-17
**Commits:** `1e4c915` (implementation), `8e21ea5` (report), `b50ad7e` (review gate), `b8863d7` (badge label fix), `c18ed74` (qa pass docs)
**Report under review:** `.openbot/reports/P03-T08.md`

## Checklist

| # | Criterion | Result | Evidence |
|---|---|---|---|
| 1 | Non-Shopee URLs and prose/punctuation byte-for-byte unchanged | PASS | Probe: `https://example.com/a?b=1&c=%20#frag` intact; source/draft browser diff shows external URL and surrounding text identical; offsets slice back exactly |
| 2 | Source/draft diff, undo, editable draft, explicit copy, accurate clipboard error | PASS | Real browser: preview showed source + draft side by side; undo restored the original and disabled itself; editing set "Bản nháp đã được chỉnh sửa thủ công."; copy called the clipboard only on click (0 calls before/after preview, 1 after click, payload length = draft length); forced rejection showed the alert and no "Đã chép" |
| 3 | Duplicate and prefix-overlapping URLs converted independently | PASS | Probe with `…5.17 | …5.17 | …5.170 | …5.170`: 4 links, 4 distinct offsets, 4 affiliate URLs, separators intact |
| 4 | `/message-converter` route, navigation, labels, live status, axe | PASS | Real browser: H1 "Chuyển đổi tin nhắn", sidebar entry present, labelled inputs, `role="status"` live text update; `axe.run(document)` 0 violations, 42 passes |
| 5 | Drafts stay UNVERIFIED; nothing sends or copies automatically | PASS | Visible "UNVERIFIED · Chưa xác minh" badge; zero clipboard calls during preview; no send control exists; no external network requests (resource hosts: localhost only) |

## Edge cases probed

- Prose punctuation after a converted URL: `.` `,` `;` `:` `!` `?` `…` `“”` `()` `[]` — all preserved after the replacement.
- Unsupported/oversized unchanged: short slug, `an_redir`, 21-digit shop or item ID, malformed path, look-alike host
  `shopee.vn.evil.com`, credentials in URL, custom port.
- 100,001-character message: rejected whole (`MESSAGE_TOO_LONG`), text unchanged, no partial rewrite.
- Variant: `extraParams` model-ID warning shown in UI and engine; SKU not in the affiliate URL.
- Multiline prose and newline count preserved.
- Behavior worth knowing (not defects): a scheme-less `shopee.vn/...` is left alone; two URLs with no separator
  between them are one token and stay unchanged; short links are not resolved locally, by design.

## Independent runs

| Command | Result |
|---|---|
| `corepack pnpm@11.1.2 test` | 12/12 files, 111/111 tests |
| `--filter @bonbon/affiliate-core test` | 50/50 |
| `--filter @bonbon/contracts test` | 6/6 |
| root and affiliate-core `typecheck` / `lint` | exit 0 each |
| `build` | exit 0; 648.85 kB chunk advisory only |
| `git show --check HEAD` | exit 0 |
| Reviewer probe (`message-rewriter.ts`) | 58/58 assertions |
| Real browser at `/#/message-converter` | axe 0 violations; clipboard 0 → 1 call as expected |

## Retest on `b8863d7` (badge label)

- The `aria-label` was removed from the UNVERIFIED badge; the visible text still reads
  "UNVERIFIED · Chưa xác minh" and the span now has no prohibited attribute.
- `axe.run(document)` on `/#/message-converter` after a preview: **0 violations, 42 passes,
  0 incomplete** — the earlier `aria-prohibited-attr` review item is gone. A focused
  `aria-prohibited-attr` run also reports 0 violations and 0 incomplete.
- Five original criteria re-checked: two duplicate Shopee links converted independently
  (2 affiliate URLs + 1 unchanged external URL), clipboard called 0 times before copy and
  1 time on click, undo restored the original text, live status updated, UNVERIFIED visible.
  Engine probe re-run: 58/58. Suites: 111/111, affiliate-core 50/50, contracts 6/6;
  typecheck, lint, build, `git show --check` all clean.

## Minor advisories (not blocking)

1. ~~The UNVERIFIED badge carries `aria-label` on a plain span.~~ Resolved in `b8863d7`;
   verified in the retest above.
2. No other axe findings; colour-contrast was checked with the rule enabled.

## Not verified

- Real clipboard *contents* (read permission denied); payload length matched the draft and the write call was
  observed, and the exact payload is covered by the repo test.
- No live Shopee/API, credentials, accounts, or sending were used, per instructions.

## Files written by this review

- This report.
- Temp probe `$TMPDIR/opencode/vera_p03t08_probe.mjs` and Vite log in the same directory.
- `dist/` from `pnpm build` (gitignored). Dev server stopped; browser tab closed.
- Pre-existing unstaged P00/P01 metadata edits were left as they were; no source, test, or report file was modified.
