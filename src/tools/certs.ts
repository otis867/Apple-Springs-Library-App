/**
 * Local certificate authority for HTTPS on the school network, using @peculiar/x509 + Node's WebCrypto
 * (no hand-rolled cryptography). The CA is created once; IT installs ca.crt as trusted on staff devices.
 * Host certificates are re-issued with `npm run make-cert` (e.g. yearly, or when the name/IP changes).
 */
import fs from 'fs';
import path from 'path';
import { webcrypto, X509Certificate } from 'crypto';
import * as x509 from '@peculiar/x509';

x509.cryptoProvider.set(webcrypto as unknown as Crypto);
const ALG = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const;
const HOST_DAYS = 397;           // stays within browser/OS limits for server certificates
const CA_YEARS = 10;

const pem = (label: string, der: ArrayBuffer) =>
  `-----BEGIN ${label}-----\n${Buffer.from(der).toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END ${label}-----\n`;
const serial = () => Buffer.from(webcrypto.getRandomValues(new Uint8Array(16))).toString('hex').replace(/^[89a-f]/, '1');

async function importKey(file: string) {
  const der = Buffer.from(fs.readFileSync(file, 'utf8').replace(/-----[^-]+-----|\s/g, ''), 'base64');
  return webcrypto.subtle.importKey('pkcs8', der, ALG, true, ['sign']);
}
function writeSecret(file: string, data: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, data, { mode: 0o600 });
}

export async function ensureCa(dir: string, schoolName: string) {
  const crt = path.join(dir, 'ca', 'school-library-ca.crt'), key = path.join(dir, 'ca', 'school-library-ca.key');
  if (fs.existsSync(crt) && fs.existsSync(key)) return { crt, key, created: false };
  const keys = await webcrypto.subtle.generateKey(ALG, true, ['sign', 'verify']);
  const name = `CN=${schoolName.replace(/[,=+<>#;"\\]/g, ' ')} Library Root CA, O=${schoolName.replace(/[,=+<>#;"\\]/g, ' ')}`;
  const now = new Date();
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: serial(), name, notBefore: now, notAfter: new Date(now.getTime() + CA_YEARS * 365 * 86400_000), keys, signingAlgorithm: ALG,
    extensions: [
      new x509.BasicConstraintsExtension(true, 0, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
    ],
  });
  writeSecret(key, pem('PRIVATE KEY', await webcrypto.subtle.exportKey('pkcs8', keys.privateKey)));
  fs.writeFileSync(crt, cert.toString('pem') + '\n');
  return { crt, key, created: true };
}

/** Issue a server certificate for the given DNS names and IP addresses, signed by the school CA. */
export async function issueHostCert(dir: string, schoolName: string, dnsNames: string[], ips: string[]) {
  if (!dnsNames.length && !ips.length) throw new Error('Give at least one host name or IP address.');
  for (const n of dnsNames) if (!/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(n)) throw new Error(`Invalid host name: ${n}`);
  for (const ip of ips) if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip) || ip.split('.').some(o => +o > 255)) throw new Error(`Invalid IPv4 address: ${ip}`);
  const ca = await ensureCa(dir, schoolName);
  const caCert = new x509.X509Certificate(fs.readFileSync(ca.crt, 'utf8'));
  const caKey = await importKey(ca.key);
  const keys = await webcrypto.subtle.generateKey(ALG, true, ['sign', 'verify']);
  const now = new Date(Date.now() - 5 * 60_000);
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: serial(), subject: `CN=${dnsNames[0] ?? ips[0]}`, issuer: caCert.subject,
    notBefore: now, notAfter: new Date(now.getTime() + HOST_DAYS * 86400_000), publicKey: keys.publicKey, signingKey: caKey, signingAlgorithm: ALG,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
      new x509.SubjectAlternativeNameExtension([...dnsNames.map(v => ({ type: 'dns' as const, value: v })), ...ips.map(v => ({ type: 'ip' as const, value: v }))]),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
      await x509.AuthorityKeyIdentifierExtension.create(caCert),
    ],
  });
  const crt = path.join(dir, 'tls', 'host.crt'), key = path.join(dir, 'tls', 'host.key');
  writeSecret(key, pem('PRIVATE KEY', await webcrypto.subtle.exportKey('pkcs8', keys.privateKey)));
  fs.writeFileSync(crt, cert.toString('pem') + '\n' + fs.readFileSync(ca.crt, 'utf8'));   // full chain
  return { crt, key, ca_crt: ca.crt, ca_created: ca.created, not_after: cert.notAfter.toISOString() };
}

/** Expiry information for the status page (no secrets). */
export function certificateInfo(file: string | undefined) {
  if (!file || !fs.existsSync(file)) return null;
  try {
    const c = new X509Certificate(fs.readFileSync(file));
    const days = Math.floor((new Date(c.validTo).getTime() - Date.now()) / 86400_000);
    return { subject_alt_names: c.subjectAltName, valid_to: new Date(c.validTo).toISOString(), days_left: days };
  } catch { return { error: 'Certificate file could not be read.' }; }
}
