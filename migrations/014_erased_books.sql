-- "Delete book" erases a book completely. The only thing that can't be erased is what a student's fines or payments
-- point at (those records are permanent): such a book is blanked out (no title, author, cover, ISBN) and hidden everywhere.
ALTER TABLE editions ADD COLUMN erased INTEGER NOT NULL DEFAULT 0;

-- Flagged books → Missing details: books without a cover, author, genre, description or year are listed to fix.
-- “Looks fine” stops listing a book (some books really have no description).
ALTER TABLE editions ADD COLUMN details_ok INTEGER NOT NULL DEFAULT 0;
