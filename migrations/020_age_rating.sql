-- Age ratings (“12+”, “15+”, “16+”…) from the book services: the publisher's stated ages, otherwise estimated from
-- the categories the book is sold under. Books rated at or above this age are flagged for review (0 = off).
INSERT OR IGNORE INTO settings (key, value) VALUES ('content_flag_age', '16');
-- Look every book up once more in the background (gently) so books already in the library get an age rating too.
UPDATE editions SET content_checked_at = NULL WHERE isbn IS NOT NULL AND erased = 0;
