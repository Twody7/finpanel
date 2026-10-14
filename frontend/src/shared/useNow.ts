import { useEffect, useState } from "react";

/**
 * The current time, refreshed every `intervalMs` (and at once when the interval changes), for
 * relative phrases such as "started 12 seconds ago" or "in 9 hours". `null` stops the clock.
 */
export function useNow(intervalMs: number | null): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (intervalMs === null) return;
    setNow(new Date());
    const id = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
