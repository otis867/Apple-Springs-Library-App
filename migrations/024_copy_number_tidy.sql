-- Copy numbers stay tidy (the highest number matches the number of copies) until labels are printed:
--  * label_printed_at: when a label sheet with this copy's number was made. Such a copy's number never changes.
--  * retired_copy_numbers: numbers of copies that are gone but had a label printed — never given out again, so an
--    old sticker can never point at another book.
ALTER TABLE copies ADD COLUMN label_printed_at TEXT;
CREATE TABLE retired_copy_numbers (
  n          INTEGER PRIMARY KEY,
  copy_code  TEXT NOT NULL,
  retired_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
