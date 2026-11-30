-- Flagged books: books whose catalog details suggest they may not suit the school are listed for staff review.
-- Nothing is hidden or removed automatically: a person reviews each flag and decides.

-- What the ISBN lookup services say about a book's content (subject headings, categories, Google's maturity rating),
-- kept so the flag check can be repeated without the internet.
ALTER TABLE editions ADD COLUMN content_info TEXT;
ALTER TABLE editions ADD COLUMN content_checked_at TEXT;

CREATE TABLE content_flags (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    edition_id      INTEGER NOT NULL REFERENCES editions(id),
    source          TEXT NOT NULL CHECK (source IN ('automatic', 'staff')),
    reasons         TEXT NOT NULL DEFAULT '[]',     -- JSON [{category, word, where}] (automatic flags)
    note            TEXT,                           -- why staff flagged it
    status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'kept', 'hidden', 'removed')),
    flagged_by      INTEGER REFERENCES staff_accounts(id),
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    decided_by      INTEGER REFERENCES staff_accounts(id),
    decided_at      TEXT,
    decision_note   TEXT
);
CREATE INDEX idx_content_flags_status ON content_flags(status, edition_id);
CREATE INDEX idx_content_flags_edition ON content_flags(edition_id);

INSERT INTO permissions (code, description) VALUES
    ('flags.review', 'Review flagged books (keep, hide from students, or remove) and change what gets flagged');
INSERT INTO role_permissions (role_id, permission_id)
SELECT (SELECT id FROM roles WHERE name = 'Administrator'), id FROM permissions WHERE code = 'flags.review';

INSERT OR IGNORE INTO settings (key, value) VALUES
    ('content_flags_auto', 'true'),
    ('content_flag_words', 'Sexual content: erotica, erotic, erotic fiction, sexually explicit, explicit sex, sex scenes, sexual content, pornography, pornographic
Sexual violence: rape, sexual abuse, sexual assault, incest, molestation, child sexual abuse
Graphic violence: graphic violence, gore, gory, torture, dismemberment
Drugs and alcohol: drug abuse, drug addiction, substance abuse, alcoholism, drug use
Self-harm and suicide: suicide, self-harm, self-mutilation
Strong language: profanity, explicit language, strong language, obscenity
Adult audience: adult content, mature content, mature readers, mature audiences, for adults only, adults only, parental advisory, 18+');
