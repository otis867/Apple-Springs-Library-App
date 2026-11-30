/** An error whose message is safe to show staff, with what to do next. */
export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public action?: string,
    public details?: unknown,
  ) {
    super(message);
  }
}
export const notFound = (what: string) => new AppError(404, 'not_found', `${what} was not found.`, 'Check the ID and try again.');
export const badRequest = (msg: string, action?: string, details?: unknown) => new AppError(400, 'invalid', msg, action, details);
export const conflict = (code: string, msg: string, action?: string, details?: unknown) => new AppError(409, code, msg, action, details);
export const forbidden = (perm: string) =>
  new AppError(403, 'forbidden', `Your account does not have permission for this action (${perm}).`, 'Ask an administrator if you need access.');
