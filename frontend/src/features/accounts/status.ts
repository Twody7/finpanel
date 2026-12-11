import type { Account, Connection } from "./useAccounts";

/** A consent this close to running out is warned about before it breaks, not after. */
export const EXPIRY_WARNING_DAYS = 14;

export type SyncTone =
  "ok" | "warning" | "negative" | "paused" | "waiting" | "disconnected";

/**
 * Five raw sync statuses collapse to what a household actually asks: are these numbers
 * current, and must I do something?
 *
 * `consent_expired` and `credentials` both become `paused`, because their recovery is the
 * same re-authentication and the message belongs on the connection, once, rather than on
 * every account behind it.
 */
export function syncTone(account: Account): SyncTone {
  if (account.kind === "manual") return "ok";
  // Its last sync result is history, not a problem to act on: the connection is gone on
  // purpose, and the row already says Disconnected.
  if (account.connection_status === "revoked") return "disconnected";
  if (!account.last_synced_at && !account.last_sync_status) return "waiting";
  switch (account.last_sync_status) {
    case "rate_limited":
      return "warning";
    case "consent_expired":
    case "credentials":
      return "paused";
    case "error":
      return "negative";
    default:
      return "ok";
  }
}

/** How long past its time a try may still be on its way (the worker queues due work once a
 * minute). Older, the try was cut short: nothing says when the next one is. */
export const RETRY_GRACE_MS = 2 * 60 * 1000;

/**
 * Whether finpanel is still trying a failed sync again on its own (a Kraken account Kraken
 * didn't answer: `sync_retry_at`, the overview's `retry_at`). While it is, the row says
 * Retrying and the bell keeps quiet; once the time is long past, it reads as Failed again.
 */
export function retryPending(
  at: string | null | undefined,
  now = new Date(),
): boolean {
  return !!at && Date.parse(at) > now.getTime() - RETRY_GRACE_MS;
}

/**
 * Which timestamp a balance display should lead with: a balance row is only written when the
 * amount changes, so a bank account synced hours ago with an unmoved balance would otherwise
 * show a stale-looking `captured_at` from days back - which reads exactly like "hasn't synced
 * since". Say when it was last *confirmed* instead; a manual balance genuinely is set when the
 * household says so, so `captured_at` stays right for that case regardless of whether the
 * account also happens to carry a (non-authoritative) `last_synced_at`.
 */
export function balanceDisplayedAt(
  account: Pick<Account, "kind" | "last_synced_at">,
  balance: { captured_at: string },
): string {
  return account.kind === "manual"
    ? balance.captured_at
    : (account.last_synced_at ?? balance.captured_at);
}

export type ConsentState = {
  tone: "ok" | "warning" | "negative" | "neutral";
  daysLeft: number | null;
};

/**
 * Connection state leads with expiry rather than the word "Active": expiry is the only
 * guaranteed future breakage here, and it breaks silently.
 */
export function consentState(
  connection: Connection,
  now = new Date(),
): ConsentState {
  if (connection.status === "revoked")
    return { tone: "neutral", daysLeft: null };
  if (connection.status === "expired" || connection.status === "failed") {
    return { tone: "negative", daysLeft: null };
  }
  if (!connection.valid_until) return { tone: "ok", daysLeft: null };
  const daysLeft = Math.ceil(
    (new Date(connection.valid_until).getTime() - now.getTime()) /
      (24 * 3600 * 1000),
  );
  if (daysLeft <= 0) return { tone: "negative", daysLeft: 0 };
  return {
    tone: daysLeft <= EXPIRY_WARNING_DAYS ? "warning" : "ok",
    daysLeft,
  };
}

/**
 * The connections worth a card: a disconnected one whose accounts have all been deleted has
 * nothing left to show (its archived accounts live in the archived list). `accounts` are the
 * active ones.
 */
export function visibleConnections(
  connections: Connection[],
  accounts: Account[],
): Connection[] {
  return connections.filter(
    (c) =>
      !(
        c.status === "revoked" &&
        !accounts.some((a) => a.connection_id === c.id)
      ),
  );
}
