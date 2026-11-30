-- The school approved student accounts: on by default (an administrator can still switch them off in Settings).
UPDATE settings SET value = 'true' WHERE key = 'student_portal_enabled';
