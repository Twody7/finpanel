import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/shared/ui/Badge";
import { Switch } from "@/shared/ui/Switch";
import { Button } from "@/shared/ui/Button";
import { formatDate, formatMoney, formatRelative } from "@/shared/format";
import { useLocale } from "@/features/household/useLocale";
import { syncTone } from "./status";
import type { Account } from "./useAccounts";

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
}: {
  onManage: (account: Account) => void;
  onSyncNow: (account: Account) => void;
  onToggleTotals: (account: Account, included: boolean) => void;
}): Column[] {
  const { t } = useTranslation();
  const locale = useLocale();

  return [
    {
      key: "account",
      header: t("accounts.columns.account"),
      render: (a) => (
        <div>
          <div>{a.display_name}</div>
          <div className="text-xs text-text-muted">
            {/* Two "Current account" rows at the same bank are otherwise indistinguishable. */}
            {a.iban_tail && <span>••••{a.iban_tail}</span>}
            {/* Rendered as the raw kind code, not a humanized label: the per-account dialog
                (Task 16) owns the manual-kind picker and its labels; a display name and a
                title-cased label can coincide, and this column exists to disambiguate, not
                to duplicate the name above it. */}
            {a.kind === "manual" && a.manual_kind && (
              <span>
                {a.iban_tail ? " · " : ""}
                {a.manual_kind}
              </span>
            )}
          </div>
        </div>
      ),
    },
    {
      key: "balance",
      header: t("accounts.columns.balance"),
      render: (a) =>
        a.balance ? (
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
                dateTime={a.balance.captured_at}
                title={formatDate(a.balance.captured_at, locale)}
              >
                {formatRelative(a.balance.captured_at, locale)}
              </time>
            </div>
          </div>
        ) : (
          // Never "0.00" (a lie) and never a dash (reads as broken).
          <div className="text-right text-text-muted">
            {t("accounts.sync.waiting")}
          </div>
        ),
    },
    {
      key: "status",
      header: t("accounts.columns.status"),
      render: (a) => <StatusCell account={a} locale={locale} />,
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
        return (
          <div className="flex justify-end gap-2">
            {a.kind !== "manual" && (
              <Button
                variant="ghost"
                aria-label={t("accounts.syncNamed", { name: a.display_name })}
                disabled={rateLimited}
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
              {t("accounts.manage")}
            </Button>
          </div>
        );
      },
    },
  ];
}

function StatusCell({ account, locale }: { account: Account; locale: string }) {
  const { t } = useTranslation();

  if (account.kind === "manual") {
    // A manual account has no sync run to report; it reports when its balance was last set
    // by hand instead, and never a badge, since nothing here is a bank's doing.
    return (
      <span className="text-text-muted">
        {account.balance
          ? t("accounts.sync.manual", {
              relative: formatRelative(account.balance.captured_at, locale),
            })
          : t("accounts.sync.manualNoBalance")}
      </span>
    );
  }

  const tone = syncTone(account);
  const relative = account.last_synced_at
    ? formatRelative(account.last_synced_at, locale)
    : "";

  switch (tone) {
    case "ok":
      // No badge: a column of green badges is noise, and noise hides the one that matters.
      return (
        <span className="text-text-muted">
          {t("accounts.sync.ok", { relative })}
        </span>
      );
    case "warning":
      return <Badge tone="warning">{t("accounts.sync.rateLimited")}</Badge>;
    case "negative":
      return (
        <div>
          <Badge tone="negative">{t("accounts.sync.failed")}</Badge>
          <div className="mt-1 text-xs text-text-muted">
            {t("accounts.sync.staleSince", { relative })}
          </div>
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
