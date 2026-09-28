import { useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Badge } from "@/shared/ui/Badge";
import { Switch } from "@/shared/ui/Switch";
import { Button } from "@/shared/ui/Button";
import { formatDate, formatMoney, formatRelative } from "@/shared/format";
import { useLocale } from "@/features/household/useLocale";
import { syncTone } from "./status";
import type { Account } from "./useAccounts";
import type { SyncRowState } from "./useSyncTracking";

type Column = {
  key: string;
  header: string;
  render: (a: Account) => ReactNode;
};

/**
 * One column definition per row, shared by every `Table<Account>` in the tab
 * (`ConnectionGroup` and the trailing manual group): the account identity, its balance, its
 * sync status collapsed by `syncTone`, the "in totals" switch, and the row actions.
 */
export function useAccountColumns({
  onManage,
  onSyncNow,
  onToggleTotals,
  onRename,
  syncState,
}: {
  onManage: (account: Account) => void;
  onSyncNow: (account: Account) => void;
  onToggleTotals: (account: Account, included: boolean) => void;
  onRename: (account: Account, name: string) => void;
  /** The in-flight (or just-finished) "Sync now" run for this account, if any. */
  syncState: (account: Account) => SyncRowState | undefined;
}): Column[] {
  const { t, i18n } = useTranslation();
  const locale = useLocale();

  return [
    {
      key: "account",
      header: t("accounts.columns.account"),
      render: (a) => (
        <div>
          <NameCell account={a} onCommit={(name) => onRename(a, name)} />
          <div className="text-xs text-text-muted">
            {/* Two "Current account" rows at the same bank are otherwise indistinguishable. */}
            {a.iban_tail && <span>••••{a.iban_tail}</span>}
            {a.kind === "manual" && a.manual_kind && (
              <span>
                {a.iban_tail ? " · " : ""}
                {t(`accounts.manual.kind.${a.manual_kind}`, {
                  defaultValue: a.manual_kind,
                })}
              </span>
            )}
          </div>
        </div>
      ),
    },
    {
      key: "balance",
      header: t("accounts.columns.balance"),
      render: (a) => {
        if (!a.balance) {
          // Never "0.00" (a lie) and never a dash (reads as broken).
          return (
            <div className="text-right text-text-muted">
              {t("accounts.sync.waiting")}
            </div>
          );
        }
        // A balance row is only written when the amount changes, so a bank account synced
        // six hours ago with an unmoved balance would otherwise show a stale-looking
        // `captured_at` from days back — which reads exactly like "hasn't synced since". Say
        // when it was last *confirmed* instead; a manual balance genuinely is set when the
        // household says so, so `captured_at` stays right for that case.
        const displayedAt =
          a.kind === "manual"
            ? a.balance.captured_at
            : (a.last_synced_at ?? a.balance.captured_at);
        return (
          <div className="text-right tabular-nums">
            <div>
              {formatMoney(a.balance.amount, a.balance.currency, locale)}
            </div>
            <div className="text-xs text-text-muted">
              {/* A manual balance's type is always the literal "manual", which the status
                  cell already says; repeating it here would just be noise. */}
              {a.balance.balance_type !== "manual" && (
                <>
                  {a.balance.balance_type}
                  {" · "}
                </>
              )}
              <time
                dateTime={displayedAt}
                title={formatDate(displayedAt, locale)}
              >
                {formatRelative(displayedAt, i18n.language)}
              </time>
            </div>
          </div>
        );
      },
    },
    {
      key: "status",
      header: t("accounts.columns.status"),
      render: (a) => (
        <StatusCell
          account={a}
          locale={locale}
          uiLanguage={i18n.language}
          syncRow={syncState(a)}
        />
      ),
    },
    {
      key: "totals",
      header: t("accounts.columns.totals"),
      render: (a) => (
        <Switch
          hideLabel
          checked={a.include_in_totals}
          label={t("accounts.includeNamed", { name: a.display_name })}
          onChange={(next) => onToggleTotals(a, next)}
        />
      ),
    },
    {
      key: "actions",
      header: "",
      render: (a) => {
        const tone = syncTone(a);
        const rateLimited = tone === "warning";
        const polling = syncState(a)?.phase === "polling";
        return (
          <div className="flex justify-end gap-2">
            {a.kind !== "manual" && (
              <Button
                variant="ghost"
                aria-label={t("accounts.syncNamed", { name: a.display_name })}
                disabled={rateLimited || polling}
                loading={polling}
                // Retrying while rate-limited is exactly what makes it worse; say so on hover
                // even though the button itself already refuses the click.
                title={
                  rateLimited ? t("accounts.sync.rateLimitedHint") : undefined
                }
                onClick={() => onSyncNow(a)}
              >
                {t("accounts.syncNow")}
              </Button>
            )}
            <Button
              variant="ghost"
              aria-label={t("accounts.manageNamed", { name: a.display_name })}
              onClick={() => onManage(a)}
            >
              {t("accounts.manageButton")}
            </Button>
          </div>
        );
      },
    },
  ];
}

/**
 * The `<time>` placeholder consumed by `Trans`'s `components` prop: its own children are
 * discarded and replaced with whatever text matched inside the translation string's
 * `<time>...</time>` markup, so only `dateTime`/`title` need to be supplied here.
 */
function relativeTimeElement(iso: string, locale: string) {
  return <time dateTime={iso} title={formatDate(iso, locale)} />;
}

/**
 * The display name, editable in place: the same pattern as `CategoryEditor`'s `NameCell`
 * (commit on blur and on Enter, a transparent border that only shows on hover/focus), with
 * Escape added to revert the field without issuing a request - useful here specifically
 * because a mistyped account name is easy to reach for and easy to want to undo.
 */
function NameCell({
  account,
  onCommit,
}: {
  account: Account;
  onCommit: (name: string) => void;
}) {
  const { t } = useTranslation();
  const [v, setV] = useState(account.display_name);

  function commit() {
    const trimmed = v.trim();
    // Never commit an empty name: silently reverting is safer than a blank row in the list.
    if (trimmed && trimmed !== account.display_name) onCommit(trimmed);
  }

  return (
    <input
      aria-label={t("accounts.renameNamed", { name: account.display_name })}
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          setV(account.display_name);
        }
      }}
      className="w-full max-w-xs rounded border border-transparent bg-transparent px-2 py-1 outline-none hover:border-text-muted/30 focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
    />
  );
}

function StatusCell({
  account,
  locale,
  uiLanguage,
  syncRow,
}: {
  account: Account;
  locale: string;
  /** `i18n.language`: relative-time phrases are interface words, not formatting, so they
   * follow the UI language rather than the household's locale (dates/money still do). */
  uiLanguage: string;
  /** The in-flight (or just-finished) "Sync now" run for this row, if any; takes over the
   * cell while it applies, ahead of the usual tone-based rendering below. */
  syncRow: SyncRowState | undefined;
}) {
  const { t } = useTranslation();

  if (account.kind === "manual") {
    // A manual account has no sync run to report; it reports when its balance was last set
    // by hand instead, and never a badge, since nothing here is a bank's doing.
    if (!account.balance) {
      return (
        <span className="text-text-muted">
          {t("accounts.sync.manualNoBalance")}
        </span>
      );
    }
    return (
      <span className="text-text-muted">
        <Trans
          i18nKey="accounts.sync.manual"
          values={{
            relative: formatRelative(account.balance.captured_at, uiLanguage),
          }}
          components={{
            time: relativeTimeElement(account.balance.captured_at, locale),
          }}
        />
      </span>
    );
  }

  if (syncRow) {
    switch (syncRow.phase) {
      case "polling":
        return (
          <span className="text-text-muted">{t("accounts.sync.running")}</span>
        );
      case "timeout":
        return (
          <span className="text-text-muted">{t("accounts.sync.slow")}</span>
        );
      case "done":
        return (
          <span className="text-text-muted">
            {syncRow.created > 0
              ? t("accounts.sync.doneNew", { count: syncRow.created })
              : t("accounts.sync.doneNone")}
          </span>
        );
    }
  }

  const tone = syncTone(account);
  const relative = account.last_synced_at
    ? formatRelative(account.last_synced_at, uiLanguage)
    : "";

  switch (tone) {
    case "ok":
      // No badge: a column of green badges is noise, and noise hides the one that matters.
      return (
        <span className="text-text-muted">
          <Trans
            i18nKey="accounts.sync.ok"
            values={{ relative }}
            components={
              account.last_synced_at
                ? { time: relativeTimeElement(account.last_synced_at, locale) }
                : { time: <time /> }
            }
          />
        </span>
      );
    case "warning":
      return <Badge tone="warning">{t("accounts.sync.rateLimited")}</Badge>;
    case "negative":
      return (
        <div>
          <Badge tone="negative">{t("accounts.sync.failed")}</Badge>
          {account.last_synced_at && (
            <div className="mt-1 text-xs text-text-muted">
              <Trans
                i18nKey="accounts.sync.staleSince"
                values={{ relative }}
                components={{
                  time: relativeTimeElement(account.last_synced_at, locale),
                }}
              />
            </div>
          )}
          {account.last_sync_error && (
            <details className="mt-1">
              <summary className="cursor-pointer text-xs text-text-muted">
                {t("accounts.sync.details")}
              </summary>
              <pre className="mt-1 overflow-x-auto text-xs text-text-muted">
                {account.last_sync_error}
              </pre>
            </details>
          )}
        </div>
      );
    case "paused":
      // The fix (Reconnect) lives on the connection header, once, not on every row.
      return (
        <span className="text-text-muted">{t("accounts.sync.paused")}</span>
      );
    case "waiting":
    default:
      return (
        <span className="text-text-muted">
          {t("accounts.sync.waitingStatus")}
        </span>
      );
  }
}
