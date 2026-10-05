import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "@/shared/api/client";
import type { RuleIn, RulePatch, RuleSaved, TxnPage, TxnParams } from "../api";
import { applyRule } from "../transactions/useTriageActions";

const TXNS = ["expenses", "txns"] as const;

const paramsOf = (key: readonly unknown[]) =>
  key[2] as Partial<TxnParams> | undefined;

export function useRuleMutations() {
  const qc = useQueryClient();
  const refresh = () => void qc.invalidateQueries({ queryKey: ["expenses"] });
  // Sorted rows stay where they are until the person moves on, as after a single assign: the
  // rows this save sorted are shown sorted in place instead of the list being refetched.
  const settle = async (saved: RuleSaved) => {
    // Only the list on screen can be mid-fetch; other cached pages are just patched below.
    await qc.cancelQueries({ queryKey: TXNS, type: "active" });
    const ids = new Set(saved.applied_ids);
    if (ids.size)
      for (const [key, old] of qc.getQueriesData<TxnPage>({ queryKey: TXNS })) {
        if (!old?.items) continue;
        // Each list says for itself whether a row it shows now counts elsewhere.
        const listMonth = paramsOf(key)?.month;
        qc.setQueryData<TxnPage>(key, {
          ...old,
          items: old.items.map((r) =>
            ids.has(r.id) ? applyRule(r, saved.rule, listMonth) : r,
          ),
        });
      }
    const shift = saved.rule.month_shift;
    const shifts =
      !!shift.months_earlier || (shift.next_month_from_day ?? null) !== null;
    // Lists open later fetch afresh; the one on screen keeps its rows. Entries the rule took
    // over from the person count in the rule's month now, which may no longer be the listed
    // one, so the list on screen is refetched to say which are counted elsewhere. Rows a
    // shifting rule sorted may move into the listed month: lists other than To categorise
    // (which never shows a sorted row, and would drop the rows just sorted) read again.
    void qc.invalidateQueries({ queryKey: TXNS, refetchType: "none" });
    const all = saved.adopted > 0;
    const movedIn = shifts && ids.size > 0;
    if (all || movedIn)
      void qc.refetchQueries({
        queryKey: TXNS,
        type: "active",
        predicate: (q) => all || paramsOf(q.queryKey)?.view !== "triage",
      });
    void qc.invalidateQueries({
      queryKey: ["expenses"],
      predicate: (q) => q.queryKey[1] !== "txns",
    });
  };
  return {
    create: useMutation({
      mutationFn: async (body: RuleIn) =>
        unwrap(await api.POST("/rules", { body })),
      onSuccess: settle,
    }),
    update: useMutation({
      mutationFn: async ({ id, patch }: { id: string; patch: RulePatch }) =>
        unwrap(
          await api.PATCH("/rules/{rule_id}", {
            params: { path: { rule_id: id } },
            body: patch,
          }),
        ),
      // An edit re-decides rows the rule already owns, which `applied_ids` leaves out, so the
      // list is refetched rather than patched.
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: async (id: string) => {
        await api.DELETE("/rules/{rule_id}", {
          params: { path: { rule_id: id } },
        });
      },
      onSuccess: refresh,
    }),
  };
}
