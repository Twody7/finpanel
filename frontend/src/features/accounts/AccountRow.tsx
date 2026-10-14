import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { CheckCircle2, RefreshCw, Settings2 } from "lucide-react";
import { Badge } from "@/shared/ui/Badge";
import { Switch } from "@/shared/ui/Switch";
import { Button, Spinner } from "@/shared/ui/Button";
import { IconButton } from "@/shared/ui/IconButton";
import { sign } from "@/shared/decimal";
import { formatDate, formatMoney, formatRelative } from "@/shared/format";
import { Sensitive } from "@/shared/ui/Sensitive";
import { useLocale } from "@/features/household/useLocale";
import { useAccountRoles } from "@/features/plan/api";
import { AppLink } from "@/app/AppLink";
import { balanceDisplayedAt, syncTone } from "./status";
import { useAccounts, type Account } from "./useAccounts";
import type { SyncRowState } from "./useSyncTracking";

export type AccountRowHandlers = {
  onManage: (account: Account) => void;
  onSyncNow: (account: Account) => void;
  onToggleTotals: (account: Account, included: boolean) => void;
  onRename: (account: Account, name: string) => void;
  /** The in-flight (or just-finished) "Sync now" run for this account, if any. */
  syncState: (account: Account) => SyncRowState | undefined;
  /** Set when the connection cannot sync at all (expired consent): the id of the text that
   *  says why, which the disabled Sync now points at. */
  syncBlockedBy?: string;
};

/**
 * A group's accounts as a divided list that is still a table to assistive tech (and to the
 * end-to-end suite, which finds an account by its row): real `table`/`row`/`cell` roles on
 * a grid of divs, with the column headers kept for screen readers only. Visually each row
 * is two lines rather than five columns, so nothing scrolls sideways inside its card on a
 * phone, and the bank's name is said once, on the group's header, not on every row.
 */
export function AccountRows({
  label,
  accounts,
  handlers,
}: {
  /** Names the table: the bank, or the manual group's title. */
  label: string;
  accounts: Account[];
  handlers: AccountRowHandlers;
}) {
  const { t } = useTranslation();
  const headers = [
    t("accounts.columns.account"),
    t("accounts.columns.balance"),
    t("accounts.columns.status"),
    t("accounts.columns.totals"),
    t("accounts.columns.actions"),
  ];
  return (
    <div role="table" aria-label={label} className="border-t border-border">
      <div role="rowgroup" className="sr-only">
        <div role="row">
          {headers.map((h) => (
            <span key={h} role="columnheader">
              {h}
            </span>
          ))}
        </div>
      </div>
      <div role="rowgroup" className="divide-y divide-border">
        {accounts.map((a) => (
          <AccountRow key={a.id} account={a} {...handlers} />
        ))}
      </div>
    </div>
  );
}

// Below lg: identity and balance, then the status line, then the switch and the actions.
// From lg: identity and balance, then status, switch and actions on one line. Cells are
// direct children of the row in column order, so the table reads the same either way.
const ROW_GRID =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 [grid-template-areas:'id_bal'_'status_status'_'totals_actions'] lg:grid-cols-[minmax(0,1fr)_auto_auto] lg:[grid-template-areas:'id_id_bal'_'status_totals_actions']";

function AccountRow({
  account: a,
  onManage,
  onSyncNow,
  onToggleTotals,
  onRename,
  syncState,
  syncBlockedBy,
}: { account: Account } & AccountRowHandlers) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const syncRow = syncState(a);
  // Absent while the plan's settings load or fail: the account's dialog says why.
  const role = useAccountRoles().get(a.id)?.role;
  const rateLimited = syncTone(a) === "warning";
  const polling = syncRow?.phase === "polling";

  return (
    <div
      role="row"
      className={`${ROW_GRID} px-4 py-3 transition-colors hover:bg-surface-subtle/40 sm:px-5`}
    >
      <div
        role="cell"
        className="flex min-w-0 flex-col gap-0.5 self-start [grid-area:id]"
      >
        <NameCell account={a} onCommit={(name) => onRename(a, name)} />
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-muted">
          {/* Two "Current account" rows at the same bank are otherwise indistinguishable. */}
          {a.iban_tail && <span>••••{a.iban_tail}</span>}
          {a.kind === "manual" && a.manual_kind && (
            <span>
              {a.iban_tail ? "· " : ""}
              {t(`accounts.manual.kind.${a.manual_kind}`, {
                defaultValue: a.manual_kind,
              })}
            </span>
          )}
          {/* What the account is, then what it is left out of. No badge for "Not in the
              routine": on every unassigned account it would be noise. */}
          {role && (
            <Badge>
              <span className="sr-only">{t("accounts.role.srPrefix")}</span>
              {t(`admin.plan.accounts.roles.${role}`)}
            </Badge>
          )}
          {/* Not the same as "Not in totals": that is balances, this is Expenses. */}
          {!a.in_expenses && <Badge>{t("accounts.notInExpenses")}</Badge>}
          {/* Said in words as well as by the switch: scanning a list for what the totals
              leave out should not mean reading every switch. */}
          {!a.include_in_totals && <Badge>{t("accounts.notInTotals")}</Badge>}
        </div>
      </div>

      <div role="cell" className="self-start justify-self-end [grid-area:bal]">
        <BalanceCell account={a} locale={locale} uiLanguage={i18n.language} />
      </div>

      {/* As tall as the buttons beside it, so a badge replacing a line of text (or the other
          way round) as a sync starts and finishes never moves the row. */}
      <div
        role="cell"
        className="flex min-h-8 min-w-0 items-center [grid-area:status]"
      >
        <StatusCell
          account={a}
          locale={locale}
          uiLanguage={i18n.language}
          syncRow={syncRow}
        />
      </div>

      <div role="cell" className="[grid-area:totals]">
        {/* A <label> around the switch makes the words clickable too; the switch keeps its
            own per-account accessible name, which outranks the label's text. */}
        <label className="flex w-fit cursor-pointer items-center gap-2 text-xs text-text-muted">
          <Switch
            hideLabel
            checked={a.include_in_totals}
            label={t("accounts.includeNamed", { name: a.display_name })}
            onChange={(next) => onToggleTotals(a, next)}
          />
          <span aria-hidden="true">{t("accounts.columns.totals")}</span>
        </label>
      </div>

      <div
        role="cell"
        className="flex items-center justify-end gap-2 [grid-area:actions]"
      >
        {a.kind !== "manual" && a.connection_status !== "revoked" && (
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw aria-hidden="true" className="h-4 w-4" />}
            aria-label={t("accounts.syncNamed", { name: a.display_name })}
            disabled={rateLimited || polling || !!syncBlockedBy}
            aria-describedby={syncBlockedBy}
            loading={polling}
            // Retrying while rate-limited is exactly what makes it worse; say so on hover
            // even though the button itself already refuses the click.
            title={rateLimited ? t("accounts.sync.rateLimitedHint") : undefined}
            onClick={() => onSyncNow(a)}
          >
            {t("accounts.syncNow")}
          </Button>
        )}
        <IconButton
          size="sm"
          label={t("accounts.manageNamed", { name: a.display_name })}
          icon={<Settings2 aria-hidden="true" className="h-4 w-4" />}
          onClick={() => onManage(a)}
        />
      </div>
    </div>
  );
}

function BalanceCell({
  account: a,
  locale,
  uiLanguage,
}: {
  account: Account;
  locale: string;
  uiLanguage: string;
}) {
  const { t } = useTranslation();
  // The ISO code only earns its place once currencies mix: with one currency the symbol is
  // unambiguous and "EUR 2,480.15 €" just says it twice. (A cached query, no extra fetch.)
  const accounts = useAccounts().data ?? [];
  const mixed = new Set(accounts.map((x) => x.currency)).size > 1;
  if (!a.balance) {
    // Never "0.00" (a lie) and never a dash (reads as broken).
    return (
      <div className="pt-1.5 text-right text-sm text-text-muted">
        {t("accounts.sync.waiting")}
      </div>
    );
  }
  const displayedAt = balanceDisplayedAt(a, a.balance);
  return (
    <div className="flex flex-col items-end gap-0.5 pt-1 text-right">
      {/* With mixed currencies each row says its own rather than leave a bare symbol to
          guess at. */}
      <span className="flex items-baseline gap-1.5">
        {mixed && (
          <span className="text-xs text-text-muted">{a.balance.currency}</span>
        )}
        {/* An overdrawn balance reads red as well as by its minus sign; "Hide amounts"
            blurs the figure, never the row. */}
        <span
          className={`text-sm font-semibold tabular-nums ${
            sign(a.balance.amount) < 0 ? "text-danger" : ""
          }`}
        >
          <Sensitive>
            {formatMoney(a.balance.amount, a.balance.currency, locale)}
          </Sensitive>
        </span>
      </span>
      <span className="text-xs text-text-muted">
        {/* A manual balance's type is always the literal "manual", which the status line
            already says; repeating it here would just be noise. */}
        {a.balance.balance_type !== "manual" && (
          <>
            {balanceTypeLabel(a.balance.balance_type, t)}
            {" · "}
          </>
        )}
        <time dateTime={displayedAt} title={formatDate(displayedAt, locale)}>
          {formatRelative(displayedAt, uiLanguage)}
        </time>
      </span>
    </div>
  );
}

// Banks report ISO 20022 balance codes (CLBD, ITAV...). Say what they mean in words; an
// unrecognised code is shown as sent rather than guessed at.
const BOOKED = ["CLBD", "ITBD", "OPBD", "PRCD"];
const AVAILABLE = ["CLAV", "ITAV", "OPAV", "FWAV"];
function balanceTypeLabel(code: string, t: (key: string) => string) {
  if (BOOKED.includes(code)) return t("accounts.balanceType.booked");
  if (AVAILABLE.includes(code)) return t("accounts.balanceType.available");
  if (code === "XPCD") return t("accounts.balanceType.expected");
  return code;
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
      // Reads as plain text until pointed at or focused, then becomes the shared control
      // (outline, primary border on focus). The negative margin keeps the text itself flush
      // with the line of metadata below it.
      className="-ml-2 min-h-8 w-full max-w-xs rounded-md border border-transparent bg-transparent px-2 text-sm font-medium text-text transition-colors hover:border-input focus-visible:border-primary focus-visible:bg-surface"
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
   * line while it applies, ahead of the usual tone-based rendering below. */
  syncRow: SyncRowState | undefined;
}) {
  const { t } = useTranslation();

  if (account.kind === "manual") {
    // A manual account has no sync run to report; it reports when its balance was last set
    // by hand instead, and never a badge, since nothing here is a bank's doing.
    if (!account.balance) {
      return (
        <span className="text-xs text-text-muted">
          {t("accounts.sync.manualNoBalance")}
        </span>
      );
    }
    return (
      <span className="text-xs text-text-muted">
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

  if (account.connection_status === "revoked") {
    // The connection is gone, so "Synced 3 days ago" with a tick would be a lie: say so, and
    // when it last was true. (The same neutral badge as the per-row "Paused".)
    return (
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Badge>{t("accounts.connection.disconnected")}</Badge>
        {account.last_synced_at && (
          <span className="text-xs text-text-muted">
            <Trans
              i18nKey="accounts.sync.lastSynced"
              values={{
                relative: formatRelative(account.last_synced_at, uiLanguage),
              }}
              components={{
                time: relativeTimeElement(account.last_synced_at, locale),
              }}
            />
          </span>
        )}
      </span>
    );
  }

  if (syncRow) {
    switch (syncRow.phase) {
      case "polling":
        // Alive but calm: a slow spinner inside a quiet badge, the same height as the line
        // of text it replaces.
        return (
          <Badge tone="info" icon={<Spinner className="h-3 w-3" />}>
            {t("accounts.sync.running")}
          </Badge>
        );
      case "timeout":
        return (
          <span className="text-xs text-text-muted">
            {t("accounts.sync.slow")}
          </span>
        );
      case "problem":
        // The sync could not run at all: say why, and where it is fixed.
        return (
          <span className="flex flex-wrap items-center gap-x-2 text-xs text-warning">
            {t("accounts.sync.problem", { detail: syncRow.detail })}
            <AppLink to="/admin/integrations" className="link">
              {t("accounts.sync.openIntegrations")}
            </AppLink>
          </span>
        );
      case "done":
        return (
          <span className="text-xs font-medium text-text">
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
      // A small tick says "fine" without competing with the rows that are not.
      return (
        <span className="flex items-center gap-1.5 text-xs text-text-muted">
          <CheckCircle2
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 text-success"
          />
          <span>
            <Trans
              i18nKey="accounts.sync.ok"
              values={{ relative }}
              components={
                account.last_synced_at
                  ? {
                      time: relativeTimeElement(account.last_synced_at, locale),
                    }
                  : { time: <time /> }
              }
            />
          </span>
        </span>
      );
    case "warning":
      return <Badge tone="warning">{t("accounts.sync.rateLimited")}</Badge>;
    case "negative":
      return (
        <div className="flex min-w-0 flex-col gap-1 py-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="danger">{t("accounts.sync.failed")}</Badge>
            {account.last_synced_at && (
              <span className="text-xs text-text-muted">
                <Trans
                  i18nKey="accounts.sync.staleSince"
                  values={{ relative }}
                  components={{
                    time: relativeTimeElement(account.last_synced_at, locale),
                  }}
                />
              </span>
            )}
          </div>
          {account.last_sync_error && (
            <details>
              <summary className="w-fit cursor-pointer text-xs text-text-muted">
                {t("accounts.sync.details")}
              </summary>
              <pre className="mt-1 max-w-full overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs text-text-muted">
                {account.last_sync_error}
              </pre>
            </details>
          )}
        </div>
      );
    case "paused":
      // The fix (Reconnect) lives on the connection header, once, not on every row.
      return <Badge>{t("accounts.sync.paused")}</Badge>;
    case "waiting":
    default:
      return <Badge>{t("accounts.sync.waitingStatus")}</Badge>;
  }
}
