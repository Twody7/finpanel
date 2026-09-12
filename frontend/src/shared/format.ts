export const formatDate = (
  iso: string,
  locale: string,
  opts: Intl.DateTimeFormatOptions = {
    dateStyle: "medium",
    timeStyle: "short",
  },
) => new Intl.DateTimeFormat(locale, opts).format(new Date(iso));

/**
 * Job durations, in the units a person would use: "1.4s" for anything under a minute,
 * "2:07" above it. Raw milliseconds ("143221 ms") are developer output.
 */
export function formatDuration(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
