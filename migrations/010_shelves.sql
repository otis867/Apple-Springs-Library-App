-- Shelves: named places in the library, and which shelf each genre goes on. A copy's own shelf location (typed when
-- the copy was added) still wins; copies without one are shown on their genre's shelf.
CREATE TABLE shelves (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(trim(name)) > 0),
    notes       TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
ALTER TABLE genres ADD COLUMN shelf_id INTEGER REFERENCES shelves(id);
