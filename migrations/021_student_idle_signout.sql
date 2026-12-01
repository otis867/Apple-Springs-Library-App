-- Shared computers: a student's sign-in ends after 15 minutes without activity (and when the browser closes), so the
-- next student on the same Chromebook never sees the previous student's books.
ALTER TABLE student_sessions ADD COLUMN last_seen_at TEXT;
