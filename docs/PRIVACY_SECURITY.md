# Privacy, Retention & Security Configuration

This software is built to *support* the school's privacy and retention policies. It does **not** by itself make the school
compliant with FERPA, Texas records-retention schedules, or any other law. The school must review it.

## What student information is stored
| Field | Why | Who can see it |
|---|---|---|
| First/last name, grade | Identify the student at the desk | `borrowers.view` |
| Library ID (STU00001) | Permanent internal identifier | `borrowers.view` |
| Student username | Student sign-in | `borrowers.view` |
| School student ID | Match roster imports (private) | `borrowers.view` |
| School email (optional) | Reminders, pickup notices and Google sign-in | `borrowers.view` |
| Loans, holds | Circulation | `borrowers.view` |
| Charges, payments | Fines ledger | `finance.view` |
| Student email (optional) | Student Google sign-in, only if student accounts are on | `borrowers.view` |
| Student password (hashed) | Student sign-in, only if student accounts are on; a starting password is shown only on the printed card | nobody |
| Book reviews (optional) | Student ratings; public only after staff approval, shown with grade not name | `reviews.moderate` |

Nothing else is collected. Leave optional fields empty unless the school's workflow needs them.

## What is public
The public catalog (`/catalog`) and the PDF directory are built from an **allow-list** on the server: title, subtitle, author, ISBN, publisher, year, format, genre,
series, cover, reading level/age range (or "Not specified"), shelf location (can be turned off), and *counts* of available copies.
They never include student names or IDs, loan history, due dates, fines, staff-only notes, or audit data. The PDF has no
availability information at all. Individual titles can be hidden from the public catalog with *Show in public catalog*.
To turn off the public catalog entirely: Settings → `public_catalog_enabled = false`.
Featured books and new arrivals use the same allow-list. Approved student reviews show the star rating, the text and
"A student in grade N" — never a name or ID.

**Student pages without the certificate:** so that student sign-in works on any device on the school network, the
student catalog and student sign-in also work over plain http (staff pages never do). On an open or shared Wi-Fi, someone
on the same network could in principle see a student's password or their own book list. Devices that trust the
library certificate (or that IT has given it) use the secure connection automatically. Set `LIBRARY_STUDENT_HTTP=no` to
require the secure connection for students too.

**Student accounts** (approved by the school; on by default) let a signed-in student see only their *own* loans, holds and reading history. The
return station shows only the returned book's title and an instruction. Charts show counts only.

## Audit log
These events are recorded with the staff member, time and computer: sign-ins (successes, failures and lockouts), account,
role and permission changes, student corrections (which **fields** changed, not their values), archiving and restoring,
checkouts, returns, renewals and hold changes, lost/damaged/missing/recovery changes, every financial entry and approval,
inventory reconciliation, imports, report exports, label printing, PDF generation, settings, calendar and retention changes,
and backups, restores and restore tests.
The audit and ledger tables reject edits and deletions at the database level, and both are included in backups.
Passwords, session tokens and keys are never logged.

## Retention
Retention rules are a setting (`retention_policy`) organized by record category. **The default keeps everything**, because no
legal period has been approved. The system never deletes records just because a student becomes inactive; leavers are
archived. Changing retention requires the `retention.manage` permission and is audited.
Once the school approves a period, an administrator with `retention.manage` can anonymize **archived** students past
that period who have nothing on loan, no holds and a zero balance. It is previewed, applied manually with a reason, and
audited. Names and identifiers are removed; anonymous loan and ledger records remain. Nothing is deleted automatically,
and there is no automatic schedule.

## Security configuration summary
- Passwords: bcrypt (cost 12), minimum 10 characters. Accounts lock for 15 minutes after 5 failures, plus per-computer rate limiting.
- Sessions: 8-hour sliding expiry, HttpOnly + SameSite=Strict cookies. They end on sign-out, disable, role change or password reset.
- Every API route checks permissions on the server. Hiding buttons in the browser is only a convenience, not the protection.
- CSRF header check, strict Content-Security-Policy, and only private network addresses accepted. The default bind is localhost only.
- Backups: AES-256-GCM. The key is stored separately, and backups can be downloaded only with `backup.manage`.
- Secrets (`.env`, `secrets/`, `data/`) are excluded from source control by `.gitignore`.
- HTTPS via `npm run make-cert` (ECDSA P-256 school CA + host certificate) or a district-issued certificate. Plain HTTP redirects to HTTPS.
- Google sign-in: PKCE + state + nonce, verified school-domain email, pre-existing active account required; never creates accounts.
- Messages: contact details are masked in delivery records and never written to the audit log.

## Decisions requiring school approval
| Decision | Default until approved |
|---|---|
| Retention period for archived students (set in Settings → Retention) | Keep everything |
| What reminder/pickup messages may say (book titles are personal reading data) | Templates editable in Settings → Messaging |
| Whether, and where, the public catalog / PDF is published | Public page on the LAN only; the PDF is given to an authorized person |
| Network items in IT_NETWORK_REQUEST.md (reserved IP, DNS name, firewall, root certificate on devices) | Localhost only until `HOST` is changed |
| Exact school calendar, holidays and breaks | Weekends only |
| Fine amounts, replacement-cost policy, and whether fees are collected at all | $0.50 per calendar day; replacement only when approved |
| Which student fields to store (e.g. email) | Name, grade, school ID, school email |
| Who holds backup-key copies | — |
| Whether students may sign in (student accounts) and how (username and password, school Google) | **Approved** — on by default |
| Whether students may post reviews, and who moderates them | Off |

## External integrations
| Integration | Status | Needs |
|---|---|---|
| Open Library ISBN lookup and covers | Working. Free, no account; data is CC0 and cover use is per Open Library terms | Internet access from the host (optional; can be turned off) |
| Google Books (extra book details and covers) | **Implemented**, on by default; only the ISBN (or title words when searching) is sent; details and covers labelled “Google Books”. Use is subject to Google's Books API terms — the school should confirm it is comfortable with them, or turn it off in Settings | A free API key for reliable use |
| Apple Books (descriptions, genres, covers) | **Implemented**, on by default; only the ISBN is sent to Apple's public iTunes Search API (no account); details and covers labelled “Apple Books”. Subject to Apple's terms for that API — turn it off in Settings if the school prefers | Internet access from the host |
| Google sign-in (OpenID Connect) | **Implemented**; off until configured. Tested against a local mock provider, not yet against Google itself | Workspace admin creates an Internal OAuth client; HTTPS + DNS name |
| Email reminders and pickup notices (SMTP) | **Implemented**; off until configured. Tested with a simulated mail server | Google Workspace SMTP relay (free) or other SMTP |
| Text reminders | **Removed** — no parent/guardian phone numbers are kept; messages go to the student's school email | — |
| HTTPS certificate | **Implemented** (`npm run make-cert`, school-owned CA) | IT installs the root certificate on staff devices |
