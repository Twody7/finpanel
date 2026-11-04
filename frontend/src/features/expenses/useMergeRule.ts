import { useCallback, useEffect, useState } from "react";
import { useRules, type PlannedBill, type Txn } from "./api";
import type { RememberMode } from "./RememberDialog";

type Pick = { bill: PlannedBill; row: Txn; mark: string };

/** The rule that categorised an entry, which a bill linked to it must go into. */
const ruleOf = (row: Txn) =>
  row.triage_source === "rule" ? row.rule?.id : undefined;

/**
 * Linking a bill to an entry, from a list of either: the rule dialog to stack on top, and the
 * list item to mark when it is cancelled. An entry a rule categorised links into that rule,
 * never beside it (two rules would sort the same entries), so until the rules are read the
 * pick waits; if they fail, or no longer hold the rule (changed in another tab), nothing
 * opens and `unavailable` says so.
 */
export function useMergeRule() {
  const rules = useRules();
  const [picked, setPicked] = useState<{
    mode: RememberMode;
    n: number;
    mark: string;
  } | null>(null);
  const [marked, setMarked] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<Pick | null>(null);
  const ruleId = waiting ? ruleOf(waiting.row) : undefined;
  const rule = ruleId ? rules.data?.find((r) => r.id === ruleId) : undefined;
  const settled = !rules.isFetching && !rules.isPending;
  const unavailable = !!waiting && settled && (rules.isError || !rule);

  const open = useCallback(
    (mode: RememberMode, mark: string) =>
      setPicked((p) => ({ mode, n: (p?.n ?? 0) + 1, mark })),
    [],
  );
  useEffect(() => {
    if (!waiting || !rule || !settled) return;
    setWaiting(null);
    open(
      { kind: "merge", bill: waiting.bill, rule, row: waiting.row },
      waiting.mark,
    );
  }, [waiting, rule, settled, open]);

  return {
    /** Link `bill` to `row`; `mark` names the list item picked, to mark on Cancel. */
    choose(bill: PlannedBill, row: Txn, mark: string) {
      if (ruleOf(row)) setWaiting({ bill, row, mark });
      else {
        setWaiting(null);
        open({ kind: "link", bill, row }, mark);
      }
    },
    /** The list item whose pick waits for the rules, shown busy. */
    waitingFor: waiting && !unavailable ? waiting.mark : null,
    unavailable,
    /** Why the rules are unavailable, when they failed to load. */
    error: rules.isError ? rules.error : null,
    retry: () => void rules.refetch(),
    /** The rule dialog to stack on top, keyed so each pick opens it afresh. */
    picked: picked && { mode: picked.mode, n: picked.n },
    /** The list item last come back to. */
    marked,
    /** The rule dialog was cancelled: back to the list, the item picked marked. */
    back() {
      if (picked) setMarked(picked.mark);
      setPicked(null);
    },
  };
}
