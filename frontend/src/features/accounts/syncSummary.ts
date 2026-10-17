import type { TFunction } from "i18next";
import type { Account } from "./useAccounts";

/** How one account's run ended, as far as the toast is concerned. */
export type SyncResult =
  | { kind: "done"; name: string; created: number }
  // The bank's answer for this account (`metadata.failures[].status`).
  | { kind: "failed"; name: string; status: string }
  // The run itself failed (the job raised, or a restart cut it off).
  | { kind: "crashed"; name: string; error: string }
  // The sync could not run at all (Enable Banking not set up).
  | { kind: "problem"; name: string; detail: string }
  | { kind: "slow"; name: string }
  // Nothing to report: the account went away (deleted, disconnected) before its run.
  | { kind: "quiet"; name: string };

export type SkippedAccount = { name: string; reason: string };

/** Why Sync all can't run at all, or null when it can. Only asked when there is at least one
 * bank account that could ever sync (`syncableAccounts`). */
export type SyncAllBlock = "reconnect" | "rateLimited" | "mixed" | null;

/** The bank accounts Sync all is about: not manual, not archived, not disconnected. */
export function syncableAccounts(accounts: Account[]): Account[] {
  return accounts.filter(
    (a) =>
      a.kind === "bank" &&
      !a.archived_at &&
      a.connection_status != null &&
      a.connection_status !== "revoked",
  );
}

/** How many banks (connections) the accounts sit behind. */
export function bankCount(accounts: Account[]): number {
  return new Set(accounts.map((a) => a.connection_id)).size;
}

const waitsForReconnect = (a: Account) => a.connection_status !== "active";
const rateLimited = (a: Account) =>
  !waitsForReconnect(a) && a.last_sync_status === "rate_limited";

/** The bank accounts waiting for a reconnect, and the ones a bank is limiting. */
export function waitingAccounts(accounts: Account[]) {
  const bank = syncableAccounts(accounts);
  return {
    reconnect: bank.filter(waitsForReconnect),
    rateLimited: bank.filter(rateLimited),
  };
}

/** The same test the server makes (`sync_all_targets`): an active consent and no rate limit
 * the bank last reported. */
export function syncAllBlock(accounts: Account[]): SyncAllBlock {
  const bank = syncableAccounts(accounts);
  if (bank.some((a) => !waitsForReconnect(a) && !rateLimited(a))) return null;
  const reconnect = bank.some(waitsForReconnect);
  const limited = bank.some(rateLimited);
  if (reconnect && limited) return "mixed";
  return reconnect ? "reconnect" : "rateLimited";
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
    parts.push(
      `${t("accounts.syncAll.synced", { count: done.length })} · ${
        created > 0
          ? t("accounts.syncAll.new", { count: created })
          : t("accounts.syncAll.noneNew")
      }.`,
    );
  }

  const failed = results.filter(
    (r): r is Extract<SyncResult, { kind: "failed" }> => r.kind === "failed",
  );
  const byStatus = (statuses: string[]) =>
    failed.filter((r) => statuses.includes(r.status));
  const known = ["rate_limited", "consent_expired", "credentials"];
  const groups: [string, Extract<SyncResult, { kind: "failed" }>[]][] = [
    [
      "accounts.syncAll.failed",
      failed.filter((r) => !known.includes(r.status)),
    ],
    ["accounts.syncAll.rateLimited", byStatus(["rate_limited"])],
    ["accounts.syncAll.consentExpired", byStatus(["consent_expired"])],
    ["accounts.syncAll.credentials", byStatus(["credentials"])],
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
