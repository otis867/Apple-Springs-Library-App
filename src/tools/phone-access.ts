/**
 * Used by the double-click launcher BEFORE the server starts (run with the data folder as the working directory):
 *   phone-access.js status    → JSON: { choice: "yes"|"no"|null, network: [ips], needs_refresh }
 *   phone-access.js enable    → allow devices on this Wi-Fi + create/refresh the HTTPS certificate; remember "yes"
 *   phone-access.js disable   → only this computer; remember "no"
 *   phone-access.js refresh   → if the choice is "yes" and this computer's address changed, refresh the certificate
 */
import fs from 'fs';
import path from 'path';
import { X509Certificate } from 'crypto';
import { createRequire } from 'module';
import { config as loadEnv } from 'dotenv';
import { enablePhoneAccess, disablePhoneAccess, lanAddresses, envFile, libraryHostName } from '../services/connect.js';
import { readEnv, setEnvValues } from '../lib/envfile.js';

loadEnv({ path: path.join(process.cwd(), '.env') });
const require_ = createRequire(import.meta.url);

function schoolName(): string {
  try {
    const dbFile = path.join(process.env.DATA_DIR || path.join(process.cwd(), 'data'), 'library.db');
    if (!fs.existsSync(dbFile)) return 'Apple Springs ISD';
    // Read-only peek at the school name for the certificate label; the server owns the database otherwise.
    const Database = require_('better-sqlite3');
    const db = new Database(dbFile, { readonly: true, fileMustExist: true });
    const r = db.prepare(`SELECT value FROM settings WHERE key = 'school_name'`).get() as { value: string } | undefined;
    db.close();
    return r?.value || 'Apple Springs ISD';
  } catch { return 'Apple Springs ISD'; }
}
function needsRefresh(): boolean {
  const env = readEnv(envFile());
  const ips = lanAddresses();
  if (env.PHONE_ACCESS !== 'yes' || !ips.length) return false;
  if (!env.TLS_CERT_FILE || !fs.existsSync(env.TLS_CERT_FILE)) return true;
  if (!fs.existsSync(path.join(path.dirname(path.dirname(env.TLS_CERT_FILE)), 'ca', 'school-library-ca.crt'))) return false;  // district certificate: leave alone
  try {
    const c = new X509Certificate(fs.readFileSync(env.TLS_CERT_FILE));
    const covered = [...(c.subjectAltName ?? '').matchAll(/IP Address:([\d.]+)/g)].map(m => m[1]);
    const expiresSoon = new Date(c.validTo).getTime() - Date.now() < 30 * 86400_000;
    const named = (c.subjectAltName ?? '').toLowerCase().includes(`dns:${libraryHostName()}`);
    return expiresSoon || !named || !ips.some(ip => covered.includes(ip));
  } catch { return true; }
}

const cmd = process.argv[2];
try {
  if (cmd === 'status') {
    const env = readEnv(envFile());
    // Older versions turned access on without recording a choice: treat a network HOST as "yes".
    const choice = env.PHONE_ACCESS ?? (env.HOST && !['127.0.0.1', 'localhost'].includes(env.HOST) ? 'yes' : null);
    console.log(JSON.stringify({ choice, network: lanAddresses(), needs_refresh: needsRefresh(), name: libraryHostName() }));
  } else if (cmd === 'enable') {
    if (lanAddresses().length) await enablePhoneAccess(schoolName());
    else setEnvValues(envFile(), { HOST: '0.0.0.0' });   // no network yet: the certificate is made at the next start
    setEnvValues(envFile(), { PHONE_ACCESS: 'yes' });
    console.log(JSON.stringify({ ok: true, network: lanAddresses() }));
  } else if (cmd === 'disable') {
    disablePhoneAccess();
    setEnvValues(envFile(), { PHONE_ACCESS: 'no' });
    console.log(JSON.stringify({ ok: true }));
  } else if (cmd === 'refresh') {
    const did = needsRefresh();
    if (did) await enablePhoneAccess(schoolName());
    console.log(JSON.stringify({ ok: true, refreshed: did }));
  } else {
    console.error('Usage: phone-access.js status|enable|disable|refresh');
    process.exit(2);
  }
} catch (e: any) {
  console.log(JSON.stringify({ ok: false, error: String(e?.message ?? e) }));
  process.exit(1);
}
