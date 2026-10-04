import {
  useMutation,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, unwrap } from "@/shared/api/client";
import { errorMessage } from "@/shared/api/errorMessage";
import { useToast } from "@/shared/ui/Toast";
import {
  expensesKeys,
  type Outcome,
  type Rule,
  type Snapshot,
  type TriageOut,
  type Txn,
  type TxnPage,
} from "../api";
import { pop, push, type UndoEntry } from "./undoStack";

/** What a row looks like once the outcome lands, so the table can show it before the server answers. */
export function applyOutcome(row: Txn, outcome: Outcome | null): Txn {
  const base = {
    ...row,
    rule: null,
    suggested_rule: null,
    shortlist: [],
    transfer_peer: null,
    category_id: null,
  };
  if (outcome === null)
    return { ...base, classification: null, triage_source: null };
  if (outcome.kind === "category") {
    // One of a rule's suggestions: the server records it as that rule's, and so does this.
    const byRule =
      row.suggested_rule && row.shortlist.includes(outcome.category_id)
        ? row.suggested_rule
        : null;
    return {
      ...base,
      classification: "categorised",
      category_id: outcome.category_id,
      triage_source: byRule ? "rule" : "manual",
      rule: byRule,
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

/** What a row looks like once a single-outcome rule has sorted it. */
export function applyRule(row: Txn, rule: Rule): Txn {
  const outcome: Outcome =
    rule.action === "categorise"
      ? { kind: "category", category_id: rule.category_ids[0] ?? "" }
      : rule.action === "transfer"
        ? { kind: "transfer" }
        : { kind: "excluded" };
  return {
    ...applyOutcome(row, outcome),
    triage_source: "rule",
    rule: { id: rule.id, pattern: rule.pattern },
  };
}

/**
 * A row put back as a snapshot recorded it. The row on screen lost what the server lent it
 * when the outcome landed (the rule's pattern, the suggestions, a possible transfer), and a
 * snapshot names rules by id only. So the row as it looked before the write, when there is
 * one, is put back whole; otherwise the rules list fills in the pattern and the suggestions.
 */
export function applySnapshot(
  row: Txn,
  s: Snapshot,
  rules: readonly Rule[] = [],
  before?: Txn,
): Txn {
  if (before?.id === row.id)
    return {
      ...row,
      classification: before.classification,
      category_id: before.category_id,
      triage_source: before.triage_source,
      rule: before.rule,
      shortlist: before.shortlist,
      transfer_peer: before.transfer_peer,
      possible_transfer: before.possible_transfer,
    };
  const known = rules.find((r) => r.id === s.rule_id);
  const suggesting = rules.find((r) => r.id === s.suggested_rule_id);
  return {
    ...row,
    // As the server lists it: a suggesting rule's categories, while the row is unsorted.
    shortlist:
      s.classification === null && suggesting ? suggesting.category_ids : [],
    classification: s.classification,
    category_id: s.category_id,
    triage_source: s.triage_source,
    rule: s.rule_id
      ? row.rule?.id === s.rule_id
        ? row.rule
        : { id: s.rule_id, pattern: known?.pattern ?? "" }
      : null,
    transfer_peer: s.transfer_peer_id ? row.transfer_peer : null,
  };
}

/**
 * The rule action an assignment's toast offers beside Undo: a plain callback is Create rule;
 * a labelled one says what it does instead (Edit rule, for a row a rule had set).
 */
export type RuleAction = (() => void) | { label: string; onClick: () => void };

export function useTriageActions(
  queryKey: QueryKey,
  labelFor: (outcome: Outcome | null, count: number, rows: Txn[]) => string,
) {
  const qc = useQueryClient();
  const toast = useToast();
  const { t } = useTranslation();
  const [stack, setStack] = useState<UndoEntry[]>([]);
  // The toast's Undo button outlives the render that made it; it reads the latest stack here.
  const stackRef = useRef<UndoEntry[]>([]);
  const restoring = useRef(false);
  const entrySeq = useRef(0);
  const update = (next: UndoEntry[]) => {
    stackRef.current = next;
    setStack(next);
  };
  const remember = (
    label: string,
    previous: Snapshot[],
    before: Txn[],
    onRemember?: RuleAction,
  ) => {
    // The toast's Undo reverses this entry, whatever has been sorted since.
    const entry: UndoEntry = { label, previous, before };
    update(push(stackRef.current, entry));
    toast.push({
      kind: "success",
      message: label,
      dedupeKey: String(++entrySeq.current),
      action: { label: t("common.undo"), onClick: () => undo(entry) },
      secondaryAction:
        typeof onRemember === "function"
          ? { label: t("expenses.remember.remember"), onClick: onRemember }
          : onRemember,
    });
  };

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
      onRemember?: RuleAction;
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
    onSuccess: (out, { rows, outcome, onRemember }) => {
      remember(
        labelFor(outcome, rows.length, rows),
        out.previous,
        rows,
        // Remember is offered for one entry: a rule is learned from a single description.
        rows.length === 1 ? onRemember : undefined,
      );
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
    onSuccess: (out, row) => {
      // The server looked at the row's rules again: their suggestions are back, in place.
      const shortlist = out.shortlist ?? [];
      const suggested_rule = out.suggested_rule ?? null;
      if (shortlist.length)
        patch((r) =>
          r.id === row.id && r.classification === null
            ? { ...r, shortlist, suggested_rule }
            : r,
        );
      remember(labelFor(null, 1, [row]), out.previous, [row]);
      refreshTotals();
    },
    onError: rollback,
  });

  const restoreMutation = useMutation({
    mutationFn: async (entry: UndoEntry) => {
      await api.POST("/transactions/triage/restore", {
        body: { previous: entry.previous },
      });
    },
    onMutate: async ({ previous, before = [] }) => {
      const ctx = await begin();
      const byId = new Map(previous.map((s) => [s.id, s]));
      const was = new Map(before.map((r) => [r.id, r]));
      const rules = qc.getQueryData<Rule[]>(expensesKeys.rules) ?? [];
      patch((r) => {
        const snap = byId.get(r.id);
        return snap ? applySnapshot(r, snap, rules, was.get(r.id)) : r;
      });
      return ctx;
    },
    onSuccess: () => {
      // A snapshot cannot rebuild a transfer's peer; mark the list stale so the next refetch
      // (returning to the tab) does, without swapping rows under the person now.
      void qc.invalidateQueries({
        queryKey: ["expenses", "txns"],
        refetchType: "none",
      });
      refreshTotals();
    },
    onError: rollback,
  });

  function undo(entry?: UndoEntry) {
    const [newest] = pop(stackRef.current);
    const top = entry ?? newest;
    // An entry already undone (or pushed out of the stack) has nothing left to restore.
    if (!top || !stackRef.current.includes(top) || restoring.current) return;
    restoring.current = true;
    // The entry leaves the stack only once the server has restored it.
    restoreMutation
      .mutateAsync(top)
      .then(() => update(stackRef.current.filter((e) => e !== top)))
      .catch((e: unknown) =>
        toast.push({ kind: "error", message: errorMessage(e, t) }),
      )
      .finally(() => {
        restoring.current = false;
      });
  }

  return {
    assign: (rows: Txn[], outcome: Outcome, onRemember?: RuleAction) =>
      assignMutation.mutateAsync({ rows, outcome, onRemember }),
    clear: (row: Txn) => clearMutation.mutateAsync(row),
    undo,
    canUndo: stack.length > 0,
  };
}
