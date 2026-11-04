import type { PlannedBill, Rule, Txn } from "../api";

/**
 * Whether an entry's menu offers "Link to recurring bill": a booked, sorted-or-not money-out
 * entry that is neither a transfer nor excluded, while an unlinked bill exists. An entry whose
 * rule is already a recurring bill is that bill's payment; while the rules are unread, an
 * entry with a rule waits rather than guess.
 */
export function canLinkBill(
  row: Txn,
  bills: readonly PlannedBill[] | undefined,
  rules: readonly Rule[] | undefined,
): boolean {
  if (!bills?.length) return false;
  if (row.status !== "booked" || Number(row.amount) >= 0) return false;
  if (row.transfer_peer || row.classification === "transfer") return false;
  if (row.classification === "excluded") return false;
  if (row.rule) {
    const rule = rules?.find((r) => r.id === row.rule?.id);
    if (!rule || rule.is_recurring) return false;
  }
  return true;
}
