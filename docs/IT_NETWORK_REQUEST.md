# Network Setup Request for School IT — Library System

The library system is one web application running on **one library computer (the host)**. Staff use it from other
computers through a web browser. It is **not** on the public internet and needs **no inbound access from outside the school**.

Please set up the items below. Where examples use `applespringsisd.org`, substitute the district's real domain.

## 1. The library host computer
| # | Request | Why |
|---|---|---|
| 1 | Connect the host by **wired Ethernet** to the **staff network/VLAN**, ideally on a UPS | Reliability; Wi-Fi drops interrupt checkouts |
| 2 | **Reserve a fixed IP** for it (DHCP reservation), e.g. `10.1.2.50` | Staff bookmarks must not break |
| 3 | Set its power plan to **never sleep**; schedule OS updates outside school hours | The system is unavailable while the host sleeps or reboots |

## 2. Name and certificate (HTTPS)
| # | Request | Why |
|---|---|---|
| 4 | Create an **internal DNS A record**: `library.applespringsisd.org → 10.1.2.50` (internal DNS only; no public record needed) | Staff type a name instead of an IP. **Google sign-in requires a real domain name and HTTPS** — it does not accept IP addresses or `.local` names. |
| 5 | **Install the library's root certificate** (`school-library-ca.crt`, supplied by the library) as a **trusted root CA** on staff devices: **Windows** via Group Policy (Computer Configuration → Policies → Windows Settings → Security Settings → Public Key Policies → Trusted Root Certification Authorities); **Chromebooks** via Google Admin console (Devices → Networks → Certificates → upload, tick *Chromebook* → *Use this certificate as an HTTPS certificate authority*); **Macs** via MDM profile | Without it, browsers warn "Not secure". The certificate only vouches for the library host; its private key never leaves the host. |

*Alternative to #5:* if the district already has its own internal CA or a wildcard certificate for its domain, give the
library a certificate + key for `library.applespringsisd.org` instead. The system accepts any standard PEM certificate.

## 3. Firewall
| # | Request |
|---|---|
| 6 | **Inbound to the host:** allow the library port — TCP **3000** by default (one port serves HTTPS; or **443** + **80** if the library is installed as a system service on those ports) — **from the staff network(s)** — including the staff Wi-Fi subnet. Allow from student networks *only* if students should browse the public catalog at `/catalog`. |
| 7 | **Block** the host's ports 80/443 from guest networks and **from the internet**. Don't port-forward or publish it. (The application also refuses connections from public IP addresses.) |
| 7b | **Optional — friendly name:** the library answers for `applesprings-library.local` using multicast DNS (UDP **5353**, local network only, like printers/AirPlay). If staff Wi-Fi and the host are on different subnets, an mDNS reflector/gateway is needed for the name; otherwise devices use the IP address. |
| 7c | **Optional — student devices:** push the library's root certificate (from the Connect a phone page, *Download certificate*) to managed student Chromebooks/laptops (Google Admin → Devices → Networks → Certificates, or Intune/Group Policy: Trusted Root Certification Authorities). Students then use the secure address automatically. Without it, student pages still work over the school network. |
| 8 | **Wi-Fi:** if staff use laptops/tablets on Wi-Fi, make sure the staff SSID can reach the host's IP on 443. **Client/AP isolation** settings sometimes block this — the host is on the wired network, but please confirm routing/ACLs allow Wi-Fi → host. |

## 4. Outbound access from the host (through the web filter/proxy, port 443 unless noted)
| Destination | Used for | Needed? |
|---|---|---|
| `openlibrary.org`, `covers.openlibrary.org` | Book details and cover art by ISBN | Optional (manual entry works without it) |
| `accounts.google.com`, `oauth2.googleapis.com`, `www.googleapis.com` | Google sign-in (token check) | If Google sign-in is used |
| `smtp-relay.gmail.com` **TCP 587** | Sending email reminders via Google Workspace | If email reminders are used |

Staff browsers also need to reach `accounts.google.com` (they normally already do).

## 5. Google Workspace admin tasks (if the school uses Google sign-in / Gmail)
| # | Request |
|---|---|
| 9 | **Google sign-in:** in Google Cloud console create an **Internal** OAuth app and a **Web application** client with the redirect URI `https://library.applespringsisd.org/auth/google/callback`. Give the library the **client ID and client secret** (they go only into the host's `.env` file). |
| 10 | **Email:** in Admin console → Apps → Google Workspace → Gmail → Routing → **SMTP relay service**: add a rule allowing the school's **public egress IP**, *Only addresses in my domains*, *Require TLS*. Create or choose a sender mailbox such as `library@applespringsisd.org`. (Alternative: SMTP authentication with an app password for that mailbox.) |

## 6. Backups (optional)
| # | Request |
|---|---|
| 11 | A **network share** the host can write to (e.g. `\\fileserver\LibraryBackups`), so encrypted backups have a copy off the host. USB drives also work. |

**Summary of ports:** inbound 3000 (or 443/80) from staff networks only; outbound 443 (and 587 for email) to the listed services; nothing inbound from the internet.
Questions: see `docs/INSTALL_AND_NETWORK.md`.
