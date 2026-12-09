# OPENBOT TASK BOARD — ALL TASKS START AS TODO

Use `TASKS.json` as spec and `STATUS.json` as operational state. **Report immediately after every task DONE.**

## P00 — Product/Architecture

- [x] `P00-T01` **Đóng băng scope và thuật ngữ** (P0); deps: —; status: `DONE`
- [x] `P00-T02` **Lập evidence matrix Affinex** (P0); deps: P00-T01; status: `DONE`
- [x] `P00-T03` **Xác minh toolchain/preset b0** (P0); deps: P00-T01; status: `DONE`
- [x] `P00-T04` **ADR kiến trúc & threat model** (P0); deps: P00-T01, P00-T03; status: `DONE`
- [x] `P00-T05` **Thiết kế schema data + IPC v1** (P0); deps: P00-T04; status: `DONE`
- [x] `P00-T06` **Nguyên tắc status sau mỗi task** (P0); deps: P00-T01; status: `DONE`

## P01 — UI+Tauri Foundation

- [x] `P01-T01` **Khởi tạo shadcn b0 Vite React** (P0); deps: P00-T03, P00-T05; status: `DONE`
- [x] `P01-T02` **Thêm Tauri v2 vào Vite** (P0); deps: P01-T01; status: `DONE`
- [x] `P01-T03` **Thiết lập workspace, scripts và CI** (P0); deps: P01-T02; status: `DONE`
- [x] `P01-T04` **Thiết lập routing và app shell** (P0); deps: P01-T01, P00-T05; status: `DONE`
- [x] `P01-T05` **Áp dụng b0 design tokens và component library** (P0); deps: P01-T04; status: `DONE`
- [x] `P01-T06` **Mock repositories và seed UI** (P0); deps: P01-T04, P00-T05; status: `DONE`
- [x] `P01-T07` **Desktop UX: app state, tray, single instance** (P0); deps: P01-T02, P01-T04; status: `DONE`

## P02 — Local Data & Security

- [x] `P02-T01` **SQLite migrations initial** (P0); deps: P00-T05, P01-T02; status: `DONE`
- [x] `P02-T02` **Repository CRUD cho config/accounts/groups** (P0); deps: P02-T01; status: `DONE`
- [x] `P02-T03` **Secrets encryption và redact logs** (P0); deps: P02-T01; status: `DONE`
- [x] `P02-T04` **Typed IPC commands** (P0); deps: P02-T02, P00-T05; status: `DONE`
- [x] `P02-T05` **Activity audit log + health store** (P0); deps: P02-T01, P02-T04; status: `DONE`
- [x] `P02-T06` **Backup/export/retention policy** (P0); deps: P02-T01, P02-T03, P02-T05; status: `DONE`

## P03 — Shopee Affiliate Engine

- [x] `P03-T01` **Shopee URL parser unit engine** (P0); deps: P01-T03, P00-T05; status: `DONE`
- [x] `P03-T02` **Short-link resolver an toàn** (P0); deps: P03-T01; status: `DONE`
- [x] `P03-T03` **Canonicalization + variant warnings** (P0); deps: P03-T01; status: `DONE`
- [x] `P03-T04` **Affiliate converter strategy interface** (P0); deps: P03-T03, P00-T05; status: `DONE`
- [x] `P03-T05` **Shopee Open API adapter (credential-gated)** (P1); deps: P03-T04, P02-T03; status: `DONE`
- [x] `P03-T06` **Attribution validation states** (P0); deps: P03-T04; status: `DONE`
- [x] `P03-T07` **Converter UI & batch paste** (P0); deps: P03-T04, P01-T05, P02-T04; status: `DONE`
- [x] `P03-T08` **Manual message rewriter** (P1); deps: P03-T04, P03-T07; status: `DONE`

## P04 — Channel Adapters

- [x] `P04-T01` **Adapter interface & event envelope** (P0); deps: P00-T05, P02-T04; status: `DONE`
- [x] `P04-T02` **Mock adapter & simulator** (P0); deps: P04-T01; status: `DONE`
- [x] `P04-T03` **Sidecar Node build feasibility spike** (P0); deps: P04-T01, P01-T02; status: `DONE`; Linus PASS (`44344809`); Vera QA PASS (`134cc0e5`)
- [x] `P04-T04` **IPC Rust ↔ sidecar robust** (P0); deps: P04-T02, P04-T03, P02-T04; status: `DONE`; Linus PASS (`90b62b80`); Vera QA PASS (`18a006b1`)
- [x] `P04-T05` **Connection lifecycle state machine** (P0); deps: P04-T04, P02-T03; status: `DONE`; sidecar 32/32, Rust 52/52; Linus PASS (`954bb2fc`), Vera QA PASS (`10deb03e`)
- [x] `P04-T06` **Connections UI** (P0); deps: P04-T05, P01-T05; status: `DONE`; Linus PASS (`f77dd849`), Vera QA PASS (`9a4f7e53`)
- [x] `P04-T07` **Group sync & permission metadata** (P0); deps: P04-T01, P02-T02; status: `DONE`
- [ ] `P04-T08` **Zalo personal adapter experimental** (P1); deps: P04-T05, P04-T07; status: `IN_PROGRESS` (source branch `5be93e8`; default-off. User accepted offline integration scope at candidate `9deb013` on 2026-12-09; Vera offline QA and ARM64 smoke PASS at `c606d97`, screenshot accepted for visible default-off UI. Live account, QR, API, sends, x64 runtime and Developer ID distribution remain outside/unverified.)
- [x] `P04-T09` **Zalo OA GMF adapter feasibility** (P2); deps: P04-T01; status: `DONE`; Linus PASS (`483afa38`); Vera QA PASS (`23116ecf-6430-4058-878c-5b9e0084001d`)
- [ ] `P04-T10` **Telegram Bot API adapter** (P2); deps: P04-T01, P04-T04; status: `TODO`

## P05 — Automation Engine

- [x] `P05-T01` **Message ingestion + durable inbox** (P0); deps: P02-T01, P04-T02, P04-T04; status: `DONE`; Linus PASS (`9ba80c0d`); Vera QA PASS (`69f9a224`)
- [x] `P05-T02` **Source allowlist/consent enforcement** (P0); deps: P05-T01, P04-T07; status: `DONE`; implementation `43b64f3`, deadlock fix `731ae14`; Linus PASS (`68d74129`); Vera PASS (`8f4d4f9b`)
- [x] `P05-T03` **Content extraction & URL processing** (P0); deps: P05-T02, P03-T04; status: `DONE`; implementation `7deece6`, frame fix `4e05b21`; Linus PASS (`53613227`); Vera QA PASS (`7bd3e826`)
- [x] `P05-T04` **Duplicate detection & loop prevention** (P0); deps: P05-T03; status: `DONE`; implementation `44cd376`; Linus PASS (`e6753b5f`); Vera PASS (`7281f8ff`)
- [x] `P05-T05` **Routing rules engine** (P0); deps: P05-T04, P02-T02; status: `DONE`; implementation 2919d81; Linus PASS (`e65ce3e8`); Vera QA PASS (`779699ac`)
- [x] `P05-T06` **Durable publish queue & state machine** (P0); deps: P05-T05, P02-T01; status: `DONE`; implementation `ac7a128`, v4 restore fix `70c17c5`; Linus re-review PASS (`53fd567f`); Vera QA PASS (`02f2659e`)
- [x] `P05-T07` **Sender, rate limit & kill switch** (P0); deps: P05-T06, P04-T04; status: `DONE` (implementation `2f46172c`, fairness fix `79ba699`; Linus re-review PASS (`172224f1`); Vera QA PASS (`9ca203c3`); scope: queue/sender.rs, queue/mod.rs, commands/automation.rs, commands.rs, lib.rs)
- [x] `P05-T08` **In-group reply mode** (P0); deps: P05-T07; status: `DONE` (scope `8b6a12e`, implementation `31d7ea5`; focused 5/5, Rust 106/106, cargo check/rustfmt/diff pass; Linus PASS `66df364b`, Vera PASS `695436cb`; offline only; sandbox send deferred to P07-T05 behind P04-T08/P07-T03/P07-T04 + explicit user GO/NO-GO)
- [x] `P05-T09` **Cross-group republish mode** (P0); deps: P05-T07, P05-T08; status: `DONE` (scope `a65abf5`/`fd237b1`; implementation `23a6aad`; focused 4/4, Rust 110/110, cargo check/rustfmt/diff pass; Linus PASS (`c2db502b-4e83-4188-bd96-0224c5971394`), Vera PASS (`57cee1f8-3b2e-4f0b-8d04-6b08e7626950`); offline only)
- [ ] `P05-T10` **Schedule/quiet hours & job recovery** (P1); deps: P05-T06; status: `TODO`

## P06 — Desktop UI/UX

- [x] `P06-T01` **Onboarding wizard UI** (P0); deps: P01-T05, P03-T07, P04-T06, P06-T06, P06-T11; status: `DONE` (scope/status `82f17c5`; implementation `bc05c9a` contains five approved source paths; focused 32/32, app 226/226, typecheck/lint/build/Prettier pass; mock/local-only; 840.83 kB build advisory; Grace UX, Linus, and Vera PASS; Tauri GUI check not required for accepted mock/local scope)
- [x] `P06-T02` **Dashboard/health UI** (P0); deps: P02-T05, P04-T05, P05-T06, P06-T05; status: `DONE` (implementation `17cf15e`, stale dry-run fix `24a2d0a`; focused 31/31, app 179/179, typecheck/lint/build/Prettier/diff pass; Grace UX PASS `701291e8`, Linus PASS `0fe5b33e`, Vera QA PASS `0a42bac6`; mock/local-only; build advisory)
- [x] `P06-T03` **Groups UI & details drawer** (P0); deps: P04-T07, P01-T05; status: `DONE` (implementation `0b5cc81`, UX fix `608e3e4`, race fix `ab184a2`; 140/140 tests; Grace UX, Linus review, Vera QA PASS; mock-only, live sync unavailable)
- [x] `P06-T04` **Routing rules editor UI** (P0); deps: P05-T05, P06-T03; status: `DONE` (implementation `94c0739`, race fix `f90f611`; focused Routes 10/10, QA route+router 21/21, app 151/151; typecheck/lint/build/Prettier pass; Grace UX PASS `115b935d`, Linus PASS `bce80a50`, Vera QA PASS `c1710802`; mock-only; build chunk advisory)
- [x] `P06-T05` **Deal review queue UI** (P0); deps: P05-T06, P03-T07; status: `DONE` (implementation `c2868b8`, scheduled-MOCK fix `e743573`; app 163/163, workspace 98/98, Rust 117/117, typecheck/lint/build pass; Grace PASS `c05cc64c`, Linus PASS `e1dccb29`, Vera PASS `fa9656db`; mock-only; P05-T10 quiet-hours/recovery remains separately tracked)
- [x] `P06-T06` **History & event timeline UI** (P0); deps: P02-T05, P05-T07, P06-T06A; status: `DONE` (scope `a06d909`, start `233a35a`, implementation `32ea502`; focused 31/31, app 213/213; typecheck/lint/build/Prettier/diff pass; mock/local only; Grace PASS `397fe6e9`, Linus PASS `af88fec5`, Vera PASS `aa372d4c`; P06-T06A closure `daf728e4`; P06-T01 router handoff released)
- [x] `P06-T06A` **History API, audit timeline, and filtered export** (P0); deps: P02-T05, P05-T07, P06-T11; status: `DONE` (closure `daf728e4a2e0ce18831de7db1209514b7e8e64cb`; implementation `59a3fd74742ef05be6a3b69f9ca11d225e4e9a2e`; closure scope `f434ef738cc3f64f34a2f5df82e6d5917015cc3b`; protocol/checker PASS; Rust 129/129, app 195/195, contracts 8/8, client 18/18, audit 6/6; cargo check/typecheck/lint/build/rustfmt/Prettier pass; Linus PASS `d7e16c55-7cb0-4c86-8d48-e69b4736aa08`, Vera PASS `a71987ea-5b9b-4868-9859-c25b6a5cb76e`; mock/local SQLite only; next P06-T06)
- [x] `P06-T07` **Settings UX & operations** (P0); deps: P02-T03, P02-T06, P05-T07; status: `DONE` (implementation `5c181a4`, review fix `0d9a8c7`; 17/17 focused, 195/195 app tests; typecheck/lint/build pass on shared HEAD `cddadef`, including P06-T06A fix `59a3fd7`; Grace PASS `86e1964f` → Linus PASS `f2f741c3` → Vera PASS `a29e2af2`)
- [ ] `P06-T08` **Broadcast composer UI** (P1); deps: P05-T07, P06-T03; status: `TODO`
- [ ] `P06-T09` **Analytics UI & attribution import** (P2); deps: P03-T06, P06-T06; status: `TODO`
- [x] `P06-T10` **Polish UI design system/accessibility** (P0); deps: P06-T01, P06-T02, P06-T03, P06-T04, P06-T05, P06-T06; status: `DONE` (closure `5fad966`; Linus and Vera QA PASS recorded in the task report)
- [x] `P06-T11` **Affiliate profiles and generated attribution persistence** (P0); deps: P03-T04, P05-T03, P06-T05; status: `DONE` (implementation `778ce8b`; closure report/evidence in `.openbot/reports/P06-T11.md`; Rust 125/125, contracts 8/8, sidecar 8/8, client 16/16; combined HEAD `ea6649f` app 178/178/typecheck/lint/build pass; Linus PASS `5b847e7f`, Vera PASS `3878d535`; offline/mock only)

## P07 — QA & Distribution

- [x] `P07-T01` **Test harness & fixtures** (P0); deps: P01-T03, P00-T05; status: `DONE` (scope `88cc6f6`/`0c6d54a`; implementation `4d5d056`, fix `332ed41`; workspace 98/98, UI 160/160, clean Rust 110/110; Linus PASS `d6dcd539`; Vera QA PASS `0bd634d3`; mixed dirty P06 Rust failures documented in report)
- [x] `P07-T02` **End-to-end mock flows** (P0); deps: P05-T08, P05-T09, P06-T05; status: `DONE` (scope `fe33d24`, implementation `5044f93`, fixes `b8247db`/`7c44115`/`b41a452`/`31a01b0`, metadata `7d5dea4`; 26/26 E2E, 100/100 workspace pass; Linus review PASS `c0dd7a91`, Vera QA PASS; offline mock flows only, zero real connectors/credentials)
- [x] `P07-T03` **Recovery & idempotency stress** (P0); deps: P05-T06, P07-T02, P06-T06A; status: `DONE` (implementation `7788b787`; queue 6/6, sidecar 7/7, replay 1/1, Rust 135/135, sidecar package 36/36, workspace 100/100, cargo check/rustfmt/node/diff checks pass; Linus PASS `a686d9e2`, Vera QA PASS `a676b9eb`; test-only implementation with Ada-approved report-only scope amendment; offline/mock-only)
- [x] `P07-T04` **Security & privacy QA** (P0); deps: P02-T03, P03-T02, P07-T02, P06-T07; status: `DONE` (deps P07-T02, P06-T07 DONE; implementation `dbfb9c3`, root symlink fix `df6c993`; Alan PASS `53c0c32f`, Linus PASS `5301b0be`, Vera QA PASS `e5f46b4e`; security 11/11, Rust cleanup 5/5, converter/settings 63/63, E2E 26/26, typecheck/lint pass)
- [ ] `P07-T05` **Live sandbox GO/NO-GO** (P1); deps: P04-T08, P07-T04, P07-T03; status: `TODO` (includes any P05-T08 sandbox send only after all dependencies and explicit user GO/NO-GO on preview/target)
- [ ] `P07-T06` **Packaging Windows/macOS** (P0); deps: P04-T03, P07-T03, P06-T10; status: `IN_PROGRESS` (metadata `5422bd9`; packaging commits `08ba560`/`1f71dc9`/`c0a71cf`; planner 5/5; ARM64 and x64 app/DMG builds and verification PASS; ARM64 sidecar isolated-PATH smoke PASS; existing ARM64 DMG mounted read-only and verified; DMG-derived isolated test copy rendered UI, started unchanged bundled sidecar, persisted SQLite setting 30→37 across relaunch, and retained test data after app-bundle removal; actual ad-hoc/unsigned signing details and strict app verify failure recorded in STATUS.json; scope amendment `588bab2`; resolver `82180f1`, race fix `e432398`; Alan PASS and Vera QA PASS for final scoped changes; INSTALL runbook and P07-T06 report record Windows GNU library check PASS with external binaries disabled and default check failing on missing GNU sidecar; MSVC build, bundled sidecar, installer creation/launch, persistence, uninstall/data retention, and signing remain unverified pending an interactive Windows x64 host)
- [ ] `P07-T07` **Release docs & troubleshooting** (P0); deps: P07-T06, P06-T07; status: `IN_PROGRESS` (scope `65757b8`; docs `7c382ed`/`b34582b`/`59fde49`/`3729483`/`6363a54`; P07-T06 INSTALL resolver corrected in `68e1d21`; Mac ARM64 DMG-derived isolated-copy GUI/sidecar/persistence smoke passed at `10fde04`, with modified-bundle/signing caveats documented; UNKNOWN requires manual verification only; QR/signing claims aligned; Linus PASS at `cdcea3e`; Vera content review PASS, overall QA PARTIAL; README clone URL `32855a0`; GitHub fresh clone PASS at `79df9fe` on macOS ARM64 (290 tests, build, isolated Tauri UI and sidecar); post-uninstall retention is intended policy only (observed only for modified isolated macOS test-copy DB after .app removal); credential retention and Windows uninstall/data behavior remain unverified; Linus re-review PASS (reply 7320ed2a-5f8a-478c-956c-595f87a88e96) and Vera content QA PASS (reply a779a985-f034-4734-afe5-b5ecf045d872) on the retention correction at HEAD 6c5e0b3; Linus review and Vera content QA PASS at `377a68b`; overall QA PARTIAL pending P07-T06)
- [ ] `P07-T08` **Final QA signoff** (P0); deps: P07-T02, P07-T03, P07-T04, P07-T06, P07-T07; status: `TODO`

## P08 — Deferred Extensions

- [ ] `P08-T01` **Import Shopee conversionReport** (P2); deps: P03-T05, P06-T09; status: `TODO`
- [ ] `P08-T02` **Domain/shortlink service discovery** (P2); deps: P03-T04; status: `TODO`
- [ ] `P08-T03` **Additional marketplace connector interface** (P3); deps: P03-T04; status: `TODO`
- [ ] `P08-T04` **Multi-account and profiles** (P3); deps: P04-T05, P07-T08; status: `IN_PROGRESS` (candidate `agents/p08-p04-integration-candidate`, P08 `b5ef57e` + P04 `5be93e8`; Linus code and Alan security PASS at `d832e80`. Offline Rust 202/202, sidecar 77/77, app/UI 324/324, E2E 26/26, security 11/11; Vera exact-HEAD offline QA and ARM64 smoke PASS at `c606d97`. User accepted offline scope at `9deb013` on 2026-12-09; screenshot accepted for default-off UI. Stop-switch UI behavior, x64 runtime, Developer ID signing/distribution and live behavior remain unverified; task stays IN_PROGRESS. See `.openbot/reports/P08-P04-integration-candidate.md`.)
