-- Students sign in with a username (typed by staff on the student's page) and a password (a starting password printed
-- on the library card, which the student can change). Library IDs look like STU00001 instead of B000001.
ALTER TABLE borrowers ADD COLUMN student_username TEXT;
CREATE UNIQUE INDEX uq_borrowers_student_username ON borrowers(student_username COLLATE NOCASE) WHERE student_username IS NOT NULL;

-- B000001 → STU00001 (numbers above 99999 keep all their digits). Old cards still scan: the app reads B numbers as STU.
UPDATE borrowers SET library_id = 'STU' || CASE WHEN CAST(substr(library_id, 2) AS INTEGER) < 100000
    THEN substr('00000' || CAST(substr(library_id, 2) AS INTEGER), -5) ELSE CAST(substr(library_id, 2) AS INTEGER) END
 WHERE library_id GLOB 'B[0-9][0-9][0-9][0-9][0-9][0-9]';
