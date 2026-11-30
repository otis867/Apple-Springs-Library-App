/**
 * Email (SMTP, via nodemailer — e.g. Google Workspace SMTP relay) and text messages (Twilio REST API).
 * Credentials come only from environment variables (.env), never the database.
 * Sending is always staff-initiated. Delivery is reported honestly:
 *   email accepted by the mail server → "unconfirmed" (SMTP cannot confirm delivery);
 *   SMS → "sent", then "delivered"/"failed" only when Twilio reports it (polled; no inbound internet exposure).
 */
import nodemailer from 'nodemailer';
import type { DB } from '../db/database.js';
import { audit } from './audit.js';
import { getSetting } from './settings.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';

type Transport = { sendMail(m: Record<string, unknown>): Promise<{ messageId?: string; accepted?: unknown[]; rejected?: unknown[] }> };
let mailTransport: Transport | null = null;
let httpFetch: typeof fetch = (...a) => fetch(...a);
/** Test hooks. */
export function _setTransports(t: { mail?: Transport | null; fetch?: typeof fetch }) {
  if (t.mail !== undefined) mailTransport = t.mail;
  if (t.fetch) httpFetch = t.fetch;
}

const env = (k: string) => process.env[k]?.trim() || '';
export const emailConfigured = () => !!(env('SMTP_HOST') && env('SMTP_FROM')) || !!mailTransport;
export const smsConfigured = () => !!(env('TWILIO_ACCOUNT_SID') && env('TWILIO_AUTH_TOKEN') && (env('TWILIO_FROM') || env('TWILIO_MESSAGING_SERVICE_SID')));

function transport(): Transport {
  if (mailTransport) return mailTransport;
  if (!env('SMTP_HOST')) throw conflict('not_configured', 'Email is not configured on the host.', 'Set SMTP_HOST and SMTP_FROM in .env (see the Messaging guide).');
  mailTransport = nodemailer.createTransport({
    host: env('SMTP_HOST'), port: Number(env('SMTP_PORT') || 587), secure: env('SMTP_PORT') === '465', requireTLS: env('SMTP_PORT') !== '465',
    auth: env('SMTP_USER') ? { user: env('SMTP_USER'), pass: env('SMTP_PASS') } : undefined,
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
  }) as unknown as Transport;
  return mailTransport;
}

export function enabledChannels(db: DB): ('email' | 'sms')[] {
  const setting = getSetting(db, 'messaging_integration', 'none');
  const out: ('email' | 'sms')[] = [];
  // Messages go only to the student's school email (texting was removed with parent contact info in 0.26).
  if (setting.includes('email') && emailConfigured()) out.push('email');
  return out;
}
export function messagingStatus(db: DB) {
  const setting = getSetting(db, 'messaging_integration', 'none');
  return {
    setting, email_configured: emailConfigured(), sms_configured: smsConfigured(), enabled: enabledChannels(db),
    pending_sms: (db.prepare(`SELECT COUNT(*) n FROM message_deliveries WHERE channel = 'sms' AND status = 'sent'`).get() as any).n,
    failed_unreviewed: (db.prepare(`SELECT COUNT(*) n FROM message_deliveries WHERE status = 'failed' AND reviewed_at IS NULL`).get() as any).n,
    note: setting === 'none' ? 'Sending is off. Reminders and pickup notices are handled manually.' : undefined,
  };
}

// ------------------------------------------------------------------ contact validation
export const isEmail = (v: unknown) => typeof v === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v);
/** Normalize to E.164. US 10-digit numbers get +1. Returns null if not a plausible number. */
export function normalizePhone(v: unknown): string | null {
  const raw = String(v ?? '').trim();
  if (!raw) return null;
  const digits = raw.replace(/[^\d]/g, '');
  if (raw.startsWith('+') && digits.length >= 8 && digits.length <= 15) return '+' + digits;
  if (digits.length === 10) return '+1' + digits;
  if (digits.length === 11 && digits.startsWith('1')) return '+' + digits;
  return null;
}
export const maskEmail = (e: string) => e.replace(/^(.)[^@]*(@.*)$/, '$1***$2');
export const maskPhone = (p: string) => `***-***-${p.slice(-4)}`;

// ------------------------------------------------------------------ low-level senders
async function sendEmail(to: string, subject: string, text: string) {
  const info = await transport().sendMail({ from: env('SMTP_FROM') || 'library@localhost', to, subject, text });
  if (info.rejected?.length) throw new Error('The mail server rejected the address.');
  return { provider_id: info.messageId ?? null };
}
const twilioAuth = () => 'Basic ' + Buffer.from(`${env('TWILIO_ACCOUNT_SID')}:${env('TWILIO_AUTH_TOKEN')}`).toString('base64');
async function sendSms(to: string, body: string) {
  const form = new URLSearchParams({ To: to, Body: body.slice(0, 600) });
  if (env('TWILIO_MESSAGING_SERVICE_SID')) form.set('MessagingServiceSid', env('TWILIO_MESSAGING_SERVICE_SID')); else form.set('From', env('TWILIO_FROM'));
  const res = await httpFetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(env('TWILIO_ACCOUNT_SID'))}/Messages.json`,
    { method: 'POST', headers: { Authorization: twilioAuth(), 'Content-Type': 'application/x-www-form-urlencoded' }, body: form, signal: AbortSignal.timeout(15_000) });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Text message refused (${json.code ?? res.status}): ${String(json.message ?? '').slice(0, 120)}`);
  if (['failed', 'undelivered'].includes(json.status)) throw new Error(`Text message ${json.status}.`);
  return { provider_id: String(json.sid) };
}

interface Recipient { email?: string | null; phone?: string | null; sms_consent?: boolean }
/**
 * Send one message on every enabled channel the recipient can receive. Records each attempt.
 * Returns per-channel outcomes; never throws for delivery problems (they are recorded as failed).
 */
async function deliver(db: DB, ref: { type: 'reminder' | 'hold' | 'test'; id: number | null }, staffId: number | null, r: Recipient,
  subject: string, text: string, channels = enabledChannels(db)) {
  const out: { channel: string; status: string; error?: string }[] = [];
  for (const ch of channels) {
    let to: string | null = null, skip: string | null = null;
    if (ch === 'email') { if (isEmail(r.email)) to = r.email!; else skip = r.email ? 'invalid email address' : 'no email address'; }
    else { const p = normalizePhone(r.phone); if (!p) skip = r.phone ? 'invalid phone number' : 'no phone number'; else if (!r.sms_consent) skip = 'no recorded text-message consent'; else to = p; }
    if (!to) { out.push({ channel: ch, status: 'skipped', error: skip! }); continue; }
    const masked = ch === 'email' ? maskEmail(to) : maskPhone(to);
    try {
      const res = ch === 'email' ? await sendEmail(to, subject, text) : await sendSms(to, text);
      const status = ch === 'email' ? 'unconfirmed' : 'sent';
      db.prepare(`INSERT INTO message_deliveries (ref_type, ref_id, channel, recipient_masked, provider_id, status, staff_id) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(ref.type, ref.id, ch, masked, res.provider_id, status, staffId);
      out.push({ channel: ch, status });
    } catch (e: any) {
      const error = String(e?.message ?? e).slice(0, 200);
      db.prepare(`INSERT INTO message_deliveries (ref_type, ref_id, channel, recipient_masked, status, error, staff_id) VALUES (?, ?, ?, ?, 'failed', ?, ?)`)
        .run(ref.type, ref.id, ch, masked, error, staffId);
      out.push({ channel: ch, status: 'failed', error });
    }
  }
  audit(db, { staffId, action: 'message.sent', entityType: ref.type, entityId: ref.id, details: { outcomes: out.map(o => `${o.channel}:${o.status}`) } });
  return out;
}

/** Reminder status from its delivery records: delivered > sent > unconfirmed > failed. */
function rollUp(outcomes: { status: string }[]) {
  const s = outcomes.map(o => o.status);
  return s.includes('delivered') ? 'delivered' : s.includes('sent') ? 'sent' : s.includes('unconfirmed') ? 'unconfirmed' : 'failed';
}

// ------------------------------------------------------------------ reminders & hold notices

/** Send every APPROVED reminder. Each is rechecked first; stale ones are cancelled, never sent. Safe to click twice. */
export async function sendApprovedReminders(db: DB, staffId: number) {
  const channels = enabledChannels(db);
  if (!channels.length) throw conflict('sending_disabled', 'Sending is turned off.',
    'An administrator must configure email or text messaging and enable it in Settings → Messaging. Until then, use “Contacted manually”.');
  const ids = (db.prepare(`SELECT id FROM reminders WHERE status = 'approved' AND send_claimed_at IS NULL ORDER BY id`).all() as any[]).map(r => r.id);
  const summary = { sent: 0, unconfirmed: 0, failed: 0, cancelled: 0, no_contact: 0 };
  for (const id of ids) {
    const claimed = db.prepare(`UPDATE reminders SET send_claimed_at = ? WHERE id = ? AND status = 'approved' AND send_claimed_at IS NULL`).run(new Date().toISOString(), id).changes;
    if (!claimed) continue;
    // Students are reached at their school email (no phone numbers are kept).
    const r = db.prepare(`SELECT r.*, l.status loan_status, b.status borrower_status, b.student_email
        FROM reminders r JOIN loans l ON l.id = r.loan_id JOIN borrowers b ON b.id = r.borrower_id WHERE r.id = ?`).get(id) as any;
    const setStatus = (status: string, notes: string | null) =>
      db.prepare(`UPDATE reminders SET status = ?, notes = COALESCE(?, notes) WHERE id = ?`).run(status, notes, id);
    if (r.loan_status !== 'active') { setStatus('cancelled', 'Book returned or resolved before sending — not sent'); summary.cancelled++; continue; }
    if (r.borrower_status !== 'active') { setStatus('cancelled', 'Student archived — not sent'); summary.cancelled++; continue; }
    const out = await deliver(db, { type: 'reminder', id }, staffId, { email: r.student_email, phone: null, sms_consent: false },
      getSetting(db, 'reminder_email_subject', 'Library book overdue'), r.message, channels);
    const attempted = out.filter(o => o.status !== 'skipped');
    if (!attempted.length) {
      setStatus('failed', `No usable contact (${out.map(o => `${o.channel}: ${o.error}`).join('; ')}) — contact manually`);
      summary.no_contact++; continue;
    }
    const status = rollUp(attempted);
    setStatus(status, status === 'unconfirmed' ? 'Email accepted by the mail server; delivery cannot be confirmed' : null);
    summary[status === 'failed' ? 'failed' : status === 'unconfirmed' ? 'unconfirmed' : 'sent']++;
  }
  return summary;
}

/** Staff-triggered pickup notice for a ready hold. Recorded as a contact attempt; never claims delivery unless confirmed. */
export async function sendHoldNotice(db: DB, staffId: number, holdId: number) {
  const channels = enabledChannels(db);
  if (!channels.length) throw conflict('sending_disabled', 'Sending is turned off.', 'Contact the student manually and use “Record contact”.');
  const h = db.prepare(`SELECT h.*, e.title, b.first_name, b.status borrower_status, b.student_email
      FROM holds h JOIN editions e ON e.id = h.edition_id JOIN borrowers b ON b.id = h.borrower_id WHERE h.id = ?`).get(holdId) as any;
  if (!h) throw notFound('Hold');
  if (h.status !== 'ready') throw conflict('not_ready', 'Only holds that are ready for pickup can be notified.');
  const text = getSetting(db, 'hold_notice_template').replace('{first_name}', h.first_name).replace('{title}', h.title).replace('{pickup_deadline}', h.pickup_deadline);
  const out = await deliver(db, { type: 'hold', id: holdId }, staffId, { email: h.student_email, phone: null, sms_consent: false },
    getSetting(db, 'hold_notice_subject', 'Library book ready for pickup'), text, channels);
  const desc = out.map(o => o.status === 'skipped' ? `${o.channel} not sent (${o.error})` : o.status === 'unconfirmed' ? `${o.channel} accepted by mail server (delivery not confirmed)` : `${o.channel} ${o.status}${o.error ? ': ' + o.error : ''}`).join('; ');
  db.prepare(`INSERT INTO hold_events (hold_id, event, notes, staff_id) VALUES (?, 'contact_attempt', ?, ?)`).run(holdId, `Automatic notice — ${desc}`, staffId);
  return { outcomes: out };
}

/** Ask Twilio for the final status of sent texts. Outbound HTTPS only. */
export async function pollSmsStatus(db: DB) {
  if (!smsConfigured()) return { checked: 0 };
  const rows = db.prepare(`SELECT * FROM message_deliveries WHERE channel = 'sms' AND status = 'sent' AND provider_id IS NOT NULL AND sent_at > ? LIMIT 50`)
    .all(new Date(Date.now() - 7 * 86400_000).toISOString()) as any[];
  for (const d of rows) {
    try {
      const res = await httpFetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(env('TWILIO_ACCOUNT_SID'))}/Messages/${encodeURIComponent(d.provider_id)}.json`,
        { headers: { Authorization: twilioAuth() }, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) continue;
      const j: any = await res.json();
      const status = j.status === 'delivered' ? 'delivered' : ['failed', 'undelivered'].includes(j.status) ? 'failed' : null;
      if (!status) continue;
      db.prepare(`UPDATE message_deliveries SET status = ?, error = ?, updated_at = ? WHERE id = ?`)
        .run(status, status === 'failed' ? `Carrier reported ${j.status}${j.error_code ? ' (' + j.error_code + ')' : ''}` : null, new Date().toISOString(), d.id);
      if (d.ref_type === 'reminder') {
        const all = db.prepare('SELECT status FROM message_deliveries WHERE ref_type = ? AND ref_id = ?').all('reminder', d.ref_id) as any[];
        db.prepare('UPDATE reminders SET status = ? WHERE id = ?').run(rollUp(all), d.ref_id);
      }
    } catch { /* network down: try again next cycle */ }
  }
  return { checked: rows.length };
}

export async function sendTestMessage(db: DB, staffId: number, input: { email?: string }) {
  const channels: ('email' | 'sms')[] = [];
  if (input.email) { if (!emailConfigured()) throw badRequest('Email is not configured on the host.'); channels.push('email'); }
  if (!channels.length) throw badRequest('Enter an email address to test.');
  return { outcomes: await deliver(db, { type: 'test', id: null }, staffId, { email: input.email },
    'Library system test message', 'This is a test message from the school library system.', channels) };
}

export function deliveriesFor(db: DB, refType: string, refId: number) {
  return db.prepare(`SELECT channel, recipient_masked, status, error, sent_at, updated_at FROM message_deliveries WHERE ref_type = ? AND ref_id = ? ORDER BY id`).all(refType, refId);
}
