import { syncableAccounts } from "@/features/accounts/syncSummary";
import type { Account } from "@/features/accounts/useAccounts";
import type { SyncTracking } from "@/features/accounts/useSyncTracking";

/** What the status needs from the app's sync tracker. */
export type SyncSource = Pick<SyncTracking, "busy" | "state" | "failed">;

export type HomeSyncKind =
  | "syncing"
  | "reconnect"
  | "rateLimited"
  | "failed"
  | "notConfigured"
  | "justSynced"
  | "stale"
  | "fresh"
  | "none";

export type HomeSyncStatus = {
  kind: HomeSyncKind;
  /** The accounts the status is about (reconnect, failed). */
  names: string[];
  /** The oldest last sync among the accounts; null while any has never synced. */
  at: string | null;
  /** New entries the accounts that just synced brought (justSynced). */
  created: number;
  /** Why the sync could not run (notConfigured). */
  detail: string;
  /** Every account waits for a reconnect or a bank's rate limit: Sync can't refresh it. */
  blocked: boolean;
};

/** Past its interval plus this, the scheduler has missed a slot: the time turns to a warning. */
const STALE_GRACE_MS = 30 * 60 * 1000;

const waitsForReconnect = (a: Account) => a.connection_status !== "active";

/**
 * How fresh a figure built from these accounts is, for Home's freshness row: the first state
 * that applies, in this order — syncing, a problem (reconnect, rate-limited, failed, not
 * configured: one account's problem wins over the others' success), just synced, stale,
 * fresh, never synced. Null when none of them is a bank account that can sync (manual,
 * archived, disconnected): syncing can't change the figure, so there is no row.
 *
 * An account whose run just succeeded is judged by that run, not by the status the accounts
 * list still carries until it is fetched again.
 */
export function homeSyncStatus(
  accounts: Account[],
  tracking: SyncSource,
  now: number,
): HomeSyncStatus | null {
  const bank = syncableAccounts(accounts);
  if (bank.length === 0) return null;

  const states = new Map(bank.map((a) => [a.id, tracking.state(a.id)]));
  let created = 0;
  for (const s of states.values())
    if (s?.phase === "done") created += s.created;
  const justRan = (a: Account) => states.get(a.id)?.phase === "done";
  const rateLimited = (a: Account) =>
    !justRan(a) && a.last_sync_status === "rate_limited";
  const reconnect = bank.filter(waitsForReconnect);
  const limited = bank.filter((a) => !waitsForReconnect(a) && rateLimited(a));
  const failed = bank.filter(
    (a) =>
      !waitsForReconnect(a) &&
      (tracking.failed(a.id) ||
        (!justRan(a) &&
          a.last_sync_status != null &&
          a.last_sync_status !== "ok" &&
          a.last_sync_status !== "rate_limited")),
  );
  const problem = bank
    .map((a) => states.get(a.id))
    .find((s) => s?.phase === "problem");

  const times = bank.map((a) => a.last_synced_at);
  const at = times.includes(null)
    ? null
    : times.reduce<string | null>(
        (oldest, t) =>
          oldest === null || Date.parse(t!) < Date.parse(oldest) ? t : oldest,
        null,
      );
  const stale = bank.some(
    (a) =>
      a.last_synced_at !== null &&
      now - Date.parse(a.last_synced_at) >
        a.sync_interval_hours * 3600 * 1000 + STALE_GRACE_MS,
  );
  const blocked = bank.every((a) => waitsForReconnect(a) || rateLimited(a));

  const status = (
    kind: HomeSyncKind,
    extra: Partial<HomeSyncStatus> = {},
  ): HomeSyncStatus => ({
    kind,
    names: [],
    at,
    created: 0,
    detail: "",
    blocked,
    ...extra,
  });
  const names = (list: Account[]) => list.map((a) => a.display_name);

  if (tracking.busy || bank.some((a) => states.get(a.id)?.phase === "polling"))
    return status("syncing");
  if (reconnect.length > 0)
    return status("reconnect", { names: names(reconnect) });
  if (limited.length > 0) return status("rateLimited");
  if (failed.length > 0) return status("failed", { names: names(failed) });
  if (problem?.phase === "problem")
    return status("notConfigured", { detail: problem.detail });
  if (bank.some(justRan)) return status("justSynced", { created });
  if (at === null) return status("none");
  return status(stale ? "stale" : "fresh");
}
