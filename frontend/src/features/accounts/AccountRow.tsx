import { useId, useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import {
  CheckCircle2,
  ChevronUp,
  Info,
  Layers,
  PiggyBank,
  RefreshCw,
  Settings2,
} from "lucide-react";
import { Badge } from "@/shared/ui/Badge";
import { Button, Spinner } from "@/shared/ui/Button";
import { IconButton } from "@/shared/ui/IconButton";
import { sign } from "@/shared/decimal";
import { formatDate, formatMoney, formatRelative } from "@/shared/format";
import { Sensitive, SensitiveFigure } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import { useLocale } from "@/features/household/useLocale";
import { useActiveChildren, useChildName } from "@/features/children/api";
import {
  useAccountInvestments,
  useAccountWorth,
  useInvestmentsPageOn,
} from "@/features/investments/api";
import { useTrackerName } from "@/features/trackers/api";
import { useAccountRoles } from "@/features/plan/api";
import { AppLink } from "@/app/AppLink";
import { linkSentence } from "@/shared/linkSentence";
import { clockTime } from "@/features/investments/units";
import { bankName, isRenamed } from "./names";
import { retryPending, syncTone } from "./status";
import { isWallet, useAccounts, type Account } from "./useAccounts";
import type { SyncRowState } from "./useSyncTracking";

export type AccountRowHandlers = {
  onManage: (account: Account) => void;
  /** The in-flight (or just-finished) Sync all run for this account, if any. */
  syncState: (account: Account) => SyncRowState | undefined;
  /** Sync this one account: offered on a row whose sync failed (see `canSyncAgain`). */
  onSync?: (account: Account) => void;
  /** Whether that account's Sync is still asking the server for its run. */
  syncStarting?: (account: Account) => boolean;
};

/** An account whose last sync failed while its link still works: one it is worth asking
 * again now. A bank that rate-limited it waits for the automatic sync, and one behind an ended
 * consent has Reconnect on its bank's card. Kraken's limit passes in minutes, so a Kraken row
 * offers Sync after one too; a refused key has Replace key on the Kraken card instead. */
export function canSyncAgain(a: Account): boolean {
  if (a.archived_at || a.connection_status !== "active") return false;
  if (a.kind === "bank") return syncTone(a) === "negative";
  if (a.kind === "exchange")
    return (
      a.last_sync_status === "error" || a.last_sync_status === "rate_limited"
    );
  return false;
}

/**
 * A group's accounts as a divided list that is still a table to assistive tech (and to the
 * end-to-end suite, which finds an account by its row): real `table`/`row`/`cell` roles on
 * a grid of divs, with the column headers kept for screen readers only.
 *
 * One DOM at every width; only CSS changes, through container queries on the table's own
 * width (the card's), so focus, an open error and a running spinner survive a layout switch:
 * - below 70rem: identity on the left and the balance on the right, then status and actions;
 * - from 70rem: one line per account, its columns lined up across the card's rows (subgrid).
 * Cells run account, balance, status, actions in the DOM and on screen, so each control
 * follows what it acts on.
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
    t("accounts.columns.actions"),
  ];
  return (
    <div
      role="table"
      aria-label={label}
      className="border-t border-border [container-type:inline-size]"
    >
      <div role="rowgroup" className="sr-only">
        <div role="row">
          {headers.map((h) => (
            <span key={h} role="columnheader">
              {h}
            </span>
          ))}
        </div>
      </div>
      {/* From 70rem: identity, badges, balance, status, actions. The badges' track takes the
          slack; status has a fixed width so a sync starting or finishing never moves the
          columns. */}
      <div
        role="rowgroup"
        className="divide-y divide-border [@container(min-width:70rem)]:grid [@container(min-width:70rem)]:grid-cols-[minmax(12rem,28rem)_minmax(min-content,1fr)_auto_15rem_auto] [@container(min-width:70rem)]:gap-x-4"
      >
        {accounts.map((a) => (
          <AccountRow key={a.id} account={a} {...handlers} />
        ))}
      </div>
    </div>
  );
}

// Below 70rem: identity on the left, the balance on the right; then status and actions.
// From 70rem: one line, on the table's columns. Every cell holds its content on a 32px line,
// and the row aligns cells to the top, so whatever grows (a wrapped message, an open error)
// grows downward without moving its neighbours.
const ROW_GRID =
  "grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-2 px-4 py-3 [grid-template-areas:'id_bal'_'status_actions'] sm:px-5 [@container(min-width:70rem)]:col-span-full [@container(min-width:70rem)]:grid-cols-subgrid [@container(min-width:70rem)]:py-2.5 [@container(min-width:70rem)]:[grid-template-areas:none]";

// Each cell's place in the stacked layouts; on one line they take the table's columns in order.
const CELL =
  "flex min-h-8 items-center [@container(min-width:70rem)]:[grid-area:auto]";

function AccountRow({
  account: a,
  onManage,
  syncState,
  onSync,
  syncStarting,
}: { account: Account } & AccountRowHandlers) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const syncRow = syncState(a);
  // Absent while the plan's settings load or fail: the account's dialog says why.
  const role = useAccountRoles().get(a.id)?.role;
  const trackerName = useTrackerName(a.tracker_id);
  // Whose it is, while children are on: a child's account lives on their page.
  const children = useActiveChildren();
  const owner = a.owner_child_id
    ? children.find((c) => c.id === a.owner_child_id)?.name
    : undefined;
  const renamed = isRenamed(a);
  const bankNameText = renamed
    ? t("accounts.bankName", { name: bankName(a) })
    : null;

  return (
    <div
      role="row"
      className={`${ROW_GRID} transition-colors hover:bg-surface-subtle/40`}
    >
      {/* Stacked, the name takes its own line and the rest wraps under it. On one line the
          cell spans two columns: the identity, whose bank's name gives way first, then the
          name, and the badges, which never do. */}
      <div
        role="cell"
        className="flex min-h-8 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-muted [grid-area:id] [@container(min-width:70rem)]:grid [@container(min-width:70rem)]:grid-cols-subgrid [@container(min-width:70rem)]:gap-x-4 [@container(min-width:70rem)]:[grid-area:auto/auto/auto/span_2]"
      >
        <div className="contents [@container(min-width:70rem)]:flex [@container(min-width:70rem)]:min-w-0 [@container(min-width:70rem)]:max-w-[28rem] [@container(min-width:70rem)]:items-baseline [@container(min-width:70rem)]:gap-2">
          {/* Renamed in the account's settings (the button at the end of the row). */}
          <span
            title={a.display_name}
            className="min-w-0 basis-full truncate text-sm font-medium text-text [@container(min-width:70rem)]:shrink [@container(min-width:70rem)]:basis-auto"
          >
            {a.display_name}
          </span>
          {/* A renamed account still says what the bank calls it: its statements and app
              use that name. */}
          {bankNameText && (
            <span
              title={bankNameText}
              className="min-w-0 [@container(min-width:70rem)]:max-w-fit [@container(min-width:70rem)]:grow [@container(min-width:70rem)]:basis-0 [@container(min-width:70rem)]:truncate"
            >
              {bankNameText}
            </span>
          )}
          {/* Two "Current account" rows at the same bank are otherwise indistinguishable,
              so this is never cut. */}
          {a.iban_tail && (
            <span className="shrink-0 whitespace-nowrap">
              {renamed ? "· " : ""}••••{a.iban_tail}
            </span>
          )}
          {/* Stacked, it may wrap: beside a balance with a "Holds …" line under it, a long
              kind ("Cash on a crypto exchange") would otherwise run into that line. */}
          {a.kind === "manual" && a.manual_kind && (
            <span className="min-w-0 [@container(min-width:70rem)]:shrink-0 [@container(min-width:70rem)]:whitespace-nowrap">
              {a.iban_tail ? "· " : ""}
              {t(`accounts.manual.kind.${a.manual_kind}`, {
                defaultValue: a.manual_kind,
              })}
            </span>
          )}
        </div>
        <div className="contents [@container(min-width:70rem)]:flex [@container(min-width:70rem)]:flex-wrap [@container(min-width:70rem)]:items-center [@container(min-width:70rem)]:gap-1.5 [@container(min-width:70rem)]:justify-self-start">
          {/* Who it belongs to, what the account is, then what it is left out of. No badge
              for the household or "Not in the routine": on every other account it would be
              noise. */}
          {owner && (
            <Badge icon={<PiggyBank aria-hidden="true" className="h-3 w-3" />}>
              <span className="sr-only">{t("accounts.owner.srPrefix")}</span>
              {owner}
            </Badge>
          )}
          {/* A tracker's account says where its entries go; "Not in Expenses" would be half
              true once the tracker counts a side in Expenses. */}
          {trackerName && (
            <Badge icon={<Layers aria-hidden="true" className="h-3 w-3" />}>
              <span className="sr-only">{t("accounts.tracker.srPrefix")}</span>
              {trackerName}
            </Badge>
          )}
          {role && (
            <Badge>
              <span className="sr-only">{t("accounts.role.srPrefix")}</span>
              {t(`admin.plan.accounts.roles.${role}`)}
            </Badge>
          )}
          {/* An exchange account or a crypto wallet has no entries: Expenses never concerns
              it. */}
          {!a.in_expenses &&
            !a.tracker_id &&
            a.kind !== "exchange" &&
            !isWallet(a) && <Badge>{t("accounts.notInExpenses")}</Badge>}
        </div>
      </div>

      <div role="cell" className={`${CELL} justify-self-end [grid-area:bal]`}>
        <BalanceCell account={a} locale={locale} />
      </div>

      {/* The one place the row says how fresh it is. A badge replacing a line of text (or
          the other way round) as a sync starts and finishes never moves the row. */}
      <div role="cell" className={`${CELL} min-w-0 [grid-area:status]`}>
        <StatusCell
          account={a}
          locale={locale}
          uiLanguage={i18n.language}
          syncRow={syncRow}
        />
      </div>

      {/* The account's settings, the control every row has, keeps the outer slot. Syncing is
          the page's Sync all; a row whose sync failed also offers Sync for itself, before it. */}
      <div
        role="cell"
        className={`${CELL} justify-end justify-self-end gap-2 [grid-area:actions]`}
      >
        {onSync && canSyncAgain(a) && (
          <Button
            size="sm"
            variant="secondary"
            icon={<RefreshCw aria-hidden="true" className="h-4 w-4" />}
            loading={!!syncStarting?.(a) || syncRow?.phase === "polling"}
            aria-label={t("accounts.syncOneNamed", { name: a.display_name })}
            onClick={() => onSync(a)}
          >
            {t("accounts.syncOne")}
          </Button>
        )}
        {/* Bordered and as tall as the card's Reconnect and Disconnect: borderless, it read
            as smaller than the buttons around it. */}
        <IconButton
          size="sm"
          variant="secondary"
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
}: {
  account: Account;
  locale: string;
}) {
  const { t } = useTranslation();
  // The ISO code only earns its place once currencies mix: with one currency the symbol is
  // unambiguous and "EUR 2,480.15 €" just says it twice. (A cached query, no extra fetch.) A
  // crypto wallet's stored currency is never shown, so it never makes them mix.
  const accounts = useAccounts().data ?? [];
  const mixed =
    new Set(accounts.filter((x) => !isWallet(x)).map((x) => x.currency)).size >
    1;
  const investments = useAccountInvestments(a.owner_child_id);
  // A wallet never shows a balance, even if a row somehow existed: its coins' worth is its
  // figure.
  if (isWallet(a)) return <WalletWorth account={a} locale={locale} />;
  const held = investments?.value(a.id);
  // The account's full worth: its cash, then what it holds in investments. The last line of
  // the column, visible at every width; cells align to the top, so it grows downward only.
  const holds =
    investments && held && sign(held) > 0 ? (
      <span className="whitespace-nowrap text-xs text-text-muted">
        <Trans
          i18nKey="accounts.investments"
          values={{
            amount: formatMoney(held, investments.currency, locale),
          }}
          components={{ amount: <Sensitive>{null}</Sensitive> }}
        />
      </span>
    ) : null;
  if (!a.balance) {
    // Never "0.00" (a lie) and never a dash (reads as broken). Kraken, once it has synced or
    // while its key waits to be replaced, isn't waiting for a first sync: it has no cash.
    const noCash =
      a.kind === "exchange" &&
      (a.last_synced_at !== null || a.connection_status === "failed");
    return (
      <div className="flex flex-col items-end gap-0.5 text-right">
        <span className="text-sm text-text-muted">
          {t(noCash ? "accounts.kraken.noCash" : "accounts.sync.waiting")}
        </span>
        {holds}
      </div>
    );
  }
  // A manual balance's type is always the literal "manual", which the status already says;
  // an exchange's cash is what it reported, with no bank code to explain. No time here
  // either: the status says when the balance was last confirmed, once.
  const type =
    a.balance.balance_type === "manual" || a.kind === "exchange"
      ? null
      : balanceType(a.balance.balance_type, t);
  return (
    <div className="flex flex-col items-end gap-0.5 text-right">
      {/* With mixed currencies each row says its own rather than leave a bare symbol to
          guess at. */}
      <span
        title={type?.title}
        className="flex items-baseline gap-1.5 whitespace-nowrap"
      >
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
      {/* Under the amount on a stacked row; on one line it is left to the tooltip and to
          screen readers. */}
      {type && (
        <span
          title={type.title}
          className="whitespace-nowrap text-xs text-text-muted [@container(min-width:70rem)]:sr-only"
        >
          {type.known ? (
            type.title
          ) : (
            <>
              <span aria-hidden="true">{a.balance.balance_type}</span>
              <span className="sr-only">{type.title}</span>
            </>
          )}
        </span>
      )}
      {holds}
    </div>
  );
}

/**
 * A crypto wallet's figure: what its coins are worth in Investments (the overview's currency,
 * never the account's stored one), read like the column's other figures while the words say
 * it isn't cash. Nothing while Investments is off: the status beside it says why. On one line
 * (the table) it is a sentence; stacked, the figure sits over a caption as a bank balance does,
 * so the column stays narrow beside the status line. The other version is display:none, so
 * screen readers hear one.
 */
function WalletWorth({
  account: a,
  locale,
}: {
  account: Account;
  locale: string;
}) {
  const { t } = useTranslation();
  const { status, investments } = useAccountWorth(a.owner_child_id);
  if (status === "off") return null;
  if (status === "loading") return <Skeleton className="h-4 w-32" />;
  if (status === "error")
    return (
      <span className="max-w-[9rem] text-right text-sm text-text-muted [@container(min-width:70rem)]:max-w-none">
        {t("accounts.wallet.worthError")}
      </span>
    );
  const held = investments?.value(a.id);
  if (!investments || !held || sign(held) <= 0) {
    // Coins no price has reached are worth nothing in the figures, yet held: never "No coins".
    if (!investments?.unpriced(a.id))
      return (
        <span className="whitespace-nowrap text-sm text-text-muted">
          {t("accounts.wallet.empty")}
        </span>
      );
    return (
      <>
        <span
          className={`${STACKED_ONLY} whitespace-nowrap text-sm text-text-muted`}
        >
          {t("accounts.wallet.unpricedShort")}
        </span>
        <span
          className={`${TABLE_ONLY} whitespace-nowrap text-sm text-text-muted`}
        >
          {t("accounts.wallet.unpriced")}
        </span>
      </>
    );
  }
  const amount = formatMoney(held, investments.currency, locale);
  return (
    <>
      <span className={`${STACKED_ONLY} flex-col items-end gap-0.5 text-right`}>
        <span className="whitespace-nowrap text-sm text-text">
          <SensitiveFigure>{amount}</SensitiveFigure>
        </span>
        <span className="whitespace-nowrap text-xs text-text-muted">
          {t("accounts.wallet.caption")}
        </span>
      </span>
      <span className={`${TABLE_ONLY} whitespace-nowrap text-sm text-text`}>
        <Trans
          i18nKey="accounts.investments"
          values={{ amount }}
          components={{ amount: <SensitiveFigure /> }}
        />
      </span>
    </>
  );
}

// A wallet's figure has a stacked version and a one-line one; each shows at its own width.
const STACKED_ONLY = "flex [@container(min-width:70rem)]:hidden";
const TABLE_ONLY = "hidden [@container(min-width:70rem)]:inline";

// Banks report ISO 20022 balance codes (CLBD, ITAV...). Say what they mean in words; an
// unrecognised code is shown as sent rather than guessed at, and says that is what it is.
const BOOKED = ["CLBD", "ITBD", "OPBD", "PRCD"];
const AVAILABLE = ["CLAV", "ITAV", "OPAV", "FWAV"];
function balanceType(
  code: string,
  t: (key: string, options?: Record<string, string>) => string,
): { known: boolean; title: string } {
  if (BOOKED.includes(code))
    return { known: true, title: t("accounts.balanceType.booked") };
  if (AVAILABLE.includes(code))
    return { known: true, title: t("accounts.balanceType.available") };
  if (code === "XPCD")
    return { known: true, title: t("accounts.balanceType.expected") };
  return { known: false, title: t("accounts.balanceType.asSent", { code }) };
}

/**
 * The `<time>` placeholder consumed by `Trans`'s `components` prop: its own children are
 * discarded and replaced with whatever text matched inside the translation string's
 * `<time>...</time>` markup, so only `dateTime`/`title` need to be supplied here.
 */
function relativeTimeElement(iso: string, locale: string) {
  return <time dateTime={iso} title={formatDate(iso, locale)} />;
}

/** "Last synced 3 days ago", beside a badge that says why the row is not current. */
function LastSynced({
  at,
  locale,
  uiLanguage,
}: {
  at: string | null;
  locale: string;
  uiLanguage: string;
}) {
  if (!at) return null;
  return (
    <span className="text-xs text-text-muted">
      <Trans
        i18nKey="accounts.sync.lastSynced"
        values={{ relative: formatRelative(at, uiLanguage) }}
        components={{ time: relativeTimeElement(at, locale) }}
      />
    </span>
  );
}

const BADGE_LINE = "flex flex-wrap items-center gap-x-2 gap-y-1";

/**
 * Where a crypto wallet's coins are recorded: Investments, or the child's own page for a
 * wallet in their name. No "updated" time: nothing about it is set here. While Investments is
 * off, where it is turned on: Menu entries, on Admin → General.
 */
function WalletStatus({ account }: { account: Account }) {
  const { t } = useTranslation();
  const on = useInvestmentsPageOn();
  const child = useChildName(account.owner_child_id);
  if (!on)
    return (
      <span className="text-xs text-text-muted">
        {linkSentence(t("accounts.wallet.statusOff"), (label) => (
          <AppLink to="/admin/general" className="link">
            {label}
          </AppLink>
        ))}
      </span>
    );
  if (account.owner_child_id) {
    // Never "'s page": a placeholder while the name is read, then plain words if the child
    // isn't listed (children turned off, say), with no link to a page that won't show.
    if (child.pending) return <Skeleton className="h-3 w-40" />;
    if (!child.name)
      return (
        <span className="text-xs text-text-muted">
          {t("accounts.wallet.statusChildUnknown")}
        </span>
      );
  }
  return (
    <span className="text-xs text-text-muted">
      {linkSentence(
        account.owner_child_id
          ? t("accounts.wallet.statusChild", { name: child.name })
          : t("accounts.wallet.status"),
        (label) => (
          <AppLink
            to={
              account.owner_child_id
                ? `/children/${account.owner_child_id}`
                : "/investments"
            }
            className="link"
          >
            {label}
          </AppLink>
        ),
      )}
    </span>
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
  /** The in-flight (or just-finished) Sync all run for this row, if any; takes over the
   * line while it applies, ahead of the usual tone-based rendering below. */
  syncRow: SyncRowState | undefined;
}) {
  const { t } = useTranslation();

  if (isWallet(account)) return <WalletStatus account={account} />;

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
      <span className={BADGE_LINE}>
        <Badge>{t("accounts.connection.disconnected")}</Badge>
        <LastSynced
          at={account.last_synced_at}
          locale={locale}
          uiLanguage={uiLanguage}
        />
      </span>
    );
  }

  // A Kraken key Kraken refused: its card's alert says so, with the fix. The row says only
  // when it last synced, which stays true until a new key syncs it (Ruling 105: nothing runs
  // meanwhile).
  if (
    account.kind === "exchange" &&
    account.connection_status === "failed" &&
    !syncRow
  ) {
    return account.last_synced_at ? (
      <LastSynced
        at={account.last_synced_at}
        locale={locale}
        uiLanguage={uiLanguage}
      />
    ) : (
      <span className="text-xs text-text-muted">
        {t("accounts.sync.waitingStatus")}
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
      // Both stay until the page is left, and the balance no longer says its age: each
      // keeps the last sync's time beside the message.
      case "timeout":
        return (
          <span className={`${BADGE_LINE} text-xs text-text-muted`}>
            <span>{t("accounts.sync.slow")}</span>
            <LastSynced
              at={account.last_synced_at}
              locale={locale}
              uiLanguage={uiLanguage}
            />
          </span>
        );
      case "problem":
        // The sync could not run at all: say why, and where it is fixed.
        return (
          <span className={`${BADGE_LINE} text-xs text-warning`}>
            {t("accounts.sync.problem", { detail: syncRow.detail })}
            <AppLink to="/admin/integrations" className="link">
              {t("accounts.sync.openIntegrations")}
            </AppLink>
            <LastSynced
              at={account.last_synced_at}
              locale={locale}
              uiLanguage={uiLanguage}
            />
          </span>
        );
      case "done":
        // An exchange has no transactions: "nothing new" would say something it never has.
        if (account.kind === "exchange")
          return (
            <span className="text-xs font-medium text-text">
              {t("accounts.sync.doneExchange")}
            </span>
          );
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
      // The balance no longer says its age, so a row that is not current says it here.
      return (
        <span className={BADGE_LINE}>
          <Badge tone="warning">{t("accounts.sync.rateLimited")}</Badge>
          <LastSynced
            at={account.last_synced_at}
            locale={locale}
            uiLanguage={uiLanguage}
          />
        </span>
      );
    case "negative":
      // Kraken didn't answer and finpanel tries again on its own: say when, not "Failed".
      if (
        account.kind === "exchange" &&
        account.sync_retry_at &&
        retryPending(account.sync_retry_at)
      )
        return (
          <FailedStatus
            account={account}
            keepTogether
            badge={<Badge tone="warning">{t("accounts.sync.retrying")}</Badge>}
            line={
              <Trans
                i18nKey="accounts.sync.nextTry"
                values={{
                  time: clockTime(new Date(account.sync_retry_at), locale),
                }}
                components={{
                  time: relativeTimeElement(account.sync_retry_at, locale),
                }}
              />
            }
          />
        );
      return (
        <FailedStatus
          account={account}
          badge={<Badge tone="danger">{t("accounts.sync.failed")}</Badge>}
          line={
            account.last_synced_at && (
              <Trans
                i18nKey="accounts.sync.staleSince"
                values={{ relative }}
                components={{
                  time: relativeTimeElement(account.last_synced_at, locale),
                }}
              />
            )
          }
        />
      );
    case "paused":
      // The fix (Reconnect) lives on the connection header, once, not on every row.
      return (
        <span className={BADGE_LINE}>
          <Badge>{t("accounts.sync.paused")}</Badge>
          <LastSynced
            at={account.last_synced_at}
            locale={locale}
            uiLanguage={uiLanguage}
          />
        </span>
      );
    case "waiting":
    default:
      return <Badge>{t("accounts.sync.waitingStatus")}</Badge>;
  }
}

/** The words after a status badge and the ⓘ: as they are, or as one unit that wraps whole. */
function AfterBadge({
  together,
  children,
}: {
  together: boolean;
  children: ReactNode;
}) {
  if (!together) return <>{children}</>;
  return (
    <span className="inline-flex items-center gap-x-2 whitespace-nowrap">
      {children}
    </span>
  );
}

/**
 * "Failed · Stale since …" (or, while Kraken is tried again, "Retrying · Next try at …") and
 * an icon button that opens the error below, inside the cell, so opening it grows the row
 * downward and never moves the cells beside it.
 */
function FailedStatus({
  account,
  badge,
  line,
  keepTogether = false,
}: {
  account: Account;
  badge: ReactNode;
  /** The muted words beside the badge, if any. */
  line: ReactNode;
  /** The words and the ⓘ wrap as one unit, under the badge, never the ⓘ alone ("Next try at
   * 05:45 ⓘ" on a phone). */
  keepTogether?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const errorId = useId();
  // Named per account, like the Settings button at the end of the row.
  const label = t("accounts.sync.details", { name: account.display_name });
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className={BADGE_LINE}>
        {badge}
        <AfterBadge together={keepTogether}>
          {line && <span className="text-xs text-text-muted">{line}</span>}
          {account.last_sync_error && (
            <IconButton
              size="sm"
              label={label}
              // Open looks different from closed: the info mark becomes a "fold away" chevron.
              icon={
                open ? (
                  <ChevronUp aria-hidden="true" className="h-4 w-4" />
                ) : (
                  <Info aria-hidden="true" className="h-4 w-4" />
                )
              }
              aria-expanded={open}
              aria-controls={open ? errorId : undefined}
              onClick={() => setOpen((o) => !o)}
            />
          )}
        </AfterBadge>
      </div>
      {open && account.last_sync_error && (
        // A scroller the keyboard can reach, named for what it holds.
        <pre
          id={errorId}
          role="group"
          aria-label={label}
          tabIndex={0}
          className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-mono text-xs text-text-muted"
        >
          {account.last_sync_error}
        </pre>
      )}
    </div>
  );
}
