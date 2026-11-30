-- Edition merges, retention anonymization, and new settings.
ALTER TABLE editions ADD COLUMN merged_into_id INTEGER REFERENCES editions(id);
ALTER TABLE borrowers ADD COLUMN anonymized_at TEXT;

UPDATE settings SET value = '{"archived_borrowers":{"action":"keep"},"note":"Keeps every record until the school approves retention periods. To anonymize archived borrowers after N years use {\"action\":\"anonymize\",\"after_years\":N}."}'
WHERE key = 'retention_policy';

INSERT OR IGNORE INTO settings (key, value) VALUES
    ('backup_copy_dir', ''),             -- optional second destination (e.g. a USB drive path) for each backup
    ('lookup_auto_retry', 'true');       -- retry failed/pending ISBN lookups in the background

-- Background ISBN lookup retries store proposals for staff review; they never change the record by themselves.
ALTER TABLE editions ADD COLUMN lookup_proposal TEXT;
ALTER TABLE editions ADD COLUMN lookup_attempted_at TEXT;
UPDATE editions SET lookup_status = 'pending' WHERE isbn IS NOT NULL AND lookup_status = 'none' AND metadata_source <> 'lookup';
