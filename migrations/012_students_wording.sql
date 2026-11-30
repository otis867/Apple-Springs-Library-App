-- "Borrowers" are called "Students" on screen. Permission and role descriptions (shown in Staff & roles) follow suit.
-- Only the wording changes: permission codes and tables keep their names.
UPDATE permissions SET description = replace(replace(replace(replace(description, 'Borrowers', 'Students'), 'Borrower', 'Student'), 'borrowers', 'students'), 'borrower', 'student')
 WHERE description LIKE '%orrower%';
UPDATE roles SET description = replace(replace(replace(replace(description, 'Borrowers', 'Students'), 'Borrower', 'Student'), 'borrowers', 'students'), 'borrower', 'student')
 WHERE description LIKE '%orrower%';
