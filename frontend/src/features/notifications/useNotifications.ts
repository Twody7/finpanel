import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import {
  consentState,
  retryPending,
  syncTone,
} from "@/features/accounts/status";
import { useAccounts, useConnections } from "@/features/accounts/useAccounts";
import { backupStaleTitle, useBackupStatus } from "@/features/backup/useBackup";
import {
  driveProblemKey,
  fixedInIntegrations,
} from "@/features/gdrive/messages";
import { useHousehold } from "@/features/household/useHousehold";
import { formatRelative } from "@/shared/format";

/** `info`: nothing is wrong, but something the household chose is worth a look (a bank
 *  disconnected on purpose whose accounts are still listed). */
export type NotificationTone = "critical" | "warning" | "info" | "setup";

export type Notification = {
  /** type:entity:stage - a dismissal lasts until the state behind it changes stage. */
  key: string;
  tone: NotificationTone;
  title: string;
  body: string;
  /** Where the fix happens. */
  to: string;
  /** The page's search params there (`?replaceKey=<id>`), set through the router, never by
   *  hand in `to`. */
  search?: Record<string, string>;
  /** Critical ones clear only when fixed: the household's figures are wrong until then. */
  dismissable: boolean;
};

const ACCOUNTS = "/admin/accounts";
const BACKUPS = "/admin/backups";
const INTEGRATIONS = "/admin/integrations";
// Wizard steps that can be finished later, and where in Admin that happens.
const RESUMABLE = [
  { step: "household", to: "/admin" },
  { step: "integrations", to: "/admin/integrations" },
  { step: "categories", to: "/admin/categories" },
] as const;

/* ---- dismissals: per browser, in localStorage, pruned to what is still live ---- */

const KEY = "finpanel.notifications.dismissed.v1";
const listeners = new Set<() => void>();
let cache: { raw: string | null; parsed: Record<string, string> } = {
  raw: null,
  parsed: {},
};

function readDismissed(): Record<string, string> {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    /* storage unavailable */
  }
  if (raw !== cache.raw) {
    try {
      cache = { raw, parsed: raw ? JSON.parse(raw) : {} };
    } catch {
      cache = { raw, parsed: {} };
    }
  }
  return cache.parsed;
}

function writeDismissed(next: Record<string, string>) {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage unavailable: dismissals last until reload */
  }
  listeners.forEach((l) => l());
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

/**
 * Everything the household should know about but is not looking at: bank access lapsing or
 * lapsed, a bank disconnected with its accounts still listed, accounts that stopped syncing, automatic backups failing or overdue, setup steps
 * left for later. Derived from live state on every render, one entry per bank, account,
 * backup problem or step.
 */
export function useNotifications() {
  const { t, i18n } = useTranslation();
  const accountsData = useAccounts().data;
  const connectionsData = useConnections().data;
  const household = useHousehold();
  const progressData = household.data?.setup_progress;
  // A failed load raises nothing here: the Backups tab reports its own fetch errors.
  const backupData = useBackupStatus().data;
  const dismissed = useSyncExternalStore(
    subscribe,
    readDismissed,
    (): Record<string, string> => ({}),
  );

  const all = useMemo<Notification[]>(() => {
    const accounts = accountsData ?? [];
    const connections = connectionsData ?? [];
    const progress = progressData ?? {};
    const out: Notification[] = [];
    for (const c of connections) {
      const state = consentState(c);
      const bank = c.aspsp_name;
      if (c.status === "revoked") {
        // Disconnected on purpose: nothing to fix, so a reminder dismissed once for good. Only
        // while it still has active accounts (a reconnect retires the old connection after
        // moving them; Kraken has no bank connection, Ruling 102).
        if (accounts.some((a) => a.connection_id === c.id && !a.archived_at)) {
          out.push({
            key: `disconnected:${c.id}`,
            tone: "info",
            title: t("notifications.disconnected.title", { bank }),
            body: t("notifications.disconnected.body"),
            to: ACCOUNTS,
            dismissable: true,
          });
        }
        continue;
      }
      if (state.tone === "negative") {
        out.push({
          key: `consent:${c.id}:expired`,
          tone: "critical",
          title: t("notifications.consentExpired.title", { bank }),
          body: t("notifications.consentExpired.body"),
          to: ACCOUNTS,
          dismissable: false,
        });
      } else if (state.tone === "warning" && state.daysLeft != null) {
        // A dismissed "expires in 9 days" comes back once it is down to 3.
        const stage = state.daysLeft <= 3 ? "3d" : "14d";
        out.push({
          key: `consent:${c.id}:${stage}`,
          tone: "warning",
          title: t("notifications.consentExpiring.title", {
            bank,
            count: state.daysLeft,
          }),
          body: t("notifications.consentExpiring.body"),
          to: ACCOUNTS,
          dismissable: true,
        });
      }
    }
    for (const a of accounts) {
      if (a.archived_at) continue;
      const tone = syncTone(a);
      if (a.kind === "exchange") {
        // Kraken (Ruling 102): its key is fixed with Replace key on Integrations' Kraken card,
        // not on a bank connection; a sync that hit a problem is a warning naming it, pointing
        // to the Sync on the account's row (Accounts); a disconnected one (`revoked`, tone
        // `disconnected`) raises nothing, nor does one finpanel is trying again on its own
        // (`sync_retry_at`: its row says when).
        if (tone === "paused") {
          out.push({
            key: `kraken:${a.id}:key:${a.last_synced_at ?? ""}`,
            tone: "critical",
            title: t("notifications.krakenKey.title", {
              account: a.display_name,
            }),
            body: t("notifications.krakenKey.body"),
            to: INTEGRATIONS,
            search: { replaceKey: a.id },
            dismissable: false,
          });
        } else if (tone === "negative" && !retryPending(a.sync_retry_at)) {
          out.push({
            key: `kraken:${a.id}:incomplete:${a.last_synced_at ?? ""}`,
            tone: "warning",
            title: t("notifications.krakenIncomplete.title", {
              account: a.display_name,
            }),
            body: a.last_sync_error
              ? t("notifications.krakenIncomplete.bodyWith", {
                  error: a.last_sync_error,
                })
              : t("notifications.krakenIncomplete.body"),
            to: ACCOUNTS,
            dismissable: true,
          });
        }
        continue;
      }
      if (tone !== "negative" && tone !== "paused") continue;
      out.push({
        key: `sync:${a.id}:${a.last_sync_status ?? ""}:${a.last_synced_at ?? ""}`,
        tone: "critical",
        title: a.last_synced_at
          ? t("notifications.syncStale.title", {
              account: a.display_name,
              relative: formatRelative(a.last_synced_at, i18n.language),
            })
          : t("notifications.syncNever.title", { account: a.display_name }),
        body: t("notifications.syncStale.body"),
        to: ACCOUNTS,
        dismissable: false,
      });
    }
    if (!household.isPending) {
      for (const r of RESUMABLE) {
        if (progress[r.step as keyof typeof progress] !== "skipped") continue;
        out.push({
          key: `setup:${r.step}`,
          tone: "setup",
          title: t("notifications.setup.title", {
            step: t(`setup.steps.${r.step}`),
          }),
          body: t("notifications.setup.body"),
          to: r.to,
          dismissable: true,
        });
      }
      if (accounts.length === 0) {
        out.push({
          key: "setup:accounts",
          tone: "setup",
          title: t("notifications.noAccounts.title"),
          body: t("notifications.noAccounts.body"),
          to: ACCOUNTS,
          dismissable: true,
        });
      }
    }
    // The server sends an alert only while a schedule is on, and at most one of the two.
    if (backupData?.alert === "failed") {
      out.push({
        // Not dismissable: it clears when a backup succeeds or the schedule is set to Off.
        key: `backup:failed:${backupData.last_run?.finished_at ?? ""}`,
        tone: "critical",
        title: t("notifications.backupFailed.title"),
        body: t("notifications.backupFailed.body"),
        to: BACKUPS,
        dismissable: false,
      });
    } else if (backupData?.alert === "stale") {
      out.push({
        // Dismissed until the next success changes the key.
        key: `backup:stale:${backupData.last_success?.finished_at ?? "never"}`,
        tone: "warning",
        title: backupStaleTitle(t, backupData, i18n.language),
        body: t("notifications.backupStale.body"),
        to: BACKUPS,
        dismissable: true,
      });
    }
    // After a restore whose key finpanel must be restarted with: nothing runs in the
    // background until then, and only the Backups tab said so.
    if (backupData?.paused) {
      out.push({
        key: "backup:paused",
        tone: "critical",
        title: t("notifications.backupPaused.title"),
        body: t("notifications.backupPaused.body"),
        to: BACKUPS,
        // It clears when finpanel restarts with the restored key.
        dismissable: false,
      });
    }
    // Google Drive: only what waits for the person, or means a backup never got there. A
    // retry under way, or old backups not deleted, fix themselves (the Backups tab shows them).
    const drive = backupData?.drive;
    if (drive?.connected && drive.error) {
      const problem = drive.error;
      const upload = drive.error_during !== "cleanup";
      const down =
        fixedInIntegrations(problem) || (problem === "quota_full" && upload);
      const missed = (problem === "gave_up" || problem === "error") && upload;
      if (down || missed) {
        out.push({
          // A dismissed "didn't reach Drive" comes back with the next failure (a new time).
          key: `drive:${problem}:${drive.error_at ?? ""}`,
          tone: down ? "critical" : "warning",
          title: t(
            down
              ? "notifications.driveDown.title"
              : "notifications.driveMissed.title",
          ),
          body: t(driveProblemKey(problem)),
          to: fixedInIntegrations(problem) ? INTEGRATIONS : BACKUPS,
          // Critical ones stay until fixed, like a failed automatic backup.
          dismissable: !down,
        });
      }
    }
    // Most urgent first.
    const rank = { critical: 0, warning: 1, info: 2, setup: 3 };
    return out.sort((a, b) => rank[a.tone] - rank[b.tone]);
  }, [
    connectionsData,
    accountsData,
    household.isPending,
    progressData,
    backupData,
    t,
    i18n.language,
  ]);

  const live = all.filter((n) => !(n.dismissable && dismissed[n.key]));

  const dismiss = useCallback(
    (keys: string[]) => {
      const now = new Date().toISOString();
      const liveKeys = new Set(all.map((n) => n.key));
      // Drop dismissals whose notification no longer exists, so the store never grows.
      const next = Object.fromEntries(
        Object.entries(readDismissed()).filter(([k]) => liveKeys.has(k)),
      );
      for (const k of keys) next[k] = now;
      writeDismissed(next);
    },
    [all],
  );

  return {
    notifications: live,
    critical: live.filter((n) => n.tone === "critical"),
    dismiss: (key: string) => dismiss([key]),
    dismissAll: () =>
      dismiss(live.filter((n) => n.dismissable).map((n) => n.key)),
  };
}
