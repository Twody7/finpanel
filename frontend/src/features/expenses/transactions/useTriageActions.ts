import {
  useMutation,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "@/shared/api/client";
import type { Outcome, Snapshot, TriageOut, Txn, TxnPage } from "../api";

/** What a row looks like once the outcome lands, so the table can show it before the server answers. */
export function applyOutcome(row: Txn, outcome: Outcome | null): Txn {
  const base = {
    ...row,
    rule: null,
    shortlist: [],
    transfer_peer: null,
    category_id: null,
  };
  if (outcome === null)
    return { ...base, classification: null, triage_source: null };
  if (outcome.kind === "category") {
    return {
      ...base,
      classification: "categorised",
      category_id: outcome.category_id,
      triage_source: "manual",
    };
  }
  if (outcome.kind === "transfer") {
    const peer = outcome.peer_id ? row.possible_transfer : null;
    return {
      ...base,
      classification: "transfer",
      triage_source: "manual",
      transfer_peer: peer,
      possible_transfer: null,
    };
  }
  return { ...base, classification: "excluded", triage_source: "manual" };
}

export function applySnapshot(row: Txn, s: Snapshot): Txn {
  return {
    ...row,
    classification: s.classification,
    category_id: s.category_id,
    triage_source: s.triage_source,
    rule: s.rule_id
      ? row.rule?.id === s.rule_id
        ? row.rule
        : { id: s.rule_id, pattern: "" }
      : null,
    transfer_peer: s.transfer_peer_id ? row.transfer_peer : null,
  };
}

export function useTriageActions(queryKey: QueryKey) {
  const qc = useQueryClient();
  const [stack, setStack] = useState<Snapshot[][]>([]);

  const patch = (fn: (row: Txn) => Txn) =>
    qc.setQueryData<TxnPage>(queryKey, (old) =>
      old ? { ...old, items: old.items.map(fn) } : old,
    );
  const refreshTotals = () => {
    for (const key of ["counts", "summary", "year"])
      void qc.invalidateQueries({ queryKey: ["expenses", key] });
  };
  // Hold the page still while a write is in flight, and remember it for a rollback that
  // touches only this write (invalidating would drop every earlier sorted row from the list).
  const begin = async () => {
    await qc.cancelQueries({ queryKey });
    return { snapshot: qc.getQueryData<TxnPage>(queryKey) };
  };
  type Ctx = { snapshot: TxnPage | undefined } | undefined;
  const rollback = (_e: unknown, _v: unknown, ctx: Ctx) => {
    if (ctx?.snapshot) qc.setQueryData(queryKey, ctx.snapshot);
  };

  const assignMutation = useMutation({
    mutationFn: async ({
      rows,
      outcome,
    }: {
      rows: Txn[];
      outcome: Outcome;
    }): Promise<TriageOut> =>
      rows.length === 1 && rows[0]
        ? unwrap(
            await api.PUT("/transactions/{transaction_id}/triage", {
              params: { path: { transaction_id: rows[0].id } },
              body: { outcome },
            }),
          )
        : unwrap(
            await api.POST("/transactions/triage", {
              body: { ids: rows.map((r) => r.id), outcome },
            }),
          ),
    onMutate: async ({ rows, outcome }) => {
      const ctx = await begin();
      const ids = new Set(rows.map((r) => r.id));
      patch((r) => (ids.has(r.id) ? applyOutcome(r, outcome) : r));
      return ctx;
    },
    onSuccess: (out) => {
      setStack((s) => [out.previous, ...s]);
      refreshTotals();
    },
    onError: rollback,
  });

  const clearMutation = useMutation({
    mutationFn: async (row: Txn): Promise<TriageOut> =>
      unwrap(
        await api.DELETE("/transactions/{transaction_id}/triage", {
          params: { path: { transaction_id: row.id } },
        }),
      ),
    onMutate: async (row) => {
      const ctx = await begin();
      patch((r) => (r.id === row.id ? applyOutcome(r, null) : r));
      return ctx;
    },
    onSuccess: (out) => {
      setStack((s) => [out.previous, ...s]);
      refreshTotals();
    },
    onError: rollback,
  });

  const restoreMutation = useMutation({
    mutationFn: async (previous: Snapshot[]) => {
      await api.POST("/transactions/triage/restore", { body: { previous } });
    },
    onMutate: async (previous) => {
      const ctx = await begin();
      const byId = new Map(previous.map((s) => [s.id, s]));
      patch((r) => {
        const snap = byId.get(r.id);
        return snap ? applySnapshot(r, snap) : r;
      });
      return ctx;
    },
    onSuccess: refreshTotals,
    onError: rollback,
  });

  return {
    assign: (rows: Txn[], outcome: Outcome) =>
      assignMutation.mutateAsync({ rows, outcome }),
    clear: (row: Txn) => clearMutation.mutateAsync(row),
    undo: () => {
      const [top, ...rest] = stack;
      if (!top) return;
      setStack(rest);
      restoreMutation.mutate(top);
    },
    canUndo: stack.length > 0,
  };
}
