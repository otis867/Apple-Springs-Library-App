-- Fast cataloging, featured books, return station, library cards, student portal & reviews, upgrade backups.

-- Backups may now also be taken automatically right before a version upgrade.
CREATE TABLE backups_new (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    file_name       TEXT NOT NULL,
    kind            TEXT NOT NULL CHECK (kind IN ('automatic', 'manual', 'pre_restore', 'pre_upgrade')),
    size_bytes      INTEGER,
    sha256          TEXT,
    status          TEXT NOT NULL CHECK (status IN ('created', 'failed')),
    verified        INTEGER NOT NULL DEFAULT 0,
    verified_at     TEXT,
    restore_tested_at TEXT,
    restore_test_result TEXT,
    error           TEXT,
    staff_id        INTEGER REFERENCES staff_accounts(id),
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO backups_new SELECT * FROM backups;
DROP TABLE backups;
ALTER TABLE backups_new RENAME TO backups;

-- Featured books on the student catalog
ALTER TABLE editions ADD COLUMN featured INTEGER NOT NULL DEFAULT 0;

-- Sessions: a return-station (kiosk) session can only process returns; a student session belongs to a borrower.
ALTER TABLE sessions ADD COLUMN kiosk INTEGER NOT NULL DEFAULT 0;
CREATE TABLE student_sessions (
    id              TEXT PRIMARY KEY,                -- sha256 of the token
    borrower_id     INTEGER NOT NULL REFERENCES borrowers(id) ON DELETE CASCADE,
    method          TEXT NOT NULL CHECK (method IN ('code', 'google')),
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    expires_at      TEXT NOT NULL,
    ip_address      TEXT
);
CREATE INDEX idx_student_sessions_borrower ON student_sessions(borrower_id);

-- Student portal sign-in: school Google account and/or a sign-in code printed on the library card (stored hashed).
ALTER TABLE borrowers ADD COLUMN student_email TEXT;
CREATE UNIQUE INDEX uq_borrowers_student_email ON borrowers(student_email COLLATE NOCASE) WHERE student_email IS NOT NULL;
ALTER TABLE borrowers ADD COLUMN portal_code_hash TEXT;
ALTER TABLE borrowers ADD COLUMN portal_failed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE borrowers ADD COLUMN portal_locked_until TEXT;

-- Student reviews: one per student per title; shown publicly only after staff approval, never with the student's name.
CREATE TABLE reviews (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    edition_id      INTEGER NOT NULL REFERENCES editions(id),
    borrower_id     INTEGER NOT NULL REFERENCES borrowers(id),
    rating          INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
    body            TEXT CHECK (body IS NULL OR length(body) <= 1000),
    status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    decided_by      INTEGER REFERENCES staff_accounts(id),
    decided_at      TEXT,
    UNIQUE (edition_id, borrower_id)
);
CREATE INDEX idx_reviews_edition ON reviews(edition_id, status);

INSERT INTO permissions (code, description) VALUES
    ('reviews.moderate', 'Approve or reject student book reviews'),
    ('portal.manage', 'Manage the student portal and student sign-in codes'),
    ('kiosk.start', 'Start the self-service return station on a computer');
INSERT INTO role_permissions (role_id, permission_id)
SELECT (SELECT id FROM roles WHERE name = 'Administrator'), id FROM permissions WHERE code IN ('reviews.moderate', 'portal.manage', 'kiosk.start');
INSERT INTO role_permissions (role_id, permission_id)
SELECT (SELECT id FROM roles WHERE name = 'Staff'), id FROM permissions WHERE code IN ('reviews.moderate', 'kiosk.start');

INSERT OR IGNORE INTO settings (key, value) VALUES
    ('student_portal_enabled', 'false'),      -- off until the school approves student accounts
    ('student_reviews_enabled', 'false'),
    ('student_max_holds', '3'),
    ('new_arrivals_days', '60');
