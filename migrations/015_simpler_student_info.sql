-- Student info is just name, school ID, grade, category, school email (used for reminders, hold notices and Google
-- sign-in) and username. Homeroom, parent/guardian contact email and phone, and text-message consent are no longer
-- kept: clear them. (The library makes a backup copy before every upgrade, so earlier values aren't lost for good.)
UPDATE borrowers SET homeroom = NULL, contact_email = NULL, contact_phone = NULL, sms_consent_at = NULL, sms_consent_source = NULL
 WHERE homeroom IS NOT NULL OR contact_email IS NOT NULL OR contact_phone IS NOT NULL OR sms_consent_at IS NOT NULL OR sms_consent_source IS NOT NULL;
-- Texting went with the phone numbers: messages now go only to the student's school email.
UPDATE settings SET value = CASE WHEN value LIKE '%email%' THEN 'email' ELSE 'none' END
 WHERE key = 'messaging_integration' AND value NOT IN ('none', 'email');
