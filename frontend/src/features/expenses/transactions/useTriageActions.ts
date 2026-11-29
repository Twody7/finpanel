import {
  useMutation,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { api, unwrap } from "@/shared/api/client";
import { errorMessage } from "@/shared/api/errorMessage";
import { displayLocale } from "@/shared/format";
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
import { monthLabel } from "../month";
import { bookedMonth, ruleMonth, withRuleMonth } from "./countsIn";
import { pop, push, type UndoEntry } from "./undoStack";

/**
 * What a row looks like once the outcome lands, so the table can show it before the server
 * answers. Its month follows as the server's does: a hand outcome drops a rule's month, a
 * pick among a rule's suggestions takes that rule's (from `rules`), a person's month stays.
 * `listMonth` is the month the list shows, which says whether the row counts elsewhere.
 */
export function applyOutcome(
  row: Txn,
  outcome: Outcome | null,
  rules: readonly Rule[] = [],
  listMonth?: string,
): Txn {
  const decided = decide(row, outcome);
  if (decided.triage_source !== "rule")
    return withRuleMonth(decided, null, listMonth);
  const rule = rules.find((r) => r.id === decided.rule?.id);
  // A rule the list does not know: its month is the server's to say.
  return rule ? withRuleMonth(decided, rule.month_shift, listMonth) : decided;
}

function decide(row: Txn, outcome: Outcome | null): Txn {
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
      // Still the rule's: its other options stay on top for a change of mind.
      ...(byRule ? { suggested_rule: byRule, shortlist: row.shortlist } : {}),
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

/**
 * Whether a month change takes the row out of the list for `listMonth`: a row booked in
 * another month is listed only for counting here, so moved away it goes. A reset of a row a
 * rule sorted may land in the listed month (the rule's shift): the server says, not us.
 */
export function monthChangeDrops(
  row: Txn,
  month: string | null,
  listMonth?: string,
  rules: readonly Rule[] = [],
): boolean {
  if (listMonth === undefined) return false;
  const next = monthAfter(row, month, rules);
  if (next === undefined) return false;
  return next.month !== listMonth && bookedMonth(row) !== listMonth;
}

/**
 * The month a row counts in once its month is set to `month` (null: reset), as the server
 * decides it: a reset of a rule's entry takes its rule's month. Undefined when that rule is
 * not in `rules`, so only the server can say.
 */
export function monthAfter(
  row: Txn,
  month: string | null,
  rules: readonly Rule[] = [],
): { month: string; source: Txn["counts_in_source"] } | undefined {
  if (month) return { month, source: "manual" };
  if (row.triage_source !== "rule")
    return { month: bookedMonth(row), source: null };
  const rule = rules.find((r) => r.id === row.rule?.id);
  if (!rule) return undefined;
  const shifted = ruleMonth(rule.month_shift, row.effective_date);
  return shifted
    ? { month: shifted, source: "rule" }
    : { month: bookedMonth(row), source: null };
}

/** What a row looks like once a single-outcome rule has sorted it, its month included. */
export function applyRule(row: Txn, rule: Rule, listMonth?: string): Txn {
  const outcome: Outcome =
    rule.action === "categorise"
      ? { kind: "category", category_id: rule.category_ids[0] ?? "" }
      : rule.action === "transfer"
        ? { kind: "transfer" }
        : { kind: "excluded" };
  return withRuleMonth(
    {
      ...decide(row, outcome),
      triage_source: "rule",
      rule: { id: rule.id, pattern: rule.pattern, label: rule.label ?? null },
    },
    rule.month_shift,
    listMonth,
  );
}

/**
 * A row put back as the server recorded it. The snapshot is the authority on the outcome
 * (what the server restores); it names rules by id only, so their words, the suggestions and
 * a possible transfer come from the row as it looked before the write when it matches, else
 * from the rules list. A screen that was out of step can then never bring back a wrong row.
 */
export function applySnapshot(
  row: Txn,
  s: Snapshot,
  rules: readonly Rule[] = [],
  before?: Txn,
  listMonth?: string,
): Txn {
  // The snapshot holds the month as a date (null: the booked month); a row counts in
  // "YYYY-MM", and its booked month is its effective date's.
  const countsIn = s.counts_in_month
    ? s.counts_in_month.slice(0, 7)
    : row.effective_date.slice(0, 7);
  const was = before?.id === row.id ? before : undefined;
  const ref = (id: string | null | undefined) => {
    if (!id) return null;
    if (was?.rule?.id === id) return was.rule;
    if (was?.suggested_rule?.id === id) return was.suggested_rule;
    const known = rules.find((r) => r.id === id);
    return { id, pattern: known?.pattern ?? "", label: known?.label ?? null };
  };
  // As the server lists it: a rule's options lead while the row waits for a choice among
  // them, and after one made from them.
  const suggesting =
    s.suggested_rule_id &&
    (s.classification === null ||
      (s.triage_source === "rule" && s.rule_id === s.suggested_rule_id))
      ? s.suggested_rule_id
      : null;
  const options =
    suggesting && was?.suggested_rule?.id === suggesting
      ? was.shortlist
      : (rules.find((r) => r.id === suggesting)?.category_ids ?? []);
  return {
    ...row,
    classification: s.classification,
    category_id: s.category_id,
    triage_source: s.triage_source,
    rule: ref(s.rule_id),
    suggested_rule: suggesting ? ref(suggesting) : null,
    shortlist: suggesting ? options : [],
    transfer_peer:
      s.transfer_peer_id === null
        ? null
        : was?.transfer_peer?.id === s.transfer_peer_id
          ? was.transfer_peer
          : row.transfer_peer,
    possible_transfer: was ? was.possible_transfer : row.possible_transfer,
    counts_in_month: countsIn,
    counts_in_source: s.counts_in_source ?? null,
    counted_elsewhere: listMonth !== undefined && countsIn !== listMonth,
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
  /** The month the list shows, "YYYY-MM": what tells an entry counted elsewhere. */
  listMonth?: string,
) {
  const qc = useQueryClient();
  const toast = useToast();
  const { t, i18n } = useTranslation();
  const words = displayLocale(i18n.language, useLocale());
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
    dropped?: string[],
  ) => {
    // The toast's Undo reverses this entry, whatever has been sorted since.
    const entry: UndoEntry = { label, previous, before, dropped };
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

  const cachedRules = () => qc.getQueryData<Rule[]>(expensesKeys.rules) ?? [];
  const patch = (fn: (row: Txn) => Txn) =>
    qc.setQueryData<TxnPage>(queryKey, (old) =>
      old ? { ...old, items: old.items.map(fn) } : old,
    );
  /**
   * After a write: totals read again, and every list is marked stale so one opened later
   * reads afresh (a rule's count link must land on exactly what it counts). The lists on
   * screen keep their rows where they are, unless `lists` is "active".
   */
  const refreshTotals = (lists: "none" | "active" = "none") => {
    // "tracker": a tracker page's figures, which sum the same entries.
    for (const key of ["counts", "summary", "year", "tracker"])
      void qc.invalidateQueries({ queryKey: ["expenses", key] });
    void qc.invalidateQueries({
      queryKey: ["expenses", "txns"],
      refetchType: lists,
    });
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
      const rules = cachedRules();
      patch((r) =>
        ids.has(r.id) ? applyOutcome(r, outcome, rules, listMonth) : r,
      );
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
      patch((r) =>
        r.id === row.id ? applyOutcome(r, null, [], listMonth) : r,
      );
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

  const monthMutation = useMutation({
    mutationFn: async ({
      row,
      month,
    }: {
      row: Txn;
      month: string | null;
    }): Promise<TriageOut> =>
      unwrap(
        await api.PUT("/transactions/{transaction_id}/month", {
          params: { path: { transaction_id: row.id } },
          body: { month },
        }),
      ),
    onMutate: async ({ row, month }) => {
      const ctx = await begin();
      const rules = cachedRules();
      // Unknown only for a reset of a rule's entry whose rule the list has not loaded: it
      // shows the booked month until the server's answer is read.
      const next = monthAfter(row, month, rules) ?? {
        month: bookedMonth(row),
        source: null,
      };
      const leaves = monthChangeDrops(row, month, listMonth, rules);
      // The page is one item short until the next refetch: no backfill, by design.
      qc.setQueryData<TxnPage>(queryKey, (old) =>
        old
          ? {
              ...old,
              total: leaves ? Math.max(old.total - 1, 0) : old.total,
              items: old.items.flatMap((r) =>
                r.id !== row.id
                  ? [r]
                  : leaves
                    ? []
                    : [
                        {
                          ...r,
                          counts_in_month: next.month,
                          counts_in_source: next.source,
                          counted_elsewhere:
                            listMonth !== undefined && next.month !== listMonth,
                        },
                      ],
              ),
            }
          : old,
      );
      return { ...ctx, leaves };
    },
    onSuccess: (out, { row, month }, ctx) => {
      remember(
        month
          ? t("expenses.month.saved", {
              description: row.description,
              month: monthLabel(month, words),
            })
          : t("expenses.month.resetDone", { description: row.description }),
        out.previous,
        [row],
        undefined,
        ctx?.leaves ? [row.id] : undefined,
      );
      // A reset of a rule's entry lands on its rule's month, which the client derives only
      // when the rules are loaded; other lists may gain or lose the row. They are re-read
      // when next opened (refreshTotals), without moving rows now.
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
      const rules = cachedRules();
      patch((r) => {
        const snap = byId.get(r.id);
        return snap
          ? applySnapshot(r, snap, rules, was.get(r.id), listMonth)
          : r;
      });
      return ctx;
    },
    onSuccess: (_data, { dropped }) => {
      // A snapshot cannot rebuild a transfer's peer; the list is marked stale so the next
      // refetch (returning to the tab) does, without swapping rows under the person now. Only
      // a row a month change dropped has nothing to patch: that undo reads the list again.
      refreshTotals(dropped?.length ? "active" : "none");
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
    setMonth: (row: Txn, month: string | null) =>
      monthMutation.mutateAsync({ row, month }),
    undo,
    canUndo: stack.length > 0,
  };
}
