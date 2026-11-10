import { sum } from "@/shared/decimal";
import { isWallet, type Account } from "@/features/accounts/useAccounts";

export const ACCOUNTS_ROUTE = "/admin/accounts";

export type CurrencyTotal = { currency: string; total: string; count: number };

/** The household's own accounts: one in a child's name counts on that child's page only. */
export const householdAccounts = (accounts: Account[]) =>
  accounts.filter((a) => !a.owner_child_id);

/**
 * The accounts behind Cash available, as Home's Accounts card lists them: the household's own,
 * less any crypto wallet (it holds coins, never cash; its worth is in Investments).
 */
export const cashAccounts = (accounts: Account[]) =>
  householdAccounts(accounts).filter((a) => !isWallet(a));

/**
 * One entry per currency with at least one balance; every household account counts (never
 * a child's). Summed as decimal strings (shared/decimal), never through a float:
 * `Numeric(18,4)` can carry more precision than `Number` holds exactly. Never one combined
 * figure: finpanel has no exchange rates.
 */
export function totalsByCurrency(accounts: Account[]): CurrencyTotal[] {
  const included = householdAccounts(accounts).filter((a) => a.balance);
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
