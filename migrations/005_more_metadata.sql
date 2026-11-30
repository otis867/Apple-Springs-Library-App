-- More bibliographic detail from ISBN lookups.
ALTER TABLE editions ADD COLUMN pages INTEGER CHECK (pages IS NULL OR pages BETWEEN 1 AND 20000);

INSERT OR IGNORE INTO settings (key, value) VALUES
    ('metadata_googlebooks', 'true');   -- also ask Google Books for details Open Library lacks (attributed; covers never taken from Google)
