-- Shelves can be marked full, and some “shelves” are storage cabinets (e.g. in the back room). When sorting books in
-- Quick add, a book whose shelf is full is sent to a storage cabinet instead (one set up for its genre first).
ALTER TABLE shelves ADD COLUMN is_full INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shelves ADD COLUMN is_storage INTEGER NOT NULL DEFAULT 0;
