# Backup & Recovery Guide

## How backups work
- **Automatic**: once a day at the configured hour (default 18:00). A backup also runs at startup if the last one is more than 24 hours old. The last 30 automatic backups are kept.
- **Manual**: Backups → **Back up now**.
- Each backup is a consistent snapshot of the **entire database**: catalog, copies, students, loans, renewals, holds, the financial ledger, condition and inventory history, the audit log, settings and accounts. It is compressed and **encrypted with AES-256-GCM**.
- After creation, every backup is **verified**: the file hash is checked, it is decrypted, and the database inside is integrity-checked.
- **Test restore** goes further. It restores the backup into a scratch database and checks it works. Do this at least **once a month**. A backup that was *created* is not the same as one that has been *proven to restore*; the Backups page shows both.
- Cover images live in `data/covers/` and are **not** inside backups. Copy that folder to USB occasionally (losing covers loses no records).

## The encryption key — READ THIS
Backups are encrypted with a key stored in `secrets/backup.key` on the host (or wherever `BACKUP_KEY_FILE` points).
**Without this key, no backup can ever be restored.**
1. After the first backup, copy `backup.key` to **two** safe places that are **separate from the backups**, e.g. a USB stick in the principal's safe and a sealed envelope at the district office.
2. Never store the key on the same USB drive as the backups.
3. If the key file on the host is lost but you have a copy, put the copy back at the same path.
4. If every copy of the key is lost, the existing backups cannot be recovered. Make a new backup immediately — a new key is created — and store the new key safely.

## USB backups
Option A: set **Second backup destination** in Settings to a folder on a USB drive that stays plugged in (e.g. `E:\LibraryBackups`). Every backup is then copied there automatically. If the drive is missing, the backup still succeeds and the problem is shown on the Backups page.
Option B (manual): Backups → **Download** on the newest verified backup → save it to the USB drive. Keep the drive away from the library
(a different room or building). Rotate two drives weekly if possible.

## Guided restore
Use this when the database is damaged, or to move to a new host.
1. **Stop the server.**
2. In the project folder: `npm run restore -- E:\library-2026-...-manual.aslb`
3. The tool decrypts and validates the backup, shows its contents, and asks you to type `RESTORE`.
4. It saves an encrypted **safety copy** of the current database first (`pre-restore-….aslb`), replaces the database, applies migrations, re-validates, and signs everyone out.
5. Start the server, check **System status**, and spot-check a few recent loans.
Anything recorded after that backup was taken must be re-entered. Use paper notes or the Audit log of the old system, if available.

## Moving to a new computer
1. On the old computer: *Backups* → **Make a move file**. Enter your password and choose a passphrase (10+ characters).
   Save the `.aslmove` file to a USB drive.
2. On the new computer: unzip the library and double-click **Start Library**. On the welcome page open
   **Moving from another computer?**, choose the file, type the passphrase, and click **Bring in my library**.
3. The library restarts with everything: books, students, history, covers, staff accounts, the backup key and phone
   settings. Sign in as usual. If phones were set up, open *Connect a phone* — the certificate is refreshed for the new
   address automatically, and phones keep trusting it.
4. Delete the move file from the USB drive, and stop using the old computer for the library.
A library can only be moved into a brand-new copy (no accounts yet), and only at that computer itself. The file is
encrypted (scrypt + AES-256-GCM); without the passphrase it is unreadable, and a damaged file is refused.

## Recovery scenarios
### Host computer failure
1. Set up a replacement computer (see the Install guide). Use the same version of this software.
2. Put the `backup.key` copy at `secrets/backup.key`.
3. Restore the newest backup from USB (steps above).
4. Give the new computer the **same reserved IP** (ask IT), or tell staff the new address.
5. Re-enter anything done since the backup.
This system does **not** provide high availability. While the host is down, staff can only queue **returns** and **inventory scans** offline. Record checkouts on paper.

### Database corruption
System status shows *Database: Problem*, or the server won't start. Stop the server, keep a copy of the damaged `data/` folder, then restore the newest verified backup.

### Network failure
The host keeps working for anyone using it directly. Other workstations can queue returns, which show **Pending synchronization**; record checkouts on paper. When the network returns, queued items sync automatically. Review anything listed under **Sync conflicts**.

### Incomplete offline synchronization
Queued items stay in that workstation's browser until the host confirms them. Don't clear browser data on that computer.
If a workstation is lost or its browser data is wiped before syncing, those returns were never recorded. Check the books on
the "pending" shelf and process them again. Retrying is always safe: each queued item has a unique ID and cannot be applied twice.

## Optional standby host
A second computer can be prepared as a cold standby: install the software and store a key copy, but **don't run the server**.
To activate it:
1. **Confirm the primary is stopped** (unplug it from the network if unsure). Only one host may ever accept transactions.
2. Restore the newest backup on the standby. Give it the primary's IP, or tell staff the new address.
3. Sync any offline workstations and review conflicts.
4. To switch back: stop the standby, take a backup there, restore it on the primary, then start the primary.
Never run both at once — the two databases would drift apart, and there is no automatic merge.
