-- Graduating class: when grades move up at the end of the year, the top grade can be marked “Graduated”. Those students
-- are archived (or, if they still have books out, archived as soon as the last book comes back) and remembered by
-- class year, so they stay visible on the Students page under “Graduates”.
ALTER TABLE borrowers ADD COLUMN graduated_class TEXT;
CREATE INDEX idx_borrowers_graduated ON borrowers(graduated_class) WHERE graduated_class IS NOT NULL;
