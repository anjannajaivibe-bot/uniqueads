# Unique Ads ERP release review | 14 December 2026

## Baseline and isolation

Local main was clean at 6f0692a. Fetch and fast-forward reached 82fd60d74bf7824ae58e9f9db104b3aba9da8795. Vercel returned READY and production for that SHA at uniqueads.jaivibe.com. Changes are on audit/erp-regression. No push, Vercel deployment, Neon branch creation or production write.

Neon small-grass-57789177 listed only production. Read-only catalog checks covered authentication and evidence columns, selected indexes, the completion trigger and the two payment routines. The deployed payout routine uses verified area but does not reference contract_area_sqft. No customer, staff, payment or photo records were retrieved. Tests run migrations against fresh in-memory PostgreSQL via PGlite, with generated fixtures. The browser suite routes Neon HTTP calls to that database, and S3 PUTs to a loopback stub.

## Defect register

| ID | Priority | Observation and fix | Local evidence |
|---|---|---|---|
| 01 | Critical | Next 16.4.0 stopped the build. Production dependency audit also flagged Zod. Updated Next to 16.4.6 and refreshed the Zod lock. | Clean build and npm production audit |
| 02 | High | Password session lookup passed the full database row to the client shell. Limited the projection, cached it per render and bound signed sessions to the password change timestamp. Disabled linked workers fail authentication. | Browser checks for hash marker, reset invalidation and logout |
| 03 | High | Root proxy was absent from the build. Moved into src with protected path matchers. Restricted login return paths and aligned quotation print access with operations. | Build lists Proxy, guest and role redirects, public paths load |
| 04 | High | A clean database failed 18 of 172 original SQL preparations. Migration 006 fills missing login, credential and live photo schema and installs the proof trigger if missing. | Fresh and repeated migrations plus SQL preparation |
| 05 | High | Half-paise cases rounded inconsistently. Invoice and quotation headers used unrounded lines. Shared integer-scaled arithmetic now sums rounded lines and rounds each GST component. | 0.5 × 2.01 = 1.01, two lines = 2.02. Intra and interstate GST assertions |
| 06 | High | Full balance input rejected 102.01 after 100 paid on 202.01. Calculate the maximum in paise. Protect payment-managed invoice states and use the correct entity in the WhatsApp draft. | Exact remainder accepted, invoice paid, Unique Advertisers print |
| 07 | High | Whole-order payment used entered site area as denominator even for an incomplete allocation. Migration 007 uses the greater of contract and entered area. Final requires full verified coverage for whole-order assignments. | 25 verified of 100 at 1 per sq.ft permits 25, rejects 26 and premature final. Final 75 succeeds after remaining proof |
| 08 | High | Allocation precheck alone could race. Migration 008 serializes site area checks. Block premature order closure and keep invoice issue from marking unfinished work invoiced. | Over-allocation rejected by action and database |
| 09 | High | Direct receipts could leave invoices unpaid. A single open invoice now receives matching credit. Ambiguous and oversized receipts are rejected. Invoice creation writes header, items, credit allocation and activity atomically with stale-credit guard. Quotation headers and lines also commit together. | Direct receipts 19.99 + 180.01 settle 200. Excess rejected. Pre-invoice credit carried once |
| 10 | High | An unrelated receipt could offset unpaid invoices. Use non-cancelled invoice balances for receivables, include historical payouts for inactive workers, exclude cancelled sites from progress and cancelled orders from month value. | Query review, preparation, dashboard and report rendering |
| 11 | Medium | Customer activity displayed lead results. Removed that request and computed full account totals independently of limited history rows. Folded the order receipt query into order lookup. | Customer and order detail rendering |
| 12 | High | Missing GPS numbers became zero. Require numeric inputs, preserve signed planning coordinates, verify photo evidence, and save manual progress/history together. Supervisors no longer clear client approval. | Blank GPS and decreasing area rejected, partial and completion evidence accepted, review required |
| 13 | Medium | Server validation discarded entries or produced generic failures. Shared form displays approved validation messages and disables controls while saving. Work orders, commercial documents, receipts, expenses and payouts use stable submission IDs. | Double-click, missing references, over-allocation, GSTIN, duplicate login and payment errors |
| 14 | Medium | Mobile print overflow and desktop report grid overflow. Constrained print preview and grid panels, improved touch controls and preserved paise. | Edge viewport checks at 360 × 800 and selected desktop routes at 1280 × 800 |
| 15 | Medium | Invalid route UUIDs and impossible report dates could reach PostgreSQL. Reject malformed IDs and default invalid dates using the India business calendar. | Type check and malformed date navigation |
| 16 | High | Unused legacy user upsert could overwrite roles by email. Removed the unreferenced action. Staff management now sets explicit access state, aligns password length with login and avoids logging database exceptions. | Staff creation, validation and settings checks |

## Coverage and reproduction

Use Node 26, installed Edge, and free loopback ports 3197 and 3198. From the repository root run the following commands.

```powershell
npm ci
npm ci --prefix tests
npm run lint
npm run build
npm audit --omit=dev
node tests/sql.mjs
node tests/ledger.mjs
node tests/browser.mjs
```

The SQL test parses TypeScript tagged sql templates and prepares them without parameter type hints. Original order jsonb_build_object arguments already used explicit casts at the verified SHA. Quotation JSON uses typed columns and ledger JSON uses typed PL/pgSQL arguments. Preparation verifies syntax, schema and type inference. It does not execute every data-dependent branch.

The browser suite covers public home, install, login, unauthorized, dashboard, customers, workers, orders, field progress, live capture, quotations, invoice creation and details, both print views, finance, collections, worker payments, reports, photo reports, settings, entities, users and all retired lead redirects. It checks login, logout, staff management, live upload and both disabled upload routes, manifest, icons, service worker, robots and sitemap. Five retired lead actions remain disabled by design.

| Role | Expected scope |
|---|---|
| Super admin | All active modules and user management |
| Operations manager | Customers, orders, workers, quotations, field work and reports |
| Supervisor | Field dashboard, assigned work and evidence |
| Accounts | Finance, collections, payouts, invoice print and reports |
| Legacy sales | Limited dashboard. Retired lead routes redirect to orders, which requires operations access |

## Release gates and rollback

1. Obtain explicit release and database approval. Verify production project, deployment SHA, database branch, restore window and a usable backup. Save the existing function and trigger definitions. Review all migration differences before execution.
2. Rehearse on a separate authorized database. Confirm whole-order cap, receipt matching, advance treatment, account deactivation and print permissions with operations and finance. Check historical unmatched receipts, duplicate references and partial allocations. No historical corrections are included.
3. Apply 006 through 008 in order under a controlled write pause before releasing the app. Do not replay 001 through 005 on production. Migration 008 is required by the payment forms. Deploy the approved commit once. Existing sessions require fresh login. Smoke-test public SEO, login and read-only balances. Use isolated data for writes.
4. For rollback, pause entries, restore the verified baseline deployment, restore the prior payout function from the saved definition and disable only the newly introduced 008 triggers after checking dependencies. Retain additive schema, submission claims, evidence and ledger rows. Reconcile entries made since release before reopening writes. Avoid a blanket database restore that would lose valid new transactions.

## Limits

No production mutations, real-device GPS or physical camera capture, real object storage round-trip, physical PWA install, offline use, external messages, live concurrency, production load test or complete WCAG certification. Local timings include fixture and test-adapter costs. The service worker intentionally has no private offline cache. Browser checks sample authorization paths, not every role against every record. Submission replay guards do not prevent a person starting a separate new form for the same invoice-only reference. The business rule for shared invoice references requires confirmation. Existing paged or limited lists can omit older records. Test tooling is isolated under tests and is not an application dependency.

## Final local run

- TypeScript, optimized build including Proxy, and git whitespace checks passed. Production package audit reported zero known vulnerabilities.
- All 160 remaining SQL tags prepared after query consolidation. Pricing and ledger assertions passed, including repeated application of 006 to 008.
- Edge completed 63 timed document navigations with a median 65 ms to DOMContentLoaded, including localhost and fixture processing. The run recorded 548 SQL adapter calls across page loads, prefetched routes and writes. No uncaught browser error or viewport overflow assertion failed.
- All 25 active server actions were invoked. The baseline contained one additional unused user upsert, removed in this change. Expected negative cases included SQLSTATE P0001 for the excessive receipt and payout and 23505 for a duplicate username. Checks covered all five roles, staff reset and access switching, session expiry after credential changes, denial of unauthenticated and unauthorized requests, homepage canonical, structured data presence and image alt attributes.
- Node printed a non-fatal module-type warning when loading application TypeScript directly in tests. The build used the normal Next.js toolchain.
