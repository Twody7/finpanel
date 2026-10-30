import type { TFunction } from "i18next";
import type { Account } from "./useAccounts";

/** How one account's run ended, as far as the toast is concerned. `exchange` marks a Kraken
 * account's: it has no transactions, and its problems are Kraken's, never the bank's. */
export type SyncResult =
  | { kind: "done"; name: string; created: number; exchange?: boolean }
  // The bank's (or Kraken's) answer for this account (`metadata.failures[].status`).
  | { kind: "failed"; name: string; status: string; exchange?: boolean }
  // The run itself failed (the job raised, or a restart cut it off).
  | { kind: "crashed"; name: string; error: string }
  // The sync could not run at all (Enable Banking not set up).
  | { kind: "problem"; name: string; detail: string }
  | { kind: "slow"; name: string }
  // Nothing to report: the account went away (deleted, disconnected) before its run.
  | { kind: "quiet"; name: string };

export type SkippedAccount = { name: string; reason: string };

/** Why Sync all can't run at all, or null when it can: what the banks wait for (`bank`), and
 * whether a Kraken key waits to be replaced (`replaceKey`). Only asked when there is at least
 * one account that could ever sync (`syncableAccounts`). */
export type SyncAllBlock = {
  bank: "reconnect" | "rateLimited" | "mixed" | null;
  replaceKey: boolean;
} | null;

const isBank = (a: Account) =>
  a.kind === "bank" &&
  !a.archived_at &&
  a.connection_status != null &&
  a.connection_status !== "revoked";

/** The bank accounts a sync is about: not manual, not archived, not disconnected. Home's
 * freshness line reads these. */
export function syncableBanks(accounts: Account[]): Account[] {
  return accounts.filter(isBank);
}

/** The accounts Sync all is about: the banks' (`syncableBanks`), and the Kraken accounts
 * holding a key, refused or not (a refused one waits for Replace key, and says so). */
export function syncableAccounts(accounts: Account[]): Account[] {
  return accounts.filter(
    (a) =>
      isBank(a) ||
      (a.kind === "exchange" &&
        !a.archived_at &&
        (a.connection_status === "active" || a.connection_status === "failed")),
  );
}

/** How many banks (connections) the accounts sit behind. */
export function bankCount(accounts: Account[]): number {
  return new Set(accounts.map((a) => a.connection_id)).size;
}

export const waitsForReconnect = (a: Account) =>
  a.kind === "bank" && a.connection_status !== "active";
/** A Kraken key Kraken refused: the server skips it until it is replaced (Ruling 105). */
export const waitsForKey = (a: Account) =>
  a.kind === "exchange" && a.connection_status === "failed";
const rateLimited = (a: Account) =>
  a.kind === "bank" &&
  !waitsForReconnect(a) &&
  a.last_sync_status === "rate_limited";

/** The bank accounts waiting for a reconnect, the ones a bank is limiting, and the Kraken
 * accounts waiting for a new key. */
export function waitingAccounts(accounts: Account[]) {
  const all = syncableAccounts(accounts);
  return {
    reconnect: all.filter(waitsForReconnect),
    rateLimited: all.filter(rateLimited),
    replaceKey: all.filter(waitsForKey),
  };
}

/** The same test the server makes (`sync_all_targets`, `external_sync`): a bank with an
 * active consent and no rate limit it last reported, or a Kraken key it hasn't refused (a
 * rate limit there is retried). */
export function syncAllBlock(accounts: Account[]): SyncAllBlock {
  const all = syncableAccounts(accounts);
  if (
    all.some(
      (a) =>
        (a.kind === "exchange" && !waitsForKey(a)) ||
        (a.kind === "bank" && !waitsForReconnect(a) && !rateLimited(a)),
    )
  )
    return null;
  const reconnect = all.some(waitsForReconnect);
  const limited = all.some(rateLimited);
  return {
    bank:
      reconnect && limited
        ? "mixed"
        : reconnect
          ? "reconnect"
          : limited
            ? "rateLimited"
            : null,
    replaceKey: all.some(waitsForKey),
  };
}

function names(list: { name: string }[], language: string): string {
  return listNames(
    list.map((x) => x.name),
    language,
  );
}

/** "A, B and C", in the interface language. */
export function listNames(all: string[], language: string): string {
  try {
    return new Intl.ListFormat(language, { type: "conjunction" }).format(all);
  } catch {
    return all.join(", ");
  }
}

/** "Text." for a detail that may or may not end its own sentence. */
function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * The one toast a Sync all ends with: what synced, then each problem with the account it
 * concerns and the next step. An error toast (it stays until closed) when anything failed,
 * information when accounts were only left waiting, success otherwise.
 */
export function summarise(
  results: SyncResult[],
  skipped: SkippedAccount[],
  t: TFunction,
  language: string,
): { kind: "success" | "error" | "info"; message: string } {
  const parts: string[] = [];
  const done = results.filter(
    (r): r is Extract<SyncResult, { kind: "done" }> => r.kind === "done",
  );
  if (done.length > 0) {
    const created = done.reduce((n, r) => n + r.created, 0);
    const synced = t("accounts.syncAll.synced", { count: done.length });
    // Transactions are a bank's: with only Kraken synced, "nothing new" would say nothing.
    parts.push(
      done.some((r) => !r.exchange)
        ? `${synced} · ${
            created > 0
              ? t("accounts.syncAll.new", { count: created })
              : t("accounts.syncAll.noneNew")
          }.`
        : `${synced}.`,
    );
  }

  const failed = results.filter(
    (r): r is Extract<SyncResult, { kind: "failed" }> => r.kind === "failed",
  );
  const bankFailed = failed.filter((r) => !r.exchange);
  const krakenFailed = failed.filter((r) => r.exchange);
  const byStatus = (
    list: Extract<SyncResult, { kind: "failed" }>[],
    statuses: string[],
  ) => list.filter((r) => statuses.includes(r.status));
  const known = ["rate_limited", "consent_expired", "credentials"];
  const krakenKnown = ["rate_limited", "credentials"];
  // A key Kraken refused, whether a run just found it or Sync all left it waiting: one fix.
  const krakenKey = [
    ...byStatus(krakenFailed, ["credentials"]),
    ...skipped.filter((s) => s.reason === "replace_key"),
  ];
  const groups: [string, { name: string }[]][] = [
    [
      "accounts.syncAll.failed",
      bankFailed.filter((r) => !known.includes(r.status)),
    ],
    ["accounts.syncAll.rateLimited", byStatus(bankFailed, ["rate_limited"])],
    [
      "accounts.syncAll.consentExpired",
      byStatus(bankFailed, ["consent_expired"]),
    ],
    ["accounts.syncAll.credentials", byStatus(bankFailed, ["credentials"])],
    [
      "accounts.syncAll.krakenFailed",
      krakenFailed.filter((r) => !krakenKnown.includes(r.status)),
    ],
    [
      "accounts.syncAll.krakenLimited",
      byStatus(krakenFailed, ["rate_limited"]),
    ],
    ["accounts.syncAll.krakenKey", krakenKey],
  ];
  for (const [key, group] of groups) {
    if (group.length > 0)
      parts.push(
        t(key, { count: group.length, names: names(group, language) }),
      );
  }

  for (const r of results) {
    if (r.kind === "crashed")
      parts.push(
        t("accounts.syncAll.crashed", { names: r.name, error: r.error }),
      );
  }
  // Every run says the same thing when Enable Banking isn't set up: say it once.
  const problem = results.find(
    (r): r is Extract<SyncResult, { kind: "problem" }> => r.kind === "problem",
  );
  if (problem)
    parts.push(
      // "Nothing synced" only when that is true: another run may have synced.
      done.length > 0
        ? t("accounts.syncAll.notConfiguredSome", {
            names: names(
              results.filter((r) => r.kind === "problem"),
              language,
            ),
            detail: sentence(problem.detail),
          })
        : t("accounts.syncAll.notConfigured", {
            detail: sentence(problem.detail),
          }),
    );

  const slow = results.filter((r) => r.kind === "slow");
  if (slow.length > 0)
    parts.push(t("accounts.syncAll.slow", { names: names(slow, language) }));

  for (const reason of ["rate_limited", "reconnect"]) {
    const group = skipped.filter((s) => s.reason === reason);
    if (group.length > 0)
      parts.push(
        t(
          reason === "rate_limited"
            ? "accounts.syncAll.skippedRateLimited"
            : "accounts.syncAll.skippedReconnect",
          { names: names(group, language) },
        ),
      );
  }

  // Every account went away before its run (deleted, disconnected): nothing synced, nothing
  // failed, and the toast still says so rather than stay blank.
  if (parts.length === 0) parts.push(t("accounts.syncAll.nothing"));

  const failing =
    failed.length > 0 || results.some((r) => r.kind === "crashed") || !!problem;
  const waiting = slow.length > 0 || skipped.length > 0;
  return {
    kind: failing ? "error" : waiting ? "info" : "success",
    message: parts.join(" "),
  };
}
