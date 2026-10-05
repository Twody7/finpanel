import { sum } from "@/shared/decimal";
import type { Account } from "@/features/accounts/useAccounts";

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
