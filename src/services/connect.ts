/**
 * "Connect a phone" / "Connect student Chromebooks": turns on network access + HTTPS for phones/tablets on the same Wi-Fi, from the
 * library computer itself. Uses the school-owned certificate authority from tools/certs.ts.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { X509Certificate } from 'crypto';
import { isPrivateAddress } from '../middleware/security.js';
import { issueHostCert } from '../tools/certs.js';
import { readEnv, setEnvValues } from '../lib/envfile.js';

export const envFile = () => path.join(process.cwd(), '.env');
export const certDir = () => process.env.CERT_DIR || path.join(process.cwd(), 'secrets');

/** The name, from LIBRARY_HOSTNAME in .env (letters, numbers and dashes) or the default. */
export function libraryHostName(): string {
  const raw = (process.env.LIBRARY_HOSTNAME ?? '').toLowerCase().replace(/\.local$/, '').replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '').slice(0, 63);
  return `${raw || 'applesprings-library'}.local`;
}

/** True when a connection comes from this computer itself (loopback, or one of its own network addresses). */
export function isThisComputer(addr: string | undefined): boolean {
  const a = (addr ?? '').replace(/^::ffff:/, '');
  if (/^(127\.|::1$)/.test(a)) return true;
  return Object.values(os.networkInterfaces()).flat().some(i => !!i && i.address === a);
}

/** IPv4 addresses of this computer on private networks (home or school Wi-Fi / Ethernet). */
export function lanAddresses(): string[] {
  // Optional override (e.g. a computer on several networks): LIBRARY_LAN_ADDRESSES=192.168.1.50,10.0.0.5
  const forced = (process.env.LIBRARY_LAN_ADDRESSES ?? '').split(',').map(a => a.trim()).filter(a => /^\d+\.\d+\.\d+\.\d+$/.test(a) && isPrivateAddress(a));
  if (forced.length) return forced;
  return Object.values(os.networkInterfaces()).flat()
    .filter((i): i is os.NetworkInterfaceInfo => !!i && i.family === 'IPv4' && !i.internal && isPrivateAddress(i.address))
    .map(i => i.address);
}

/** The school CA certificate that phones must trust (only when we issued the host certificate ourselves). */
export function caCertPath(): string | null {
  const cert = process.env.TLS_CERT_FILE;
  if (!cert) return null;
  const ca = path.join(path.dirname(path.dirname(cert)), 'ca', 'school-library-ca.crt');
  return fs.existsSync(ca) ? ca : null;
}

export function connectStatus(port: number) {
  const running = { host: process.env.HOST || '127.0.0.1', https: !!process.env.TLS_CERT_FILE };
  const file = readEnv(envFile());
  const pending = { host: file.HOST || running.host, https: !!file.TLS_CERT_FILE };
  const addresses = lanAddresses();
  let certIps: string[] = [], certNames: string[] = [], caFingerprint: string | null = null, caName: string | null = null;
  try {
    if (process.env.TLS_CERT_FILE) {
      const san = new X509Certificate(fs.readFileSync(process.env.TLS_CERT_FILE)).subjectAltName ?? '';
      certIps = [...san.matchAll(/IP Address:([\d.]+)/g)].map(m => m[1]);
      certNames = [...san.matchAll(/DNS:([^,\s]+)/g)].map(m => m[1].toLowerCase());
    }
    const ca = caCertPath();
    if (ca) {
      const c = new X509Certificate(fs.readFileSync(ca));
      caFingerprint = c.fingerprint256.split(':').slice(0, 8).join(':');
      // The name phones show for it (e.g. in iPhone's Certificate Trust Settings): fixed when it was made.
      caName = /(?:^|\n)CN=([^\n]+)/.exec(c.subject)?.[1]?.trim() ?? null;
    }
  } catch { /* unreadable certificate: reported as not ready */ }
  const network = running.host !== '127.0.0.1' && running.host !== 'localhost';
  const ready = network && running.https;
  return {
    network, https: running.https, ready, port, addresses, cert_ips: certIps, ca_fingerprint: caFingerprint, ca_name: caName,
    own_ca: !!caCertPath(),
    needs_certificate_update: ready && !!caCertPath() && addresses.length > 0 && !addresses.some(a => certIps.includes(a)),
    restart_needed: pending.host !== running.host || pending.https !== running.https,
    can_restart_automatically: process.env.LIBRARY_PACKAGED === '1',
    library_urls: ready ? addresses.map(a => `https://${a}:${port}/`) : network ? addresses.map(a => `http://${a}:${port}/`) : [],
    // The friendly name, when the certificate covers it (phones that can't look up .local names use the number instead).
    name_url: ready && certNames.includes(libraryHostName()) ? `https://${libraryHostName()}:${port}/` : null,
    // Just the name, no port (the library also answers on the standard web port), when that's running.
    short_url: network && process.env.LIBRARY_SHORT_ADDRESS_ACTIVE === '1' ? `http://${libraryHostName()}/` : null,
    setup_urls: ready && caCertPath() ? addresses.map(a => `http://${a}:${port}/phone-setup`) : [],
    // What the QR code opens: "Student or staff?" (plain http, so it never shows a certificate warning).
    welcome_urls: network ? addresses.map(a => `http://${a}:${port}/welcome`) : [],
    // Chromebooks are for students only: their QR code opens the student catalog straight away (plain http, no setup),
    // switching to the library's name when the Chromebook can use it.
    chromebook_urls: network ? addresses.map(a => `http://${a}:${port}/chromebook`) : [],
  };
}

/** Allow devices on the local network and create/refresh the HTTPS certificate for this computer's addresses. */
export async function enablePhoneAccess(schoolName: string) {
  const ips = lanAddresses();
  if (!ips.length) throw new Error('This computer is not connected to a Wi-Fi or wired network.');
  const existing = readEnv(envFile());
  const externalCert = existing.TLS_CERT_FILE && !fs.existsSync(path.join(path.dirname(path.dirname(existing.TLS_CERT_FILE)), 'ca', 'school-library-ca.crt'));
  const values: Record<string, string> = { HOST: '0.0.0.0' };
  if (!externalCert) {          // never replace a certificate the district installed
    const r = await issueHostCert(certDir(), schoolName, ['localhost', libraryHostName()], ips);
    values.TLS_CERT_FILE = r.crt; values.TLS_KEY_FILE = r.key;
  }
  setEnvValues(envFile(), { ...values, PHONE_ACCESS: 'yes' });     // remembered: the launcher won't ask again
  return { addresses: ips };
}

export function disablePhoneAccess() {
  setEnvValues(envFile(), { HOST: '127.0.0.1', PHONE_ACCESS: 'no' });
}
