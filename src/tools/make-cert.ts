/**
 * Create the HTTPS certificate for the library host.
 *   npm run make-cert -- library.applespringsisd.org 10.1.2.50
 * Arguments: host names and/or IP addresses that staff will type in the browser.
 */
import 'dotenv/config';
import path from 'path';
import { issueHostCert } from './certs.js';

const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
const school = process.env.CERT_SCHOOL_NAME || 'Apple Springs ISD';
const dir = process.env.CERT_DIR || path.join(process.cwd(), 'secrets');
if (!args.length) { console.error('Usage: npm run make-cert -- <host name> [more names or IP addresses]'); process.exit(1); }
const ips = args.filter(a => /^\d+\.\d+\.\d+\.\d+$/.test(a)), names = args.filter(a => !ips.includes(a));
try {
  const r = await issueHostCert(dir, school, names, ips);
  if (r.ca_created) console.log(`Created the school library certificate authority: ${r.ca_crt}\n  → Give this .crt file (NOT the .key) to IT to install as a trusted root on staff devices.`);
  console.log(`Host certificate for ${args.join(', ')} valid until ${r.not_after.slice(0, 10)}.`);
  console.log('Add these lines to .env, then restart the server:');
  console.log(`  TLS_CERT_FILE=${r.crt}\n  TLS_KEY_FILE=${r.key}`);
  console.log('Keep PORT=3000 for the double-click app. (Ports 443/80 only work if the library runs as a system');
  console.log('service that is allowed to use them — see docs/INSTALL_AND_NETWORK.md.)');
  console.log('Easier: use “Connect a phone” in the app, which does all of this for you.');
  console.log('Keep the secrets/ folder private and include it in your off-site key backup.');
} catch (e: any) { console.error(`Could not create certificate: ${e.message}`); process.exit(1); }
