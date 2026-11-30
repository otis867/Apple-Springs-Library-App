# Architecture Decision Record

## Context
A school library starting from donated books with almost no budget. The users are school staff, not engineers. One host
computer serves the other school workstations over the LAN. The priorities are student privacy, record integrity, fast
everyday workflows, near-zero cost, and maintainability.

## Decisions

### 1. TypeScript on Node.js + Express (supersedes the earlier "Rust + Axum" note)
The earlier draft of this file named Rust/Axum, but the code supplied in the starter project was TypeScript/Express, and
the brief accepts a TypeScript backend. We kept TypeScript because it:
- matches the existing code;
- lets the backend and the browser use the same language, so future school or student maintainers need to learn only one;
- uses free, maintained, widely used libraries for every security-sensitive job: `bcryptjs` (password hashing),
  `helmet` (security headers), Node's built-in OpenSSL (AES-256-GCM backup encryption), `bwip-js` (barcodes),
  `pdfkit` (PDFs) and `csv-parse` (imports).

### 2. SQLite (WAL mode) rather than PostgreSQL
The brief allows a simpler database if we can show that it is safe. Our reasoning:
- **Concurrency.** There is one server process. Every multi-step write runs in a `BEGIN IMMEDIATE` transaction, so writes
  are serialized and one request can never see another's half-finished change. A school library has a handful of
  workstations doing a few writes per minute, far below SQLite's limits. The tests run concurrent checkouts of the same
  copy, and concurrent checkouts that approach a borrower's limit, through the HTTP API.
- **The database also enforces the rules**, not only the application: a unique partial index allows only one active loan
  per copy, holds are unique per borrower and edition, overdue charges are unique per loan, the ledger and audit tables are
  append-only (triggers), and CHECK constraints guard status values.
- **Recovery.** `synchronous=FULL` with WAL survives power loss. Backups use SQLite's online backup API (a consistent
  snapshot taken while the system is running), then integrity checks.
- **Cost and operations.** There is no database server to install, patch or secure. It is one file.
- **Upgrade path.** The SQL is standard and kept in versioned migrations. If the district later hosts the system centrally
  with many concurrent schools, moving to PostgreSQL is a contained change in `src/db` and the services.

### 3. A browser app with no build step
The frontend is plain JavaScript modules served as static files: no framework and no bundler. Future maintainers can edit
it with nothing more than a text editor. All text is inserted with `textContent`, never `innerHTML`, which prevents XSS.
A strict Content-Security-Policy allows only same-origin scripts.

### 4. Security model
- Individual accounts with bcrypt (cost 12). Sessions are random 256-bit tokens, stored only as SHA-256 hashes, in
  HttpOnly + SameSite=Strict cookies with 8-hour sliding expiry. Sessions are deleted when an account is disabled, its role
  changes, or its password is reset.
- 35 permissions, checked on the server for every route. Staff cannot change their own role or permissions. The last
  administrator cannot be disabled or demoted.
- CSRF: every state-changing request must carry a custom header, which a cross-site page cannot send.
- Network guard: connections from public (internet) addresses are refused unless explicitly allowed. By default the server
  listens only on 127.0.0.1.
- The public catalog uses separate endpoints that select an **allow-list** of bibliographic fields. Private fields are never
  queried, so they cannot be exposed by a frontend mistake.

### 5. Data integrity rules
- Editions and physical copies are separate tables. ISBN identifies an edition; the AS ID identifies a copy. Borrower IDs
  are library-generated (`B000001`), and the school ID is a private matching field.
- Loans record the policy, fee rate and due date that applied at checkout, so later policy or calendar changes never
  rewrite them.
- Money uses integer cents. The balance is always the sum of the ledger; mistakes are fixed with linked correction entries.
- Retry safety: checkout, return and renew accept a client transaction ID. A repeated request returns the original result.
  Requests that are refused are stored as *conflicts* for staff review rather than silently dropped.

### 5b. Circulation without printed labels
An ISBN identifies an edition, not a copy, so circulation by ISBN follows the "never guess" rule: checkout picks an
available copy (or the borrower's own ready hold); a return is automatic only when exactly one copy of that edition is
on loan, otherwise staff choose the borrower. Inventory refuses ISBNs (they cannot count copies). Copy labels remain the
recommended, unambiguous path.

### 6. Offline operation (limited, honest)
When the host can't be reached, a workstation can queue returns, immediate-mode checkouts, renewals, holds and inventory
scans. Each gets a unique transaction ID and a timestamp, and is shown as **Pending synchronization**. When the
connection returns, the host applies each item with the **normal rules** (limits, availability, holds, renewal
eligibility). Hold queue position comes from the host's clock at sync time. Items that pass become *Confirmed by host*.
Items that are refused become *Conflict*, are stored server-side with the original evidence, and are listed under
**Sync conflicts** for staff to resolve. Retries never apply an item twice.
Two disconnected computers cannot see each other's actions, so an offline checkout is never presented as valid until
the host confirms it. Borrower search needs the host, so offline checkout only works for a borrower selected before the
connection dropped. Staff should also keep the paper backup sheet.

## Accepted trade-offs
- SQLite ties the system to a single host process. That is fine for one school; see decision 2 for the upgrade path.
- HTTP on the LAN by default. HTTPS is supported (`TLS_CERT_FILE`/`TLS_KEY_FILE`) once IT can issue a certificate.
- The offline queue lives in browser storage, which is not encrypted at rest. It holds copy IDs only, never student data.
- Excel files must be saved as CSV before import. This avoids an unmaintained or vulnerable spreadsheet-parsing dependency.

## Decisions that need the school
See [docs/PRIVACY_SECURITY.md](docs/PRIVACY_SECURITY.md#decisions-requiring-school-approval).
