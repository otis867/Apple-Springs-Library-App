-- The yearly “move grades up” reminder (Dashboard, library computer, from August 1st). Updating after August doesn't
-- set it off right away: it starts next August.
INSERT OR IGNORE INTO settings (key, value)
  SELECT 'year_end_reminder_done', strftime('%Y', 'now', 'localtime') WHERE CAST(strftime('%m', 'now', 'localtime') AS INTEGER) >= 8;
