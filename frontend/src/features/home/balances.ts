import { useTranslation } from "react-i18next";
import { sum } from "@/shared/decimal";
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

export const ACCOUNTS_ROUTE = "/admin/accounts";

export type CurrencyTotal = { currency: string; total: string; count: number };

/**
 * One entry per currency with at least one balance counted in totals. Summed as decimal
 * strings (shared/decimal), never through a float: `Numeric(18,4)` can carry more precision
 * than `Number` holds exactly. Never one combined figure: finpanel has no exchange rates.
 */
export function totalsByCurrency(accounts: Account[]): CurrencyTotal[] {
  const included = accounts.filter((a) => a.include_in_totals && a.balance);
  const currencies = [...new Set(included.map((a) => a.currency))].sort();
  return currencies.map((currency) => {
    const group = included.filter((a) => a.currency === currency);
    return {
      currency,
      total: sum(group.map((a) => a.balance!.amount)),
      count: group.length,
    };
  });
}

/**
 * The two things that quietly break a household's numbers over time — a failed sync and an
 * expiring bank consent — read once for every block on Home that mentions them.
 */
export function useAccountAlerts() {
  const { t } = useTranslation();
  const accountsQuery = useAccounts();
  const connectionsQuery = useConnections();
  const ready = !accountsQuery.isPending && !connectionsQuery.isPending;
  const accounts = accountsQuery.data ?? [];
  const connections = connectionsQuery.data ?? [];

  // A connection can be days from expiring before it has ever synced a single account, and
  // that is exactly when the warning is most useful.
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

  const staleAccounts = accounts.filter((a) => {
    const tone = syncTone(a);
    return tone === "negative" || tone === "paused";
  });
  const staleSince = staleAccounts
    .map((a) => a.last_synced_at)
    .filter((ts): ts is string => ts != null)
    .sort()[0];

  return {
    ready,
    accounts,
    consentWarning,
    consentExpired: hasExpiredConnection,
    staleAccounts,
    staleSince,
  };
}
