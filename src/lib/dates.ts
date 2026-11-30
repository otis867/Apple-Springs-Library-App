/** Date helpers. Library dates are plain 'YYYY-MM-DD' strings in the school's local time. */

const DAY_MS = 86_400_000;

export function toDateStr(d: Date): string {
  const y = d.getFullYear(), m = d.getMonth() + 1, day = d.getDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
export function today(now: Date = new Date()): string { return toDateStr(now); }

function parse(d: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error(`Invalid date: ${d}`);
  const [y, m, day] = d.split('-').map(Number);
  const t = Date.UTC(y, m - 1, day);
  if (new Date(t).getUTCDate() !== day) throw new Error(`Invalid date: ${d}`);
  return t;
}
export function isValidDate(d: unknown): d is string {
  try { parse(String(d)); return true; } catch { return false; }
}
export function addDays(d: string, n: number): string {
  return new Date(parse(d) + n * DAY_MS).toISOString().slice(0, 10);
}
/** Whole calendar days from a to b (b - a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((parse(b) - parse(a)) / DAY_MS);
}
export function weekday(d: string): number { return new Date(parse(d)).getUTCDay(); }

/** Calendar overrides: 'closed' = holiday/break, 'open' = school day on a weekend. */
export type CalendarOverrides = Map<string, 'open' | 'closed'>;

export function isSchoolDay(d: string, cal: CalendarOverrides): boolean {
  const o = cal.get(d);
  if (o) return o === 'open';
  const w = weekday(d);
  return w !== 0 && w !== 6;
}
/** The date that is n school days after d (d itself is not counted). */
export function addSchoolDays(d: string, n: number, cal: CalendarOverrides): string {
  let cur = d, count = 0, guard = 0;
  while (count < n) {
    cur = addDays(cur, 1);
    if (isSchoolDay(cur, cal)) count++;
    if (++guard > 3660) throw new Error('School calendar has no school days in the next 10 years');
  }
  return cur;
}
