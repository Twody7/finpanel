import type { PlanAccount } from "@/features/plan/api";
import type { Account } from "./useAccounts";

/**
 * The accounts a bank connection just brought in that have no monthly-plan role yet: the ones
 * to offer a role to. A reconnect repoints accounts that usually have one, so they drop out;
 * an account the plan doesn't list yet counts as having none.
 */
export function accountsToOffer(
  accounts: Account[],
  connectionId: string,
  roles: ReadonlyMap<string, PlanAccount>,
): string[] {
  return accounts
    .filter(
      (a) =>
        a.connection_id === connectionId &&
        !a.archived_at &&
        !roles.get(a.id)?.role,
    )
    .map((a) => a.id);
}
