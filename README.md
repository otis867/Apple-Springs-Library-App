# Apple Springs ISD Library Management System

A browser-based library system for the Apple Springs ISD school library. One library computer (the **host**) runs the
application and its database; other staff computers on the school network use it through an ordinary web browser.
No subscriptions, cloud accounts or paid services are needed.

**Status:** version 0.11.0. All seven phases are built and tested, plus HTTPS, Google sign-in, and email/text reminders. Read
[REQUIREMENTS_CHECKLIST.md](REQUIREMENTS_CHECKLIST.md) for exactly what is done, what is partial, and what needs school approval.

## What it does
- **Catalog**: editions (title records) kept separate from physical copies. Every copy gets its own ID (`AS0001`, …); numbers stay tidy (the highest matches the number of copies) until a copy's label is printed, and a printed number is never changed or given to another book. ISBN lookup, covers, genres, formats, tags, series, duplicate review, a comics view, and barcode labels.
- **Circulation**: immediate or batch checkout, fast returns with exception review, renewals, a hold queue and holds shelf, and school-calendar due dates.
- **Fines**: an append-only ledger. The default overdue fee is $0.50 per calendar day. Payments, waivers, corrections, refunds and replacement charges are each separate records.
- **Imports**: student rosters and catalog spreadsheets (CSV or Excel), always previewed before anything is saved.
- **Inventory**: scan-based or manual-checklist inventory sessions. Each discrepancy is reviewed explicitly; nothing becomes "lost" automatically.
- **Reports and charts**: 10 reports (including Books nobody reads and a Year-end summary) with print view and CSV export, plus a Charts page. There is also a public catalog page and a public PDF book directory, neither containing student data.
- **School extras**: quick add for donations, featured books and new arrivals, a self-service return station, printed library cards, end-of-year tools, and moving to a new computer in one file.
- **Student accounts (on; reviews optional)**: students see their own books and holds, place holds, and rate books; reviews are shown only after staff approve them.
- **Safety**: individual accounts, 39 separate permissions checked on the server, an audit log, encrypted and verified backups, restore tests, and an offline queue for returns.

## Easiest: double-click on Windows or Linux (no terminal)
**Windows 10/11:** download `AppleSpringsLibrary-<version>-windows-x64.zip`, right-click → *Extract All*, and double-click
**Start Library**. See `READ ME FIRST.txt` in the zip. Build it with `npm run package:windows`.

**Linux:**
Download `AppleSpringsLibrary-<version>-linux-x64.zip`, unzip it, and double-click **Start Library**. The browser opens and
asks you to create the administrator account. Everything it needs, including Node.js, is inside the zip, and no internet
connection is required. Data is kept in `~/AppleSpringsLibrary`, separate from the program, so updating means unzipping
the new version. See `READ ME FIRST.txt` in the zip. To build that zip yourself: `npm run package:linux`.

## Quick start (development / trying it out)
Requires **Node.js 20 or newer** (free from nodejs.org).
```bash
npm install
npm run migrate          # create/upgrade the database
npm run seed             # create the first administrator (prints a temporary password)
npm run dev              # start; open http://localhost:3000
```
To try it with **fictional demo data** (kept in a separate database):
```bash
npm run demo:load        # then: npm run demo   → sign in as demo-admin / demo-password-1
npm run demo:remove      # deletes all demo data
```

## Production on the library host
See **[docs/INSTALL_AND_NETWORK.md](docs/INSTALL_AND_NETWORK.md)**. In short: `npm ci && npm run build && npm run migrate && npm run seed`,
copy `.env.example` to `.env` and set `HOST=0.0.0.0`, then `npm start` (or install it as a service).

## Commands
| Command | Purpose |
|---|---|
| `npm start` / `npm run dev` | Run the server (built / development mode) |
| `npm run migrate` | Apply database migrations (safe to run any time) |
| `npm run seed` | Create the first administrator account |
| `npm run reset-admin -- <username>` | Emergency administrator recovery (on the host) |
| `npm run package:linux` | Build the double-click Linux package (bundles Node.js) into `release/` |
| `npm run make-cert -- <name> [ip]` | Create/renew the HTTPS certificate (school CA + host certificate) |
| `npm run restore -- <file.aslb>` | Guided restore from an encrypted backup (stop the server first) |
| `npm test` | Unit + integration tests |
| `npm run test:e2e` | Browser end-to-end tests (needs Playwright's Chromium) |
| `npm run typecheck` / `npm run lint` / `npm run build` | Type checking / lint / compile to `dist/` |

## Documentation
- [Network setup request for school IT](docs/IT_NETWORK_REQUEST.md)
- [HTTPS, Google sign-in, email & text reminders](docs/MESSAGING_AND_SIGN_IN.md)
- [Installation, network & troubleshooting](docs/INSTALL_AND_NETWORK.md)
- [Staff user guide](docs/STAFF_GUIDE.md)
- [Administrator guide](docs/ADMIN_GUIDE.md)
- [Backup & recovery guide](docs/BACKUP_AND_RECOVERY.md)
- [Privacy, retention & security, and items needing school approval](docs/PRIVACY_SECURITY.md)
- [Architecture decisions](ARCHITECTURE.md) · [Requirements checklist](REQUIREMENTS_CHECKLIST.md) · [Changelog](CHANGELOG.md)

## Project layout
```
migrations/          versioned SQL migrations (001 foundation, 002 core schema)
src/
  app.ts             HTTP API: every route declares the permission it needs
  server.ts          entry point (network binding, TLS, schedulers)
  db/                connection + migrations, seed, reset-admin, restore, demo data
  services/          business rules: catalog, circulation, holds, ledger, inventory, imports,
                     reports, backup, labels, public PDF, lookup, auth, audit, settings
  middleware/        network guard, CSRF guard, rate limiting
  lib/               dates/school calendar, error types
public/              browser app (plain JavaScript modules, no build step) + public catalog page
test/                unit, integration (HTTP) and end-to-end (Playwright) tests — synthetic data only
docs/                guides
```

## Updating dependencies
Run `npm outdated` and `npm audit` each term. Update one package at a time, then run `npm test && npm run test:e2e`
before deploying. Security-sensitive packages: `bcryptjs`, `helmet`, `express`, `better-sqlite3`.
