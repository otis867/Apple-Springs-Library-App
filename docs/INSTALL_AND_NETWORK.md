# Installation, Network Setup & Troubleshooting

This guide is written for a school staff member, not a programmer. Commands go in **Command Prompt** (Windows) or **Terminal** (Mac/Linux), run from the project folder.

## 1. What you need
- The **library host computer**. It should stay on during school hours, be plugged into wired network if possible, and be on a UPS (battery backup) if available.
- **Node.js 20 LTS or newer**, free from https://nodejs.org (choose "LTS").
- A **USB drive** for off-computer backups.

## 2. Easiest installation (Linux, no terminal)
1. Unzip `AppleSpringsLibrary-<version>-linux-x64.zip`, for example into your Home folder.
2. Double-click **Start Library**. If your desktop asks, allow it to run. Some desktops need *right-click → Properties → Permissions → Allow executing as program* the first time.
3. The browser opens. Create the administrator account on the setup page. This works only on the library computer itself.
4. **Stop Library** stops it. After the first start, the applications menu also has *Apple Springs Library* and *Stop Apple Springs Library*.
5. All data lives in **`~/AppleSpringsLibrary`**: the database, backups, `.env` settings, `secrets/` (backup key, certificates) and `logs/`. To update, unzip the new version and start it; the data is reused and upgraded automatically. Make a backup first.
6. Settings such as `HOST`, `PORT`, HTTPS, Google sign-in and email go in `~/AppleSpringsLibrary/.env`. Restart (Stop, then Start) after editing.
7. To start it automatically at login, add **Start Library** in your desktop's *Startup Applications*.
8. Rare maintenance tasks (emergency admin recovery, HTTPS certificate) still need one command. Open a terminal and run it **from the data folder** with the bundled runtime, for example:
   `cd ~/AppleSpringsLibrary && /path/to/AppleSpringsLibrary-<version>/app/runtime/node /path/to/AppleSpringsLibrary-<version>/app/dist/db/reset-admin.js <username>`
   (for a certificate: `.../app/dist/tools/make-cert.js library.yourdistrict.org 10.1.2.50`).

## 2a. Easiest installation (Windows 10/11, for example a ThinkPad)
1. Right-click `AppleSpringsLibrary-<version>-windows-x64.zip` → **Extract All…** → Extract. Keep the folder somewhere
   permanent (for example Documents). Don't run it from inside the zip.
2. Double-click **Start Library**. The first time, Windows SmartScreen may say *Windows protected your PC*: click
   **More info → Run anyway** (the program isn't sold through Microsoft, so it isn't signed).
3. Answer the phone question. With **Yes**, Windows asks once for administrator permission to let the library through
   the firewall — for devices on the local network only. If phones still can't connect, set the Wi-Fi network to
   **Private** in Windows Settings.
4. The library opens in its own Edge window. Create the administrator account. A desktop icon and Start menu entries
   (*Apple Springs Library*, *Stop Apple Springs Library*) are added.
5. All data lives in **`C:\Users\<you>\AppleSpringsLibrary`** — the same layout as on Linux, so a move file from a Linux
   computer can be brought in on the welcome page (*Moving from another computer?*).
6. Maintenance commands use the bundled runtime the same way, e.g. in PowerShell:
   `cd $HOME\AppleSpringsLibrary; & "<folder>\app\runtime\node.exe" "<folder>\app\dist\db\reset-admin.js" <username>`
7. To build the Windows package yourself (on Linux): `npm run package:windows` (needs mingw-w64).

## 2b. Installation from source (developers)
```bash
npm ci                 # install exact dependency versions
npm run build          # compile
npm run migrate        # create the database in ./data
npm run seed           # create the first administrator — WRITE DOWN the temporary password it prints
```
Copy `.env.example` to `.env`. To let other workstations connect, change `HOST=127.0.0.1` to `HOST=0.0.0.0`.

Start the system:
```bash
npm start
```
Open `http://localhost:3000` on the host, sign in, and choose your own password.

### Run automatically at startup
- **Windows**: create a Task Scheduler task "At startup" running `cmd /c cd /d C:\path\to\apple-springs-library && npm start`. Set it to run whether or not a user is signed in, and to restart on failure.
- **Linux**: a systemd unit with `WorkingDirectory=/path/to/apple-springs-library`, `ExecStart=/usr/bin/npm start`, `Restart=on-failure`.

### Shut down
Press `Ctrl+C` in the server window, or stop the scheduled task or service. Shutdown is safe: every saved transaction is already on disk.

## 3. Other workstations
With phone access on, other computers, phones and tablets on the same network can use the name
**https://applesprings-library.local:3000**. The library computer answers for that name itself (multicast DNS, the same
thing printers use), so no DNS setup is needed. Windows 10+, macOS, iPhone/iPad, Chromebooks and most Linux computers
understand `.local` names; some Android phones don't and use the number address from the QR code instead. School networks
that block multicast (UDP 5353) between Wi-Fi and wired devices also stop the name; the number address still works.
To use a different name (e.g. two libraries on one network), add `LIBRARY_HOSTNAME=elementary-library` to `.env`.

**Short address (no `:3000`):** with other devices allowed, the library also answers on the standard web port (80) and
sends visitors on to its own port, so typing just `applesprings-library.local` works. Windows allows this without
any setup. Linux only allows port 80 for administrator programs, so on Linux the short address is off unless you run
`sudo setcap 'cap_net_bind_service=+ep' <folder>/app/runtime/node` once. If another program already uses port 80, or
you set `LIBRARY_SHORT_ADDRESS=no` in `.env`, the library keeps using the address with `:3000` and shows that one.

Otherwise staff browsers go to `http://HOST-IP:3000`, for example `http://10.1.2.50:3000`. Find the host's IP with `ipconfig` (Windows) or `ip addr` (Linux). Ask IT to give the host a **fixed (reserved) IP address** so the address doesn't change.
The public catalog is at `http://HOST-IP:3000/catalog`.

### What to ask school IT
**Give IT the one-page request: [IT_NETWORK_REQUEST.md](IT_NETWORK_REQUEST.md).** For HTTPS, Google sign-in and messaging setup see [MESSAGING_AND_SIGN_IN.md](MESSAGING_AND_SIGN_IN.md). Summary:

1. A **reserved IP** (DHCP reservation) for the library host.
2. Allow **inbound TCP port 3000** (or your chosen `PORT`) on the host's firewall, **from the school network only**.
   Windows: *Windows Defender Firewall → Advanced settings → Inbound Rules → New Rule → Port → TCP 3000 → Allow → Domain/Private only*.
3. Confirm that staff workstations can reach the host. **Many school Wi-Fi networks block device-to-device traffic** ("client isolation"); the host may need to be on the wired staff network, or IT may need to allow the traffic.
4. **Do not** forward this port from the internet. The application also refuses non-private addresses by itself.
5. Optional: a TLS certificate for the host name, so the system can run on HTTPS (set `TLS_CERT_FILE` and `TLS_KEY_FILE` in `.env`).

## 4. Health checks
- In the app: **System status** shows database health, backup status, the last restore test, offline/sync counts, ISBN lookup, and messaging.
- From any computer: `http://HOST-IP:3000/health` should show `"status":"ok"`.
- In the app: **Administration → Network check** tests this device → the library computer, then the library computer →
  the internet → each online book service (Open Library title search, ISBN lookup and covers, Google Books, Apple Books).
  Each one shows **Working**, **Slow**, **Busy** or **Can't reach**, with what to do, plus the last book-service requests
  the library made (so a failed title search can be checked afterwards).

## 5. Updating to a new version
1. Make a backup (Backups → *Back up now*) and copy it to USB.
2. Stop the server.
3. Replace the program files with the new version. **Keep** the `data/` and `secrets/` folders and `.env`.
4. `npm ci && npm run build && npm run migrate`
5. Start the server and check System status.

## 6. Troubleshooting
| Problem | What to do |
|---|---|
| Other computers can't connect | Check `HOST=0.0.0.0` in `.env` and restart. Check that the host firewall allows the port, and that the IP hasn't changed (`ipconfig`). Try from the host itself: `http://localhost:3000`. Ask IT about Wi-Fi client isolation. |
| "Only available on the school network" | The browser is coming from a public address (e.g. a VPN or proxy). Use the school network. |
| "Database is busy" | Wait a moment and retry. Nothing was saved. If it keeps happening, restart the server. |
| Account locked | Wait 15 minutes, or an administrator unlocks it in *Staff & roles*. |
| Forgot admin password, no other admin | On the host: `npm run reset-admin -- <username>` (see Admin guide). |
| ISBN lookup fails | The internet may be down. Save the book with the details you have and use *Look up details and covers online* on the book's page later. |
| Search by title keeps failing or is slow | Run **Network check**. *Busy* or *Slow* means the book service is overloaded (on its end; try again in a minute, or scan the barcode). *Can't reach* for one service while others work usually means the school web filter blocks it: ask IT to allow `openlibrary.org`, `covers.openlibrary.org`, `www.googleapis.com` and `itunes.apple.com`. Google Books "too many requests" goes away with a free API key (Admin guide). |
| Barcode scanner types nothing | Click the scan box first. Check the scanner is in "keyboard" (HID) mode and sends Enter after each scan. |
| Labels print the wrong size | In the print dialog set *Scale 100% / Actual size* and *Margins: None*. Adjust **Label layout** in Settings. |
| "Pending synchronization" badge | The host was unreachable. Items retry automatically every 30 seconds. Keep those books aside until they are confirmed. |
| Host computer died | Follow [BACKUP_AND_RECOVERY.md](BACKUP_AND_RECOVERY.md#host-computer-failure). |
