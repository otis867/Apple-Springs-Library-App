-- Google sign-in, email/SMS messaging.
ALTER TABLE staff_accounts ADD COLUMN email TEXT;
CREATE UNIQUE INDEX uq_staff_email ON staff_accounts(email COLLATE NOCASE) WHERE email IS NOT NULL;
ALTER TABLE sessions ADD COLUMN method TEXT NOT NULL DEFAULT 'password';

-- Text messages need a phone number AND a recorded opt-in (e.g. from the parent/guardian consent form).
ALTER TABLE borrowers ADD COLUMN contact_phone TEXT;
ALTER TABLE borrowers ADD COLUMN sms_consent_at TEXT;
ALTER TABLE borrowers ADD COLUMN sms_consent_source TEXT;

ALTER TABLE reminders ADD COLUMN send_claimed_at TEXT;   -- prevents double sending if "Send" is clicked twice

-- One row per message actually handed to a provider. Delivery is only "delivered" when the provider confirms it.
CREATE TABLE message_deliveries (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    ref_type        TEXT NOT NULL CHECK (ref_type IN ('reminder', 'hold', 'test')),
    ref_id          INTEGER,
    channel         TEXT NOT NULL CHECK (channel IN ('email', 'sms')),
    recipient_masked TEXT NOT NULL,          -- e.g. a***@school.org / ***-***-1234 (never the full address in logs)
    provider_id     TEXT,
    status          TEXT NOT NULL CHECK (status IN ('sent', 'delivered', 'failed', 'unconfirmed')),
    error           TEXT,
    staff_id        INTEGER REFERENCES staff_accounts(id),
    sent_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at      TEXT,
    reviewed_at     TEXT
);
CREATE INDEX idx_md_ref ON message_deliveries(ref_type, ref_id);
CREATE INDEX idx_md_status ON message_deliveries(channel, status);

INSERT OR IGNORE INTO settings (key, value) VALUES
    ('reminder_auto_prepare', 'false'),
    ('reminder_email_subject', 'Library book overdue'),
    ('hold_notice_template', 'Hello {first_name}, "{title}" is ready for pickup at the library. Please pick it up by {pickup_deadline}.'),
    ('hold_notice_subject', 'Library book ready for pickup');

INSERT INTO permissions (code, description) VALUES ('messages.send', 'Send email/text reminders and pickup notices');
INSERT INTO role_permissions (role_id, permission_id)
SELECT (SELECT id FROM roles WHERE name = 'Administrator'), id FROM permissions WHERE code = 'messages.send';
