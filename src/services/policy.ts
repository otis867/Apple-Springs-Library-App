/** Pure policy calculations (no database access) — unit tested directly. */
import { addDays, addSchoolDays, daysBetween, type CalendarOverrides } from '../lib/dates.js';

export interface CategoryPolicy {
  id: number; name: string; checkout_limit: number; loan_days: number; loan_day_type: 'calendar' | 'school';
  max_renewals: number; renewal_days: number;
}

export function calcDueDate(start: string, days: number, type: 'calendar' | 'school', cal: CalendarOverrides): string {
  return type === 'school' ? addSchoolDays(start, days, cal) : addDays(start, days);
}

/** Overdue days are calendar days (weekends, holidays and breaks included) from due date to effective return/lost date. */
export function overdueDays(dueDate: string, endDate: string): number {
  return Math.max(0, daysBetween(dueDate, endDate));
}
export function overdueFeeCents(dueDate: string, endDate: string, perDayCents: number): number {
  return overdueDays(dueDate, endDate) * perDayCents;
}

export interface CheckoutCheckInput {
  activeLoans: number; overdueLoans: number; limit: number; requested: number;
}
/** Borrower-level rules. Unpaid fines are intentionally NOT a restriction. */
export function borrowerCheckoutProblems(i: CheckoutCheckInput): string[] {
  const p: string[] = [];
  if (i.overdueLoans > 0) p.push(`Student has ${i.overdueLoans} overdue book(s). Overdue books must be returned (or renewed if eligible) before more can be checked out.`);
  if (i.activeLoans + i.requested > i.limit)
    p.push(`Checkout limit is ${i.limit}. Student already has ${i.activeLoans} book(s) out, so at most ${Math.max(0, i.limit - i.activeLoans)} more can be checked out.`);
  return p;
}

export function renewalProblems(i: { renewalCount: number; maxRenewals: number; isOverdue: boolean; otherHolds: number }): string[] {
  const p: string[] = [];
  if (i.renewalCount >= i.maxRenewals) p.push(`This loan has already been renewed the maximum number of times (${i.maxRenewals}).`);
  if (i.isOverdue) p.push('Overdue loans cannot be renewed. Return the book (the overdue fee will be recorded) and check it out again if eligible.');
  if (i.otherHolds > 0) p.push('Another student has a hold on this title, so it cannot be renewed.');
  return p;
}
