-- Phase 1: Foundation schema

PRAGMA foreign_keys = ON;

-- Roles
CREATE TABLE roles (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL UNIQUE,
    description TEXT,
    is_system   INTEGER NOT NULL DEFAULT 0,  -- 1 = cannot be deleted
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Permissions (granular)
CREATE TABLE permissions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    code        TEXT NOT NULL UNIQUE,   -- e.g. 'catalog.edit', 'circulation.checkout'
    description TEXT
);

CREATE TABLE role_permissions (
    role_id       INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    permission_id INTEGER NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
    PRIMARY KEY (role_id, permission_id)
);

-- Staff accounts
CREATE TABLE staff_accounts (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    username        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name    TEXT NOT NULL,
    password_hash   TEXT NOT NULL,
    role_id         INTEGER NOT NULL REFERENCES roles(id),
    is_active       INTEGER NOT NULL DEFAULT 1,
    must_change_pw  INTEGER NOT NULL DEFAULT 0,
    failed_logins   INTEGER NOT NULL DEFAULT 0,
    locked_until    TEXT,
    last_login_at   TEXT,
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Sessions
CREATE TABLE sessions (
    id              TEXT PRIMARY KEY,          -- uuid
    staff_id        INTEGER NOT NULL REFERENCES staff_accounts(id) ON DELETE CASCADE,
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at      TEXT NOT NULL,
    ip_address      TEXT,
    user_agent      TEXT
);

CREATE INDEX idx_sessions_staff ON sessions(staff_id);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);

-- Audit log
CREATE TABLE audit_events (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    occurred_at     TEXT NOT NULL DEFAULT (datetime('now')),
    staff_id        INTEGER REFERENCES staff_accounts(id),
    action          TEXT NOT NULL,             -- e.g. 'login.success', 'role.changed'
    entity_type     TEXT,                      -- e.g. 'staff_account', 'loan'
    entity_id       TEXT,
    details         TEXT,                      -- JSON
    ip_address      TEXT
);

CREATE INDEX idx_audit_occurred ON audit_events(occurred_at);
CREATE INDEX idx_audit_staff ON audit_events(staff_id);

-- Application settings (key-value)
CREATE TABLE settings (
    key         TEXT PRIMARY KEY,
    value       TEXT NOT NULL,
    updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_by  INTEGER REFERENCES staff_accounts(id)
);

-- Seed default roles
INSERT INTO roles (name, description, is_system) VALUES
    ('Administrator', 'Full system access', 1),
    ('Staff', 'Day-to-day library operations', 1);

-- Seed core permissions (subset for Phase 1; more added in later migrations)
INSERT INTO permissions (code, description) VALUES
    ('accounts.manage', 'Create, edit, disable staff accounts and roles'),
    ('settings.manage', 'Change system settings and policies'),
    ('audit.view', 'View audit log'),
    ('dashboard.view', 'View main dashboard'),
    ('catalog.view', 'View catalog'),
    ('catalog.edit', 'Create and edit editions and copies'),
    ('circulation.checkout', 'Check out books'),
    ('circulation.return', 'Process returns'),
    ('borrowers.view', 'View borrower records'),
    ('borrowers.edit', 'Create and edit borrower records'),
    ('reports.view', 'View and export reports'),
    ('backup.manage', 'Create and restore backups');

-- Give Administrator all current permissions
INSERT INTO role_permissions (role_id, permission_id)
SELECT 1, id FROM permissions;

-- Give Staff a sensible default subset
INSERT INTO role_permissions (role_id, permission_id)
SELECT 2, id FROM permissions
WHERE code IN (
    'dashboard.view', 'catalog.view', 'catalog.edit',
    'circulation.checkout', 'circulation.return',
    'borrowers.view', 'borrowers.edit', 'reports.view'
);

-- Default settings
INSERT INTO settings (key, value) VALUES
    ('school_name', 'Apple Springs Independent School District'),
    ('copy_id_prefix', 'AS'),
    ('default_loan_days', '14'),
    ('student_checkout_limit', '3'),
    ('overdue_fee_per_day', '0.50'),
    ('hold_pickup_school_days', '5'),
    ('max_renewals', '1');
