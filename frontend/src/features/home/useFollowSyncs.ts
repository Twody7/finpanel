import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { expensesKeys } from "@/features/expenses/api";
import { networthKeys } from "@/features/networth/api";
import { planKeys } from "@/features/plan/api";
import type { Account } from "@/features/accounts/useAccounts";

/**
 * Home's figures follow the accounts list: when an account's sync time or balance moves (a
 * scheduled sync seen by the list's poll, a Sync just finished, a balance typed in), the
 * everyday money, the net worth and the month's figures are fetched again, so they never lag
 * behind the "Synced x ago" beside them.
 */
export function useFollowSyncs(accounts: Account[] | undefined) {
  const qc = useQueryClient();
  const signature = accounts
    ?.map(
      (a) =>
        `${a.id}:${a.last_synced_at ?? ""}:${a.balance?.amount ?? ""}:${a.balance?.captured_at ?? ""}`,
    )
    .join("|");
  const previous = useRef(signature);
  useEffect(() => {
    if (signature === undefined) return;
    const before = previous.current;
    previous.current = signature;
    if (before === undefined || before === signature) return;
    void qc.invalidateQueries({ queryKey: planKeys.everyday });
    void qc.invalidateQueries({ queryKey: networthKeys.summary });
    void qc.invalidateQueries({ queryKey: [...expensesKeys.all, "summary"] });
    void qc.invalidateQueries({ queryKey: [...expensesKeys.all, "year"] });
  }, [signature, qc]);
}
