# Administrator Guide

## Accounts
**Staff & roles → Add staff account.** Give every person their own account and a temporary password (10+ characters). They
must change it at first sign-in. Never create shared accounts like "library" or "frontdesk".

### Roles and permissions
- **Administrator** has every permission. **Staff** has day-to-day permissions only: catalog, copies, checkout/return/renew,
  holds, damage reports, repair notes, payments, inventory scanning and report viewing.
- Use **Create role** for in-between roles (e.g. "Student volunteer": checkout/return only; "Office": payments and reports).
  Grant the least access that lets the person do their job.
- Separately controlled: clearing repaired copies, declaring losses, approving replacement charges, refunds, waivers,
  charge corrections, financial approval, inventory reconciliation, exports, roster import, archiving, backups, retention,
  public catalog/PDF, and sync conflict resolution.
- You cannot change your own role or your own role's permissions, and the system won't let the last administrator be removed.

### Staff departures
1. **Staff & roles → Edit → Status: Disabled.** This signs them out everywhere immediately.
2. Don't delete the account. Their name stays on the history records they created.
3. If they knew the backup key location, consider rotating it (see the Backup guide).

### Access review (each semester)
Open **Staff & roles**. For each active account, confirm the person still works in the library and that the role still
fits. Disable anyone who has left. Check the **Audit log** for `role.updated` and `account.updated` events.

### Password recovery
- **A staff member forgot their password**: Edit → *Reset password to* a temporary one. They must change it at next sign-in, and all their sessions end.
- **Locked out after 5 failed attempts**: wait 15 minutes, or Edit → *Unlock account*.

### Emergency administrator recovery
If no administrator can sign in, someone with access to the **host computer** runs, in the project folder:
```bash
npm run reset-admin -- <username>
```
This creates or re-enables that account as an Administrator with a new temporary password, signs out its sessions, and
writes an audit record. Keep physical access to the host restricted — anyone who can use its command line can do this.

## Settings (Administration → Settings)
Every change needs a reason and is recorded in the audit log. Policy changes **never** rewrite existing loans, due dates or charges.
- **General & policies**: school/library names, overdue fee per day, hold pickup window, copy ID prefix (affects future copies only), label layout, public catalog options, ISBN lookup, backup schedule, reminder template, two-person approval for financial adjustments, retention.
- **Borrower categories**: checkout limit, loan length (calendar or school days), renewals and renewal length. Everyone added on the Students page or by roster import is in **Students**; staff borrowing (the Staff tab at Check out) uses **Staff**.
- **School calendar**: mark holidays and breaks as *closed*, and weekend make-up days as *open*. These are used for school-day due dates and the hold pickup window. Overdue fees always count calendar days.
- **Genres & formats**: add, rename (assignments are kept), merge (moves every book, then retires the old genre), and retire formats (books must be moved to another format first).

### Label layout
JSON in inches. The default fits Avery 5160/8160 sheets (3 × 10, 2.625" × 1"):
`{"columns":3,"labelWidthIn":2.625,"labelHeightIn":1,"marginTopIn":0.5,"marginLeftIn":0.19,"gapXIn":0.125,"gapYIn":0,"symbology":"code128"}`.
For thermal printers, add `&thermal=1` to the label page address (one 2"×1" label per page). Use `"symbology":"qrcode"` for QR labels.

## Imports (Import page)
Both roster and catalog imports accept **CSV or Excel (.xlsx)** files. Older `.xls` files must be re-saved as .xlsx or CSV.

### Catalog import
Columns: `Title` (required) plus any of Author, ISBN, Publisher, Year, Edition, Format, Genre, Additional genres, Tags, Series, Series number, Language, Reading level, Age range, Description, Copies (default 1), Shelf location, Replacement cost.
- Imports only **add** editions and copies. Existing records are never changed.
- A row whose ISBN matches an existing edition adds that many new copies to it.
- A row that looks like an existing edition but has no matching ISBN is flagged. Tick it to add it as a separate edition; leave it unticked to skip it.
- Formats and genres must already exist (add them in Settings first). Errors are listed per row.
- The whole import is committed in one step: if anything fails, nothing is saved. Importing the identical file a second time is blocked unless you tick *Import again anyway*.
- After committing, use *Print labels* to label the new copies.

### Student roster import
The roster import accepts the same file types. Columns: `Student ID, First Name, Last Name`, plus optional `Grade, Email` (the student's school email — used for reminders, pickup notices and Google sign-in) and `Username`. Everyone imported is added as a student. Homeroom, category, parent/guardian and phone columns are ignored.
- The preview shows new, updated, unchanged, flagged and error rows. **Nothing is saved until you click Commit.**
- Students are matched by **student ID only**. A matching name with a different ID is flagged for review, never merged.
- An archived student who appears in the roster is flagged, not reactivated. Restore them manually after checking.
- If records change between preview and commit, those rows are skipped. Each import can be committed only once.
- **Archive** students who leave (Student → Archive). Their history is kept. Archived students are hidden from normal search; tick *Include archived* to find them.

## Book details lookup (Open Library and Google Books)
Scanning an ISBN asks **Open Library** (free, no account) and, if turned on, **Google Books** for the book's details.
Google Books descriptions are usually the publisher's blurb; Open Library's are written by volunteers and occasionally
read like reviews. Cover pictures only come from Open Library (or staff photos).

**Google Books needs a free API key to work reliably** — without one, Google's shared free allowance is usually used up
and the app quietly uses Open Library only (System status shows "daily limit reached"). To get a key (about 5 minutes, free):
1. Go to console.cloud.google.com and sign in with a school Google account.
2. Create a project (e.g. "School Library"), then **APIs & Services → Library** → search **Books API** → **Enable**.
3. **APIs & Services → Credentials → Create credentials → API key**. Click the key → **Restrict key** → API restrictions:
   **Books API** → Save.
4. Add it to `~/AppleSpringsLibrary/.env` as `GOOGLE_BOOKS_API_KEY=...`, then Stop and Start the library.
The free allowance (1,000 lookups a day) is plenty for a school library. To stop using Google Books entirely, set
*Also use Google Books for missing details* to `false` in Settings. Details from Google are labelled "Google Books".

### When title searches fail or are slow
Open Library often takes 2–15 seconds to answer a title search and now and then drops one. The app waits up to
15 seconds, starts a second try after 5 seconds, and uses whichever answers first. Apple Books (fast, but it lists no ISBN)
also answers English searches, so a book can still be found and filled in when Open Library is down. When Google Books says
"too many requests", the app stops asking it for 10 minutes. If a search still fails, the message says whether the
**services are busy** (your internet works) or **the internet can't be reached**, and links to **Network check**.

## Merging duplicate editions
On the duplicate edition's page, choose **Merge duplicate…**, find the edition to keep, and review the preview: copies moved, loans, holds, and conflicting holds. Then confirm with a reason. Copies keep their IDs and history, holds keep their order, and the duplicate is archived (not deleted) with a link to the kept edition. Everything happens in one transaction, so a failed merge changes nothing.

## Retention
The default keeps every record. Once the school approves a period, set *Retention policy* in Settings, for example `{"archived_borrowers":{"action":"anonymize","after_years":5}}`. Then use **Settings → Retention** to preview who is eligible and apply it with a reason (e.g. the board approval reference). It only touches archived students with nothing on loan, no holds and a zero balance. Their names and identifiers are removed, but loan and payment history stays for statistics. It runs only when you apply it, and it cannot be undone.

## Financial adjustments
Turn on **"Require second person to approve…"** in Settings if there is more than one authorized staff member. Waivers,
refunds and corrections then wait under **Approvals** for a different person.

## Overdue reminders
**Overdue reminders → Prepare reminders for today.** Each reminder is reviewed. Mark it *Contacted manually*, *Suppress* or
*Cancel*. If the book was returned in the meantime, the reminder is cancelled automatically. No messages are sent by the
system — automatic sending stays off until the school approves a messaging service.

## Sync conflicts
**Sync conflicts** lists offline or retried transactions the host refused (e.g. a book returned offline that had already been
processed elsewhere). The original evidence is kept. Check the copy and student, fix records by hand if needed, then *Mark resolved* with a note.

## Before going live
1. Run `npm run demo:remove` if demo data was loaded. Real data lives in `data/library.db`; demo data lives in `data/demo/` and never mixes with it.
2. Enter the school calendar, confirm the policies, and decide retention (see the Privacy doc).
3. Make the first backup, copy the **key file** somewhere safe, and run a **Test restore**.

## Student accounts (approved by the school; on by default)
Student accounts are already on — there is nothing to set. To switch them off, set `student_portal_enabled = false` in
Settings. `student_max_holds` sets the hold limit (3). Reviews stay off unless `student_reviews_enabled = true`.
Students sign in on the catalog page (`/catalog` → **Student sign-in**) in one of two ways:
- **Username and password:** staff type each student's username (student page → Edit, or a *Username* column in the roster
  import). Printing library cards gives each student with a username a new starting password, shown only on the card.
  Students can change it to their own (at least 6 characters) after signing in. Passwords are stored scrambled (hashed);
  printing new cards replaces old passwords and signs students out. Five wrong passwords lock that account for 15 minutes.
- **School Google account:** add a *Student Email* column to the roster import (or type it on the student). Google
  sign-in must already be set up (see MESSAGING_AND_SIGN_IN.md). If students use a different Google domain than staff,
  add `GOOGLE_STUDENT_DOMAIN=students.example.org` to `.env`.
A signed-in student sees only their own books, due dates, holds and reading history. Their sign-in never opens staff pages.

## Return station permissions
`kiosk.start` (Staff and Administrator by default) lets someone start a return station. The station's session can only
return books; it cannot look anything up or change passwords.

## Moving to a new computer
See BACKUP_AND_RECOVERY.md → *Moving to a new computer*.

## Updating to a new version
Unzip the new version next to the old one and double-click its **Start Library**. It notices the older version running,
stops it, saves an encrypted backup (kind *pre_upgrade* on the Backups page), applies any changes and opens the library.
Your data in `~/AppleSpringsLibrary` is kept.


## Copy numbers (AS0001, AS0002, …)
Each new copy gets the **lowest unused number**, so the highest number matches the number of copies. A number left
by an **Undo** in Quick add, or by a deleted book, is used again by the next copy.

Once a copy's **label is printed**, its number is fixed: it never changes, and if that copy is ever removed its number
is never given to another book (an old sticker can't point at the wrong book).

**All copies** explains any difference (“Why does the highest copy number not match the number of copies?”) and has
**Tidy up the numbers now**, which moves the highest-numbered copies *without printed labels* into unused numbers.
Version 0.36.0 does this once by itself when it first starts.

## Erase all books (start the catalog over)
After trying the app out with test books, the catalog can be cleared. **Erase all books has its own password**, separate
from everyone's sign-in, so you can give it to whoever should be allowed to do it.

- **Set it (administrators):** Settings → **Erase all books** → **Erase password** → type it twice → **Set erase
  password**. Change it the same way any time. Until it's set, nobody can erase.
- **Use it:** anyone who can edit the catalog — from **Catalog** (link at the bottom: *Erase all books…*) or Settings —
  clicks **Erase all books…**, types **ERASE ALL BOOKS** and the **erase password**, then **Erase all books**.

Every book and copy is erased (like “Delete book”), including copies that are checked out and their holds, and
**copy numbers start over at AS0001** (the next copy you add is AS0001). Students,
staff accounts, shelves and settings stay; fines and payments stay on students' balances. **A backup is made first** —
to undo, open **Backups** and restore the newest backup.
