import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { api, unwrap } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import type { ExpensesView } from "./search";

type S = components["schemas"];
export type Txn = S["TransactionOut"];
export type TxnPage = S["TransactionPageOut"];
export type Counts = S["CountsOut"];
export type Snapshot = S["TriageSnapshot"];
export type Outcome = S["TriageIn"]["outcome"];
export type TriageOut = S["TriageOut"];
export type Rule = S["RuleOut"];
export type RuleIn = S["RuleIn"];
export type RulePatch = S["RulePatch"];
export type RuleSaved = S["RuleSavedOut"];
export type RulePreview = S["RulePreviewOut"];
export type RulePreviewIn = S["RulePreviewIn"];
export type Summary = S["MonthSummaryOut"];
export type Year = S["YearOut"];
export type ImportPreview = S["ImportPreviewOut"];
export type ImportIn = S["ImportIn"];
export type ImportOut = S["ImportOut"];
export type ManualEntryIn = S["ManualEntryIn"];
export type ManualEntryPatch = S["ManualEntryPatch"];
export type ManualEdit = S["ManualEditOut"];
export type ManualDeleted = S["ManualDeletedOut"];
export type WebSearch = S["WebSearchOut"];
export type Schedule = S["Schedule"];
export type PlannedBill = S["PlannedBillOut"];
export type PlannedBillIn = S["PlannedBillIn"];
export type PlannedBillPatch = S["PlannedBillPatch"];
export type BillLinkIn = S["BillLinkIn"];
export type BillLinkOut = S["BillLinkOut"];
export type BillLinkUndo = S["BillLinkUndo-Output"];
// RuleAmount is both read and sent, so the generator may split it into -Input/-Output
// schemas (its Decimal reads as number | string, and is written as string): take the output.
export type RuleAmount = NonNullable<Rule["amount"]>;

/**
 * A month's entries, or (rule mode) a rule's entries for a year: one of `month`, `year`. A
 * tracker's page lists by `trackerId` and `period` ("all" or a year) instead, with no view.
 */
export type TxnParams = {
  month?: string;
  year?: number;
  view?: ExpensesView;
  trackerId?: string;
  period?: string;
  categoryId?: string;
  /** A tracker's page only: its own accounts' entries with no category (never with `categoryId`). */
  noCategory?: boolean;
  /** With a category: only entries counting in the month, so the list is what a total sums. */
  countingOnly?: boolean;
  accountId?: string;
  ruleId?: string;
  q?: string;
  cursor?: string;
  order?: "asc";
};

export const expensesKeys = {
  all: ["expenses"] as const,
  txns: (p: TxnParams) => ["expenses", "txns", p] as const,
  counts: (month?: string) => ["expenses", "counts", month ?? null] as const,
  summary: (month: string) => ["expenses", "summary", month] as const,
  year: (year: number) => ["expenses", "year", year] as const,
  rules: ["expenses", "rules"] as const,
};

export const useCounts = (month?: string, enabled = true) =>
  useQuery({
    enabled,
    queryKey: expensesKeys.counts(month),
    queryFn: async () =>
      unwrap(
        await api.GET("/transactions/counts", { params: { query: { month } } }),
      ),
  });

export const useTransactions = (p: TxnParams) =>
  useQuery({
    queryKey: expensesKeys.txns(p),
    placeholderData: keepPreviousData,
    // The list is a working surface: sorted rows stay where they are until the person moves
    // on, so a window refocus must not reshuffle it under them.
    refetchOnWindowFocus: false,
    staleTime: 30_000,
    queryFn: async () =>
      unwrap(
        await api.GET("/transactions", {
          params: {
            query: {
              month: p.month,
              year: p.year,
              view: p.view,
              category_id: p.categoryId,
              no_category: p.noCategory || undefined,
              include_booked_elsewhere: p.countingOnly ? false : undefined,
              account_id: p.accountId,
              rule_id: p.ruleId,
              q: p.q || undefined,
              cursor: p.cursor,
              order: p.order,
              tracker_id: p.trackerId,
              period: p.period,
            },
          },
        }),
      ),
  });

export const useSummary = (month: string, enabled = true) =>
  useQuery({
    enabled,
    queryKey: expensesKeys.summary(month),
    queryFn: async () =>
      unwrap(
        await api.GET("/expenses/summary", { params: { query: { month } } }),
      ),
  });

export const useYear = (year: number, opts: { enabled?: boolean } = {}) =>
  useQuery({
    queryKey: expensesKeys.year(year),
    queryFn: async () =>
      unwrap(await api.GET("/expenses/year", { params: { query: { year } } })),
    enabled: opts.enabled ?? true,
  });

export const useRules = () =>
  useQuery({
    queryKey: expensesKeys.rules,
    queryFn: async () => unwrap(await api.GET("/rules")),
  });

export const useRulePreview = (body: RulePreviewIn | null) =>
  useQuery({
    queryKey: ["expenses", "rulePreview", body],
    enabled: !!body?.pattern.trim(),
    placeholderData: keepPreviousData,
    queryFn: async () =>
      unwrap(await api.POST("/rules/preview", { body: body! })),
  });

const billsKey = ["expenses", "rules", "bills"] as const;

export const usePlannedBills = () =>
  useQuery({
    queryKey: billsKey,
    queryFn: async () => unwrap(await api.GET("/rules/bills")),
  });

/** The month's booked money out, closest to the bill's estimate first (the server ranks). */
export const useLinkCandidates = (billId: string | null, month: string) =>
  useQuery({
    enabled: !!billId,
    queryKey: ["expenses", "rules", "bills", billId, "candidates", month],
    queryFn: async () =>
      unwrap(
        await api.GET("/rules/bills/{bill_id}/candidates", {
          params: { path: { bill_id: billId as string }, query: { month } },
        }),
      ),
  });

/** A bill is a rule: changing one moves the rules, the plan's lines and the entries' sorting. */
function useBillRefresh() {
  const qc = useQueryClient();
  return () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["expenses"] }),
      qc.invalidateQueries({ queryKey: ["plan"] }),
    ]);
}

export function useCreatePlannedBill() {
  const refresh = useBillRefresh();
  return useMutation({
    mutationFn: async (body: PlannedBillIn) =>
      unwrap(await api.POST("/rules/bills", { body })),
    onSuccess: refresh,
  });
}

export function useUpdatePlannedBill() {
  const refresh = useBillRefresh();
  return useMutation({
    mutationFn: async ({
      id,
      patch,
    }: {
      id: string;
      patch: PlannedBillPatch;
    }) =>
      unwrap(
        await api.PATCH("/rules/bills/{bill_id}", {
          params: { path: { bill_id: id } },
          body: patch,
        }),
      ),
    onSuccess: refresh,
  });
}

export function useLinkBill() {
  const refresh = useBillRefresh();
  return useMutation({
    mutationFn: async ({ id, body }: { id: string; body: BillLinkIn }) =>
      unwrap(
        await api.POST("/rules/bills/{bill_id}/link", {
          params: { path: { bill_id: id } },
          body,
        }),
      ),
    onSuccess: refresh,
  });
}

export function useUnlinkBill() {
  const refresh = useBillRefresh();
  return useMutation({
    mutationFn: async (undo: BillLinkUndo) => {
      await api.POST("/rules/bills/unlink", { body: undo });
    },
    onSuccess: refresh,
  });
}
