import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { useNavigateFn } from "@/app/navigate";
import { useLocale } from "@/features/household/useLocale";
import { formatMoney, formatRelative } from "@/shared/format";
import {
  syncTone,
  consentState,
  EXPIRY_WARNING_DAYS,
} from "@/features/accounts/status";
import {
  useAccounts,
  useConnections,
  type Account,
} from "@/features/accounts/useAccounts";

const ACCOUNTS_ROUTE = "/admin/accounts";

/**
 * Adds decimal-string amounts without ever going through a JS float: `Numeric(18,4)` can
 * carry more precision than `Number` holds exactly, so each amount is scaled to an integer
 * count of ten-thousandths and summed as a bigint before being rendered back to a string.
 */
function addMoney(amounts: string[]): string {
  let total = 0n;
  for (const amount of amounts) {
    const negative = amount.startsWith("-");
    const unsigned = negative ? amount.slice(1) : amount;
    const [whole, frac = ""] = unsigned.split(".");
    const scaled =
      BigInt(whole || "0") * 10000n + BigInt((frac + "0000").slice(0, 4));
    total += negative ? -scaled : scaled;
  }
  const negative = total < 0n;
  const abs = negative ? -total : total;
  return `${negative ? "-" : ""}${abs / 10000n}.${(abs % 10000n).toString().padStart(4, "0")}`;
}

type CurrencyTotal = { currency: string; total: string; count: number };

/** One entry per currency with at least one balance counted in totals. */
function totalsByCurrency(accounts: Account[]): CurrencyTotal[] {
  const included = accounts.filter((a) => a.include_in_totals && a.balance);
  const currencies = [...new Set(included.map((a) => a.currency))].sort();
  return currencies.map((currency) => {
    const group = included.filter((a) => a.currency === currency);
    return {
      currency,
      total: addMoney(group.map((a) => a.balance!.amount)),
      count: group.length,
    };
  });
}

/**
 * Home's balances summary: one total per currency (never a combined figure finpanel cannot
 * back up), every account that makes up those totals, and the two things that quietly break
 * a household's numbers over time — a failed sync and an expiring bank consent. Read-only:
 * fixing any of that happens in Admin -> Accounts, not here.
 */
export function BalancesCard() {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const navigate = useNavigateFn();
  const accountsQuery = useAccounts();
  const connectionsQuery = useConnections();

  // Neither query has resolved yet on first paint; render nothing rather than flash an
  // empty state that a moment later turns into a full list.
  if (accountsQuery.isPending || connectionsQuery.isPending) return null;

  const accounts = accountsQuery.data ?? [];
  const connections = connectionsQuery.data ?? [];

  // Computed ahead of the empty-account return: a connection can be days from expiring
  // before it has ever synced a single account, and that is exactly when the warning is
  // most useful — a household with no accounts yet still has a connection to lose.
  //
  // Read from `status` rather than `daysLeft` alone: `consentState` returns `daysLeft: null`
  // once a connection is actually `expired`, so a check that only looked at `daysLeft` would
  // stop warning at the exact moment the warning became true.
  const hasExpiredConnection = connections.some((c) => c.status === "expired");
  const expiringDays = connections
    .map((c) => consentState(c).daysLeft)
    .filter(
      (days): days is number => days != null && days <= EXPIRY_WARNING_DAYS,
    )
    .sort((a, b) => a - b)[0];
  const consentWarning = hasExpiredConnection
    ? t("home.balances.consentExpired")
    : expiringDays != null
      ? t("home.balances.consentExpiring", { count: expiringDays })
      : null;

  if (accounts.length === 0) {
    return (
      <div className="flex flex-col gap-3">
        <EmptyState
          title={t("home.balances.empty.title")}
          body={t("home.balances.empty.body")}
          action={
            <Button onClick={() => navigate({ to: ACCOUNTS_ROUTE })}>
              {t("home.balances.empty.action")}
            </Button>
          }
        />
        {consentWarning != null && (
          <a
            href={ACCOUNTS_ROUTE}
            className="text-xs text-text-muted underline"
          >
            {consentWarning}
          </a>
        )}
      </div>
    );
  }

  const totals = totalsByCurrency(accounts);
  // `totals[0]` below is only ever read once this holds, so its length is known then even
  // though TypeScript can't narrow an array access that way.
  const only = totals.length === 1 ? totals[0] : null;

  const staleAccounts = accounts.filter((a) => {
    const tone = syncTone(a);
    return tone === "negative" || tone === "paused";
  });
  const staleRelative = staleAccounts
    .map((a) => a.last_synced_at)
    .filter((ts): ts is string => ts != null)
    .sort()[0];

  return (
    <div className="rounded-lg bg-surface-muted p-4">
      <h2 className="text-sm font-semibold">{t("home.balances.title")}</h2>

      {/* `data-testid` rather than relying on the rendered text alone: a currency with a
          single contributing account totals to the exact figure its own row below already
          shows, so tests need to scope which of the two identical strings they mean. */}
      <div className="mt-2 flex flex-col gap-1" data-testid="currency-totals">
        {/* When there is exactly one currency, a total that is just one account's own
            balance restates the row below it, so it is left out here. With more than one
            currency, every total renders regardless of how many accounts made it up: each
            one is "a total per currency", not only the totals with more than one account
            behind them. */}
        {only
          ? only.count > 1 && (
              <div className="text-right text-lg font-semibold tabular-nums">
                {formatMoney(only.total, only.currency, locale)}
              </div>
            )
          : totals.map((group) => (
              <div
                key={group.currency}
                aria-label={t("home.balances.currencyTotal", {
                  currency: group.currency,
                })}
                className="flex items-baseline justify-between gap-4"
              >
                <span className="text-xs text-text-muted">
                  {group.currency}
                </span>
                <span className="text-right text-lg font-semibold tabular-nums">
                  {formatMoney(group.total, group.currency, locale)}
                </span>
              </div>
            ))}
        {/* A permanent note about a problem the household does not have is noise, so it
            only appears once there is more than one currency to not add up. */}
        {totals.length > 1 && (
          <p className="text-xs text-text-muted">
            {t("home.balances.noConversion")}
          </p>
        )}
      </div>

      <ul className="mt-4 flex flex-col gap-3" data-testid="account-rows">
        {accounts.map((a) => (
          <li key={a.id} className="flex items-start justify-between gap-4">
            <div>
              <div className="text-sm">{a.display_name}</div>
              <div className="text-xs text-text-muted">
                {a.aspsp_name}
                {a.iban_tail && <span> · ••••{a.iban_tail}</span>}
              </div>
              {/* Hiding this row would make the total look broken instead of correct. */}
              {!a.include_in_totals && (
                <div className="text-xs text-text-muted">
                  {t("home.balances.notInTotals")}
                </div>
              )}
            </div>
            <div className="text-right">
              {a.balance ? (
                <>
                  {/* The only per-currency framing above the list is the (sometimes
                      suppressed) total header, so each row must say its own currency
                      rather than leave a bare, ambiguous symbol. */}
                  <div className="flex items-baseline justify-end gap-1">
                    <span className="text-xs text-text-muted">
                      {a.balance.currency}
                    </span>
                    <span className="tabular-nums">
                      {formatMoney(
                        a.balance.amount,
                        a.balance.currency,
                        locale,
                      )}
                    </span>
                  </div>
                  <div className="text-xs text-text-muted">
                    {/* A balance row is only written when the amount changes, so a bank
                        account synced hours ago with an unmoved balance would otherwise
                        show a stale-looking `captured_at` from days back — read as "hasn't
                        synced" when it isn't. Say when it was last *confirmed* instead; a
                        manual balance genuinely is set when the household says so. */}
                    {formatRelative(
                      a.kind === "manual"
                        ? a.balance.captured_at
                        : (a.last_synced_at ?? a.balance.captured_at),
                      i18n.language,
                    )}
                  </div>
                </>
              ) : (
                <div className="text-xs text-text-muted">
                  {t("accounts.sync.waiting")}
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>

      {(staleAccounts.length > 0 || consentWarning != null) && (
        <div className="mt-4 flex flex-col gap-1 text-xs">
          {/* A failure that only appears in an admin tab goes unnoticed for months. */}
          {staleAccounts.length > 0 && (
            <a href={ACCOUNTS_ROUTE} className="text-text-muted underline">
              {t("home.balances.stale", {
                count: staleAccounts.length,
                relative: staleRelative
                  ? formatRelative(staleRelative, i18n.language)
                  : "",
              })}
            </a>
          )}
          {consentWarning != null && (
            <a href={ACCOUNTS_ROUTE} className="text-text-muted underline">
              {consentWarning}
            </a>
          )}
        </div>
      )}
    </div>
  );
}
