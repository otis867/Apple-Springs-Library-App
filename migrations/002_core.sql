-- Phase 1–6 core schema. Money is stored as integer cents. Dates are 'YYYY-MM-DD'
-- (school local date); timestamps are ISO-8601 UTC text.

-- ---------------------------------------------------------------- permissions
DELETE FROM role_permissions;
DELETE FROM permissions;
INSERT INTO permissions (code, description) VALUES
    ('dashboard.view',            'View dashboard'),
    ('catalog.view',              'View catalog and copies (staff view)'),
    ('catalog.edit',              'Create and edit edition records, genres, series, tags'),
    ('copies.manage',             'Add physical copies, edit shelf location, print labels'),
    ('borrowers.view',            'Search and view borrower records'),
    ('borrowers.edit',            'Create and edit borrower records'),
    ('borrowers.import',          'Import borrower rosters'),
    ('borrowers.archive',         'Archive and restore borrowers'),
    ('circulation.checkout',      'Check out books'),
    ('circulation.return',        'Process returns'),
    ('circulation.renew',         'Renew loans'),
    ('holds.manage',              'Place, cancel and manage holds'),
    ('holds.reorder',             'Correct hold queue order'),
    ('damage.report',             'Report damage'),
    ('repair.record',             'Record repairs'),
    ('repair.clear',              'Clear repaired copies for circulation'),
    ('lost.declare',              'Declare copies lost / missing / recovered'),
    ('charges.replacement',       'Approve replacement charges'),
    ('payments.record',           'Record payments'),
    ('payments.refund',           'Issue refunds'),
    ('fees.waive',                'Waive fees'),
    ('charges.correct',           'Correct charges and loan dates'),
    ('finance.approve',           'Approve financial adjustments'),
    ('finance.view',              'View balances and ledgers'),
    ('inventory.scan',            'Run inventory sessions'),
    ('inventory.reconcile',       'Approve inventory corrections'),
    ('reports.view',              'View reports'),
    ('reports.export',            'Export reports to CSV/PDF'),
    ('accounts.manage',           'Manage staff accounts and roles'),
    ('settings.manage',           'Change settings, policies, calendar'),
    ('audit.view',                'View audit log'),
    ('backup.manage',             'Create, verify and restore backups; key recovery'),
    ('retention.manage',          'Configure retention policy'),
    ('public_catalog.manage',     'Configure public catalog and generate PDF directory'),
    ('sync.resolve',              'Resolve offline synchronization conflicts');

INSERT INTO role_permissions (role_id, permission_id)
SELECT (SELECT id FROM roles WHERE name = 'Administrator'), id FROM permissions;

INSERT INTO role_permissions (role_id, permission_id)
SELECT (SELECT id FROM roles WHERE name = 'Staff'), id FROM permissions WHERE code IN (
    'dashboard.view', 'catalog.view', 'catalog.edit', 'copies.manage',
    'borrowers.view', 'borrowers.edit',
    'circulation.checkout', 'circulation.return', 'circulation.renew', 'holds.manage',
    'damage.report', 'repair.record', 'payments.record', 'finance.view',
    'inventory.scan', 'reports.view'
);

-- ---------------------------------------------------------------- accounts
ALTER TABLE staff_accounts ADD COLUMN checkout_mode TEXT NOT NULL DEFAULT 'immediate'
    CHECK (checkout_mode IN ('immediate', 'batch'));
ALTER TABLE staff_accounts ADD COLUMN password_changed_at TEXT;
ALTER TABLE sessions ADD COLUMN last_seen_at TEXT;

-- ---------------------------------------------------------------- sequences
CREATE TABLE id_sequences (
    name        TEXT PRIMARY KEY,
    next_value  INTEGER NOT NULL CHECK (next_value >= 1)
);
INSERT INTO id_sequences (name, next_value) VALUES ('copy', 1), ('borrower', 1);

-- ---------------------------------------------------------------- vocabularies
CREATE TABLE genres (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT NOT NULL UNIQUE COLLATE NOCASE,
    is_active       INTEGER NOT NULL DEFAULT 1,
    merged_into_id  INTEGER REFERENCES genres(id)
);
INSERT INTO genres (name) VALUES ('Fiction'), ('Fantasy'), ('Science fiction'), ('Mystery'),
    ('Horror'), ('Romance'), ('Nonfiction'), ('Biography'), ('History'), ('Graphic novels and comics');

CREATE TABLE formats (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    is_comic    INTEGER NOT NULL DEFAULT 0,
    is_active   INTEGER NOT NULL DEFAULT 1
);
INSERT INTO formats (name, is_comic) VALUES ('Paperback', 0), ('Hardcover', 0), ('Comic book', 1),
    ('Graphic novel', 1), ('Magazine', 0), ('Reference book', 0);

CREATE TABLE tags (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    name    TEXT NOT NULL UNIQUE COLLATE NOCASE
);

CREATE TABLE series (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    notes       TEXT
);

-- ---------------------------------------------------------------- catalog
CREATE TABLE editions (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    title               TEXT NOT NULL CHECK (length(trim(title)) > 0),
    subtitle            TEXT,
    authors             TEXT,                -- display string, "; " separated
    isbn                TEXT,                -- normalized digits/X, no hyphens
    publisher           TEXT,
    pub_year            INTEGER CHECK (pub_year IS NULL OR pub_year BETWEEN 1000 AND 2200),
    edition_info        TEXT,
    description         TEXT,
    format_id           INTEGER REFERENCES formats(id),
    language            TEXT,
    primary_genre_id    INTEGER REFERENCES genres(id),
    age_range           TEXT,
    reading_level       TEXT,
    staff_notes         TEXT,                -- PRIVATE: never in public output
    cover_file          TEXT,                -- file name under data/covers
    metadata_source     TEXT,                -- e.g. 'openlibrary', 'manual'
    manual_fields       TEXT NOT NULL DEFAULT '[]', -- JSON array of fields staff edited by hand
    lookup_status       TEXT NOT NULL DEFAULT 'none'
                        CHECK (lookup_status IN ('none', 'pending', 'done', 'failed')),
    distinct_reason     TEXT,                -- reason given when approved despite likely duplicate
    is_public           INTEGER NOT NULL DEFAULT 1,
    is_archived         INTEGER NOT NULL DEFAULT 0,
    version             INTEGER NOT NULL DEFAULT 1,
    created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_editions_isbn ON editions(isbn);
CREATE INDEX idx_editions_title ON editions(title COLLATE NOCASE);
CREATE INDEX idx_editions_authors ON editions(authors COLLATE NOCASE);

CREATE TABLE edition_genres (
    edition_id  INTEGER NOT NULL REFERENCES editions(id),
    genre_id    INTEGER NOT NULL REFERENCES genres(id),
    PRIMARY KEY (edition_id, genre_id)
);
CREATE TABLE edition_tags (
    edition_id  INTEGER NOT NULL REFERENCES editions(id),
    tag_id      INTEGER NOT NULL REFERENCES tags(id),
    PRIMARY KEY (edition_id, tag_id)
);
CREATE TABLE edition_series (
    edition_id      INTEGER NOT NULL REFERENCES editions(id),
    series_id       INTEGER NOT NULL REFERENCES series(id),
    series_order    REAL,                -- NULL = unnumbered / unknown; never invented
    order_notes     TEXT,
    PRIMARY KEY (edition_id, series_id)
);

CREATE TABLE copies (
    id                      INTEGER PRIMARY KEY AUTOINCREMENT,
    copy_code               TEXT NOT NULL UNIQUE COLLATE NOCASE,
    edition_id              INTEGER NOT NULL REFERENCES editions(id),
    condition               TEXT NOT NULL DEFAULT 'good'
                            CHECK (condition IN ('new', 'good', 'fair', 'poor', 'damaged')),
    status                  TEXT NOT NULL DEFAULT 'available'
                            CHECK (status IN ('available', 'checked_out', 'damaged', 'lost', 'missing',
                                              'under_repair', 'held_for_pickup', 'withdrawn')),
    shelf_location          TEXT,
    replacement_cost_cents  INTEGER CHECK (replacement_cost_cents IS NULL OR replacement_cost_cents >= 0),
    version                 INTEGER NOT NULL DEFAULT 1,
    created_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_copies_edition ON copies(edition_id);
CREATE INDEX idx_copies_status ON copies(status);

CREATE TABLE copy_status_history (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    copy_id     INTEGER NOT NULL REFERENCES copies(id),
    from_status TEXT,
    to_status   TEXT NOT NULL,
    reason      TEXT,
    staff_id    INTEGER REFERENCES staff_accounts(id),
    occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_csh_copy ON copy_status_history(copy_id);

CREATE TABLE condition_reports (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    copy_id     INTEGER NOT NULL REFERENCES copies(id),
    kind        TEXT NOT NULL CHECK (kind IN ('assessment', 'damage', 'repair', 'clearance', 'lost', 'recovered', 'missing')),
    condition   TEXT,
    notes       TEXT,
    loan_id     INTEGER REFERENCES loans(id),
    staff_id    INTEGER REFERENCES staff_accounts(id),
    occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_cr_copy ON condition_reports(copy_id);

-- ---------------------------------------------------------------- borrowers
CREATE TABLE borrower_categories (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT NOT NULL UNIQUE COLLATE NOCASE,
    checkout_limit  INTEGER NOT NULL CHECK (checkout_limit >= 0),
    loan_days       INTEGER NOT NULL CHECK (loan_days >= 1),
    loan_day_type   TEXT NOT NULL DEFAULT 'calendar' CHECK (loan_day_type IN ('calendar', 'school')),
    max_renewals    INTEGER NOT NULL DEFAULT 1 CHECK (max_renewals >= 0),
    renewal_days    INTEGER NOT NULL CHECK (renewal_days >= 1),
    is_active       INTEGER NOT NULL DEFAULT 1
);
INSERT INTO borrower_categories (name, checkout_limit, loan_days, loan_day_type, max_renewals, renewal_days)
VALUES ('Students', 3, 14, 'calendar', 1, 14), ('Staff', 10, 21, 'calendar', 1, 21);

CREATE TABLE borrowers (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    library_id      TEXT NOT NULL UNIQUE,         -- permanent, library-generated (B000001)
    school_id       TEXT UNIQUE,                  -- PRIVATE matching field
    first_name      TEXT NOT NULL CHECK (length(trim(first_name)) > 0),
    last_name       TEXT NOT NULL CHECK (length(trim(last_name)) > 0),
    grade           TEXT,
    homeroom        TEXT,
    category_id     INTEGER NOT NULL REFERENCES borrower_categories(id),
    contact_email   TEXT,
    status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    archived_at     TEXT,
    archive_reason  TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_borrowers_name ON borrowers(last_name COLLATE NOCASE, first_name COLLATE NOCASE);
CREATE INDEX idx_borrowers_first ON borrowers(first_name COLLATE NOCASE);

-- ---------------------------------------------------------------- circulation
CREATE TABLE loans (
    id                      INTEGER PRIMARY KEY AUTOINCREMENT,
    copy_id                 INTEGER NOT NULL REFERENCES copies(id),
    borrower_id             INTEGER NOT NULL REFERENCES borrowers(id),
    status                  TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'returned', 'lost')),
    checked_out_at          TEXT NOT NULL,
    checkout_date           TEXT NOT NULL,
    original_due_date       TEXT NOT NULL,
    due_date                TEXT NOT NULL,
    policy_snapshot         TEXT NOT NULL,            -- JSON of category policy + fee at checkout
    fee_per_day_cents       INTEGER NOT NULL,
    renewal_count           INTEGER NOT NULL DEFAULT 0,
    returned_at             TEXT,
    effective_return_date   TEXT,
    lost_date               TEXT,
    checkout_staff_id       INTEGER REFERENCES staff_accounts(id),
    return_staff_id         INTEGER REFERENCES staff_accounts(id),
    hold_id                 INTEGER REFERENCES holds(id)
);
-- A copy can have at most one active loan: the database itself rejects duplicate checkouts.
CREATE UNIQUE INDEX uq_loans_active_copy ON loans(copy_id) WHERE status = 'active';
CREATE INDEX idx_loans_borrower ON loans(borrower_id, status);
CREATE INDEX idx_loans_due ON loans(status, due_date);

CREATE TABLE renewals (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    loan_id     INTEGER NOT NULL REFERENCES loans(id),
    old_due     TEXT NOT NULL,
    new_due     TEXT NOT NULL,
    staff_id    INTEGER REFERENCES staff_accounts(id),
    occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE holds (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    edition_id          INTEGER NOT NULL REFERENCES editions(id),
    borrower_id         INTEGER NOT NULL REFERENCES borrowers(id),
    status              TEXT NOT NULL DEFAULT 'waiting'
                        CHECK (status IN ('waiting', 'ready', 'fulfilled', 'cancelled', 'expired')),
    placed_at           TEXT NOT NULL,          -- server timestamp; FIFO key (ties broken by id)
    queue_override      REAL,                   -- authorized manual correction of order
    assigned_copy_id    INTEGER REFERENCES copies(id),
    ready_date          TEXT,
    pickup_deadline     TEXT,
    closed_at           TEXT,
    closed_reason       TEXT,
    staff_id            INTEGER REFERENCES staff_accounts(id)
);
CREATE UNIQUE INDEX uq_holds_active ON holds(edition_id, borrower_id) WHERE status IN ('waiting', 'ready');
CREATE UNIQUE INDEX uq_holds_copy ON holds(assigned_copy_id) WHERE status = 'ready';
CREATE INDEX idx_holds_edition ON holds(edition_id, status);

CREATE TABLE hold_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    hold_id     INTEGER NOT NULL REFERENCES holds(id),
    event       TEXT NOT NULL,      -- placed, ready, contact_attempt, fulfilled, cancelled, expired, reordered
    notes       TEXT,
    staff_id    INTEGER REFERENCES staff_accounts(id),
    occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ---------------------------------------------------------------- finance (append-only ledger)
CREATE TABLE ledger_entries (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    borrower_id         INTEGER NOT NULL REFERENCES borrowers(id),
    kind                TEXT NOT NULL CHECK (kind IN ('overdue', 'replacement', 'other_charge',
                                                     'payment', 'refund', 'waiver', 'correction')),
    amount_cents        INTEGER NOT NULL,       -- + increases balance owed, - decreases
    loan_id             INTEGER REFERENCES loans(id),
    copy_id             INTEGER REFERENCES copies(id),
    related_entry_id    INTEGER REFERENCES ledger_entries(id),
    reason              TEXT,
    calc_details        TEXT,                   -- JSON: how an automatic charge was computed
    staff_id            INTEGER REFERENCES staff_accounts(id),
    approved_by         INTEGER REFERENCES staff_accounts(id),
    created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX uq_ledger_overdue ON ledger_entries(loan_id) WHERE kind = 'overdue';
CREATE UNIQUE INDEX uq_ledger_replacement ON ledger_entries(loan_id) WHERE kind = 'replacement';
CREATE INDEX idx_ledger_borrower ON ledger_entries(borrower_id);
CREATE TRIGGER ledger_no_update BEFORE UPDATE ON ledger_entries
BEGIN SELECT RAISE(ABORT, 'ledger entries are append-only'); END;
CREATE TRIGGER ledger_no_delete BEFORE DELETE ON ledger_entries
BEGIN SELECT RAISE(ABORT, 'ledger entries are append-only'); END;

-- Financial adjustments that need a second approver
CREATE TABLE pending_adjustments (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    borrower_id     INTEGER NOT NULL REFERENCES borrowers(id),
    kind            TEXT NOT NULL CHECK (kind IN ('refund', 'waiver', 'correction', 'replacement')),
    amount_cents    INTEGER NOT NULL,
    related_entry_id INTEGER REFERENCES ledger_entries(id),
    loan_id         INTEGER REFERENCES loans(id),
    reason          TEXT NOT NULL,
    requested_by    INTEGER NOT NULL REFERENCES staff_accounts(id),
    status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    decided_by      INTEGER REFERENCES staff_accounts(id),
    decided_at      TEXT,
    ledger_entry_id INTEGER REFERENCES ledger_entries(id),
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ---------------------------------------------------------------- calendar
CREATE TABLE calendar_days (
    date        TEXT PRIMARY KEY,
    kind        TEXT NOT NULL CHECK (kind IN ('closed', 'open')),  -- closed = holiday/break; open = makeup school day on a weekend
    description TEXT
);

-- ---------------------------------------------------------------- inventory
CREATE TABLE inventory_sessions (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT NOT NULL,
    scope           TEXT NOT NULL DEFAULT '{}',  -- JSON filter: {formatId?, genreId?, shelfPrefix?}
    status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed', 'reconciled', 'abandoned')),
    started_by      INTEGER REFERENCES staff_accounts(id),
    started_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    completed_at    TEXT,
    expected_json   TEXT                         -- snapshot of expected copy ids at completion
);
CREATE TABLE inventory_scans (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id      INTEGER NOT NULL REFERENCES inventory_sessions(id),
    scanned_code    TEXT NOT NULL COLLATE NOCASE,
    copy_id         INTEGER REFERENCES copies(id),     -- NULL = unexpected / unknown ID
    method          TEXT NOT NULL DEFAULT 'scan' CHECK (method IN ('scan', 'manual')),
    scan_count      INTEGER NOT NULL DEFAULT 1,
    client_txn_id   TEXT,
    staff_id        INTEGER REFERENCES staff_accounts(id),
    scanned_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (session_id, scanned_code)
);
CREATE TABLE inventory_discrepancies (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id      INTEGER NOT NULL REFERENCES inventory_sessions(id),
    copy_id         INTEGER REFERENCES copies(id),
    scanned_code    TEXT,
    kind            TEXT NOT NULL CHECK (kind IN ('not_scanned', 'unexpected_id', 'status_mismatch')),
    details         TEXT,
    proposed_action TEXT,
    resolution      TEXT CHECK (resolution IN ('mark_missing', 'mark_available', 'no_change')),
    resolution_reason TEXT,
    resolved_by     INTEGER REFERENCES staff_accounts(id),
    resolved_at     TEXT,
    UNIQUE (session_id, copy_id, scanned_code)
);

-- ---------------------------------------------------------------- imports, backups, offline, reminders
CREATE TABLE import_jobs (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    kind            TEXT NOT NULL CHECK (kind IN ('borrowers', 'catalog')),
    file_name       TEXT,
    file_sha256     TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'preview' CHECK (status IN ('preview', 'committed', 'cancelled', 'failed')),
    preview_json    TEXT NOT NULL,
    summary_json    TEXT,
    staff_id        INTEGER REFERENCES staff_accounts(id),
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    committed_at    TEXT
);

CREATE TABLE backups (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    file_name       TEXT NOT NULL,
    kind            TEXT NOT NULL CHECK (kind IN ('automatic', 'manual', 'pre_restore')),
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

-- Idempotency ledger for retried / offline-queued operations
CREATE TABLE client_transactions (
    client_txn_id   TEXT PRIMARY KEY,
    workstation     TEXT,
    kind            TEXT NOT NULL,
    payload         TEXT NOT NULL,
    client_time     TEXT,
    status          TEXT NOT NULL CHECK (status IN ('confirmed', 'failed', 'conflict', 'resolved')),
    result          TEXT,
    staff_id        INTEGER REFERENCES staff_accounts(id),
    received_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    resolved_by     INTEGER REFERENCES staff_accounts(id),
    resolution_note TEXT
);

CREATE TABLE reminders (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    loan_id         INTEGER NOT NULL REFERENCES loans(id),
    borrower_id     INTEGER NOT NULL REFERENCES borrowers(id),
    message         TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'queued'
                    CHECK (status IN ('queued', 'approved', 'suppressed', 'cancelled', 'sent', 'delivered',
                                      'failed', 'unconfirmed', 'handled_manually')),
    prepared_for    TEXT NOT NULL,          -- date the reminder batch was prepared for
    decided_by      INTEGER REFERENCES staff_accounts(id),
    decided_at      TEXT,
    notes           TEXT,
    UNIQUE (loan_id, prepared_for)
);

CREATE TABLE saved_searches (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    staff_id    INTEGER NOT NULL REFERENCES staff_accounts(id),
    name        TEXT NOT NULL,
    query_json  TEXT NOT NULL,
    UNIQUE (staff_id, name)
);

-- Audit log is append-only from the application
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_events
BEGIN SELECT RAISE(ABORT, 'audit events are append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_events
BEGIN SELECT RAISE(ABORT, 'audit events are append-only'); END;

-- ---------------------------------------------------------------- settings
DELETE FROM settings WHERE key IN ('default_loan_days', 'student_checkout_limit', 'max_renewals');
INSERT OR IGNORE INTO settings (key, value) VALUES
    ('school_name', 'Apple Springs Independent School District'),
    ('library_name', 'Apple Springs ISD Library'),
    ('overdue_fee_per_day', '0.50'),
    ('hold_pickup_school_days', '5'),
    ('copy_id_prefix', 'AS'),
    ('label_layout', '{"columns":3,"labelWidthIn":2.625,"labelHeightIn":1,"marginTopIn":0.5,"marginLeftIn":0.19,"gapXIn":0.125,"gapYIn":0,"symbology":"code128"}'),
    ('public_catalog_enabled', 'true'),
    ('public_show_shelf_location', 'true'),
    ('public_show_reading_level', 'true'),
    ('metadata_lookup_enabled', 'true'),
    ('backup_auto_enabled', 'true'),
    ('backup_hour', '18'),
    ('backup_keep', '30'),
    ('reminder_days_overdue', '3'),
    ('reminder_template', 'Hello {first_name}, "{title}" ({copy_id}) was due {due_date}. Please return it to the library.'),
    ('messaging_integration', 'none'),
    ('finance_two_person_approval', 'false'),
    ('retention_policy', '{"loans":"keep","audit":"keep","archived_borrowers":"keep","ledger":"keep","note":"Defaults keep all records until the school approves a retention policy."}'),
    ('appearance_default', 'system');
