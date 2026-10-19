/**
 * When a locked account can be tried again, in the person's own locale (the browser's: the
 * household's is behind the sign-in). Only digits and separators, so no UI vocabulary is
 * involved. The time alone while the lock ends today; the day too when it ends on another,
 * since an escalated lock can last until tomorrow.
 */
export function formatLockedUntil(iso: string, now = new Date()): string {
  const until = new Date(iso);
  const sameDay = until.toDateString() === now.toDateString();
  return new Intl.DateTimeFormat(undefined, {
    ...(sameDay ? {} : { day: "2-digit", month: "2-digit" }),
    hour: "2-digit",
    minute: "2-digit",
  }).format(until);
}
