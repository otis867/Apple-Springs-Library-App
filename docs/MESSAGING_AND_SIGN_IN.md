# Google Sign-in, Email & Text Reminders, and HTTPS — Setup

All passwords, keys and secrets for these go **only** in the `.env` file on the host computer (never in the app's
database, never in source control). Restart the server after editing `.env`.

## 1. HTTPS certificate (do this first — Google sign-in requires it)
**Quickest way (home or a small setup):** in the app, open **Connect a phone** → **Turn on phone & Chromebook access**. It allows
devices on the local network, creates the certificate for this computer's address(es) and restarts the library.
Use the command below instead when you want a DNS name (needed for Google sign-in) or a district certificate.

1. Ask IT for the DNS name and fixed IP (see `IT_NETWORK_REQUEST.md`).
2. On the host, in the project folder:
   ```bash
   npm run make-cert -- library.applespringsisd.org 10.1.2.50
   ```
   - The first run creates the **school library root certificate** `secrets/ca/school-library-ca.crt`. Give that `.crt` file to IT to install as trusted on staff devices. **Never share** `secrets/ca/school-library-ca.key`.
   - It then creates the host certificate (`secrets/tls/host.crt` + `host.key`), valid ~13 months.
3. Add the printed lines (`TLS_CERT_FILE`, `TLS_KEY_FILE`) to `.env`, set `HOST=0.0.0.0`, and restart.
   Keep `PORT=3000`: the same port answers both `https://` (other devices) and `http://localhost` (the library
   computer itself, so its own browser never shows a certificate warning). Ports 443/80 only work when the library
   runs as a system service allowed to use them — then you can set `PORT=443` and `HTTP_REDIRECT_PORT=80`.
4. Staff now use `https://library.applespringsisd.org:3000` (or without `:3000` if using port 443). Plain `http://`
   visits from other devices are redirected to `https://`.
5. **Renew once a year:** run the same command again; the dashboard warns 30 days before expiry. Renewal reuses the same root, so devices don't need anything new.
6. Back up the `secrets/` folder (with the backup key) to the off-site key location.

## 2. Google sign-in
1. IT creates the OAuth client (item 9 in `IT_NETWORK_REQUEST.md`).
2. Add to `.env`:
   ```
   PUBLIC_BASE_URL=https://library.applespringsisd.org
   GOOGLE_CLIENT_ID=....apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=....
   GOOGLE_ALLOWED_DOMAIN=applespringsisd.org
   ```
3. Restart. The sign-in page shows **Sign in with Google**.
4. In **Staff & roles**, enter each person's **school email**. Only people with a library account are let in — a Google
   account alone gives no access, and permissions still come from their library role.
   Leave the temporary password blank for *Google-only* accounts.
5. Keep at least one administrator with a local password, so you can still sign in if Google or the internet is down.

How it's protected: authorization code flow with PKCE, state and nonce checks (the `openid-client` library), verified
email required, school domain required, disabled/locked accounts refused. The app never sees Google passwords.

## 3. Email reminders (Google Workspace — free)
1. IT enables the SMTP relay (item 10).
2. `.env`:
   ```
   SMTP_HOST=smtp-relay.gmail.com
   SMTP_PORT=587
   SMTP_FROM="Apple Springs Library <library@applespringsisd.org>"
   # Only if using SMTP authentication instead of IP-based relay:
   # SMTP_USER=library@applespringsisd.org
   # SMTP_PASS=<app password>
   ```
3. Restart → **Settings → Messaging** shows Email "Configured" → choose *Email to the student’s school email*, then **Send test**.

Email can't confirm delivery: messages show **"accepted by mail server (delivery not confirmed)"**.

## 4. Text messages
Text messages are no longer part of the system. Students' parent/guardian phone numbers and text-message consent
are not kept, so reminders and pickup notices go **only by email, to the student's school email**.

## 5. How sending works day to day
- **Overdue reminders** → *Prepare reminders* (or automatic daily preparation, if turned on) → review → **Approve** →
  **Send approved reminders**. Each loan is rechecked just before sending; returned books and archived students are
  cancelled automatically. Clicking Send twice never sends twice.
- **Pickup notices** → Holds → **Send pickup notice** (recorded as a contact attempt).
- **Where messages go:** the student's **School email** (on the student's page, or the `Email` column of a roster
  import). Students without a school email are skipped and listed so you can contact them by hand.
- Failed messages appear on the dashboard and on the Reminders page until someone marks them handled.
- Only the **Administrator** role can send by default (`messages.send` permission); grant it to others in Staff & roles.
- If messaging is off or down, the manual workflow (Contacted manually / Record contact) always works.
