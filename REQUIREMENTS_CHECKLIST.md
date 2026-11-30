# Requirements Checklist — Apple Springs ISD Library

Legend: `[x]` implemented & covered by automated tests · `[~]` implemented, partly tested or with known limits · `[ ]` not started · `[-]` waiting on a school decision or credentials

Tests: `npm test` runs 83 unit and integration tests. `npm run test:e2e` runs 25 browser workflows. `npm run lint` and `npm run typecheck` are clean, and `npm audit` reports 0 vulnerabilities. All pass as of 0.10.0.

## Phase 1 — Foundation
- [x] Project structure, TypeScript type checking, build, versioned migrations
- [x] Normalized schema with constraints, partial unique indexes, append-only ledger and audit triggers
- [x] Individual local accounts, bcrypt, DB-backed sessions, logout, 8 h expiry
- [x] Lockout after 5 failed sign-ins + per-IP rate limit
- [x] Sessions invalidated on disable, role change and password reset
- [x] Default roles (Administrator, Staff), custom roles, 35 separate permissions, enforced on every route
- [x] No self-privilege escalation; the last administrator is protected; role changes audited
- [x] Emergency admin recovery (`npm run reset-admin`), documented
- [x] Audit infrastructure; settings with reason + audit
- [x] Dashboard: live statistics, quick actions, attention items
- [x] Health endpoint + System status page
- [x] School-managed sign-in: Google Workspace (OpenID Connect + PKCE), domain- and account-restricted, local accounts as fallback. Tested against a local mock provider; **needs the school's OAuth client to go live**

## Phase 2 — Catalog & copies
- [x] Editions vs. physical copies; edition fields; staff-only notes kept private
- [x] Sequential copy IDs (AS0001 → AS10000+), never reused, DB-unique, configurable prefix
- [x] Genres (add/rename/merge/retire with explicit migration), formats (retire with reassignment), tags, multi-series with unknown order
- [x] Search: partial matches, typo tolerance, combined filters, sorting (filing order ignores "The/A/An"), pagination, exact copy-ID lookup, saved searches
- [x] Duplicate edition review (ISBN/title/author/publisher/year) with "distinct edition" reason
- [x] ISBN lookup (Open Library) with per-field accept/reject; manual edits flagged and never overwritten silently; manual retry, plus an automatic background retry that only stores suggestions for review (tested with a simulated source)
- [x] Cover upload/replace, cover download from lookup, placeholder
- [x] Code 128 labels (QR optional), letter sheets + thermal, batch, print preview, configurable layout, ISBN labels, reprint
- [x] USB keyboard-wedge scanning; manual entry
- [x] Camera scanning on phones, tablets and laptops: built-in BarcodeDetector where available, otherwise a bundled ZXing decoder served by the host (works on iPhone/Safari, Firefox, Windows/Linux browsers; no outside internet). Tested end-to-end with a simulated webcam; needs HTTPS on devices other than the host
- [~] Comics collection view and comics-only inventory scope
- [x] Authorized edition merge: impact preview (copies, loans, holds, conflicting holds), atomic with rollback tested, FIFO preserved, source archived, audited

## Phase 3 — Borrowers & circulation
- [x] Borrowers: permanent library ID, private school ID, categories, archive/restore with audit, name search with disambiguating info
- [x] Roster CSV import: preview, validation, school-ID matching only, flags (same name, archived), commit once, stale-row protection, job history
- [x] CSV **and Excel (.xlsx)** imports for borrowers and the catalog (old .xls not supported)
- [x] Catalog import: preview, validation, add-copies by ISBN, duplicate flags, never edits existing records, single-transaction commit, re-import protection
- [x] Configurable categories (limit, loan days, calendar/school days, renewals); policy snapshot stored per loan
- [x] Immediate and batch checkout through the same rules; atomic batch; default mode per staff account, overridable per workstation
- [x] Limits count overdue books; overdue blocks checkout; fines don't; held/damaged/lost/missing/repair copies blocked
- [x] Concurrency: duplicate checkout and limit races tested through the HTTP API
- [x] Returns with exception review (unknown copy, not on loan, already returned, lost) — nothing is guessed
- [x] Overdue fee $0.50 per calendar day, posted once, stops at the effective return date; authorized date correction with a linked entry
- [x] Renewals (1 default, blocked by holds and when overdue, history kept)
- [x] Copy status history separate from condition history

## Phase 4 — Holds & finance
- [x] Edition-level FIFO holds, duplicate prevention, queue position, authorized reorder with reason
- [x] Return → assign to next hold → "Held for pickup"; pickup restricted to that borrower
- [x] 5-school-day pickup window; idempotent expiry safe after downtime; release to the next hold or the shelf
- [x] Ready-for-pickup list, contact-attempt log (never claims delivery)
- [x] Append-only ledger: overdue, replacement, other charges, payments (partial/multiple), waivers, corrections, refunds
- [x] Separate permissions; reasons required; optional two-person approval
- [x] Damage → repair → clear; missing (no charge); lost (fees stop at lost date; replacement only with permission); recovery with review
- [ ] Optional damage photos (not built; text damage notes and condition history work)

## Phase 5 — Inventory & reports
- [x] Scan + manual-checklist inventory sessions, scoped, resumable, duplicate-safe, idempotent offline scans
- [x] Discrepancy review: nothing automatic; explicit approval with reason; never touches active loans or charges
- [x] All 7 reports, on-screen + print layout; CSV export (audited, formula-injection safe); filters preserved
- [x] Report PDF export (server-generated, with filters shown) as well as CSV and print view
- [x] Public catalog (allow-listed fields) and searchable PDF book directory

## Phase 6 — Reliability & administration
- [x] Overdue reminder review queue with recheck before deciding; manual workflow
- [x] Email (SMTP) sending of approved reminders and pickup notices to the student’s school email: recheck before send, double-send protection, honest delivery states, failures surfaced. Tested with a simulated mail server; **needs an SMTP relay to go live** (text messaging removed in 0.26)
- [~] Offline queue for returns, checkouts, renewals, holds and inventory scans: unique IDs, pending until host confirmation, full re-validation, idempotent retry, conflicts kept for review (tested). Limits: the queue lives in browser storage (not encrypted at rest; holds copy IDs and borrower record numbers only), and offline checkout needs the borrower selected before the outage
- [x] Encrypted backups, verification, restore test, guided restore with safety copy, automatic daily schedule, USB download
- [x] System status page
- [x] Settings administration (policies, calendar, categories, vocabularies, labels, public fields, backups, reminders)
- [x] Retention: validated policy (default keep everything); preview + manual, reasoned, audited anonymization of eligible archived borrowers; tested
- [-] Actual retention periods: school decision
- [~] Standby host: documented manual procedure (no automated handover)

## Phase 7 — Testing & release
- [x] Unit tests: fines (weekends/breaks), due dates (school calendar), limits, renewals, holds, statuses, ledger, permissions, IDs past AS9999, import validation, filing-order sort
- [x] Integration tests: checkout/return, batch rollback, concurrency, hold vs. renewal, hold fulfilment, ledger, roster import, inventory, backups, offline retries/conflicts, role enforcement, public privacy
- [x] Browser end-to-end tests: sign-in, add edition + copies, labels, borrower, checkout, renew, return with fee, hold fulfilment, damage/repair, lost + replacement, payment, report export, roster import, public PDF + privacy, backup + restore test, keyboard skip link and focus
- [x] Restore of the database: automated test of full restore, safety copy, wrong-key refusal leaving the database untouched; `npm run restore` command uses the same routine
- [x] Clean-install verification (fresh folder: `npm ci`, build, migrate, seed, start, sign in)
- [x] ESLint configuration (`npm run lint`), including a rule against `innerHTML`
- [~] Accessibility: labels, keyboard navigation, visible focus, text + color status badges, `<dialog>` modals, live regions. No formal screen-reader audit yet
- [~] Performance: indexes and pagination throughout. Not load-tested with tens of thousands of records
- [x] Documentation: install/network/troubleshooting, staff, admin, backup/recovery, privacy/security, approvals list
- [x] Synthetic demo dataset in a separate database with one-command removal

## Added in 0.11.0 (beyond the brief)
- [x] Quick add for donations, with undo and a needs-details list (tests: integration)
- [x] Automatic switch-over and pre-upgrade encrypted backup when a newer version starts (tests: integration; package smoke test)
- [x] Featured books and new arrivals on the student catalog (allow-listed fields; tests: integration)
- [x] Self-service return station: returns only, no names/fines, staff password to close (tests: integration + browser)
- [x] Library cards with Code 128 barcodes; card scan at checkout; hashed sign-in codes (tests: integration)
- [x] End-of-year tools: archive by grade with preview, grade promotion, books-out and year-end reports (tests: integration + browser)
- [x] Books nobody reads report; Charts page (tests: integration + browser)
- [x] Move to another computer (passphrase-encrypted file; only into a new copy, on that computer; tests: integration)
- [x] Student accounts and reviews, off by default; moderation queue; grade-only attribution (tests: integration + browser)
- [x] School approved student accounts — on by default from 0.11.1 (reviews still off until turned on)

## Known limitations / remaining work (0.3.0)
- Google sign-in, email and texts are built but switched off until the school supplies credentials; they are tested only against simulated providers.
- Damage photos are not supported.
- Camera scanning has been tested with a simulated camera, not yet on a physical iPhone/Android phone.
- No formal screen-reader audit, and no load test with tens of thousands of copies.
- The standby host is a documented manual procedure, not an automated handover.
- [x] HTTPS: certificate tool (school CA) with HTTP redirect and expiry warnings; IT must install the root certificate on devices.
