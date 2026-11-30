-- Staff (the people in Staff & roles) can borrow books: at checkout, staff pick “Staff” and choose the person. Each staff
-- member who borrows gets a borrowing record linked to their staff account, in the “Staff” category (its loan rules),
-- kept out of the Students list. Students are added only as students.
ALTER TABLE borrowers ADD COLUMN staff_account_id INTEGER REFERENCES staff_accounts(id);
CREATE UNIQUE INDEX idx_borrowers_staff_account ON borrowers(staff_account_id) WHERE staff_account_id IS NOT NULL;
INSERT INTO borrower_categories (name, checkout_limit, loan_days, loan_day_type, max_renewals, renewal_days)
  SELECT 'Staff', 10, 21, 'calendar', 1, 21 WHERE NOT EXISTS (SELECT 1 FROM borrower_categories WHERE name = 'Staff');
