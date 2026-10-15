import type { ReactNode } from "react";
import {
  QueryClient,
  QueryClientProvider,
  useQueries,
  useQuery,
} from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import type { TxnPage } from "../api";
import { page, txn } from "../fixtures";
import { useRuleMutations } from "./useRuleMutations";

const saved = {
  rule: {
    id: "r1",
    pattern: "corner grocer",
    action: "categorise",
    category_ids: ["c-food"],
    month_shift: { months_earlier: 0, next_month_from_day: null },
    is_recurring: false,
    enabled: true,
    paused: false,
    matched_this_year: 2,
    matched_year: 2026,
    last_match: "2026-09-27",
    created_at: "2026-01-01T00:00:00Z",
  },
  applied: 0,
  applied_ids: [],
  years: [],
};

test("an update refetches the transactions list and the other expenses queries", async () => {
  server.use(http.patch("/api/v1/rules/r1", () => HttpResponse.json(saved)));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const fetches = { txns: 0, counts: 0 };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(
    () => {
      useQuery({
        queryKey: ["expenses", "txns", { month: "2026-09" }],
        queryFn: async () => ++fetches.txns,
      });
      useQuery({
        queryKey: ["expenses", "counts", "2026-09"],
        queryFn: async () => ++fetches.counts,
      });
      return useRuleMutations();
    },
    { wrapper },
  );
  await waitFor(() => expect(fetches).toEqual({ txns: 1, counts: 1 }));
  await act(async () => {
    await result.current.update.mutateAsync({
      id: "r1",
      patch: { action: "exclude", apply: true },
    });
  });
  await waitFor(() => expect(fetches).toEqual({ txns: 2, counts: 2 }));
});

async function createWith(body: { adopted: number; applied_ids: string[] }) {
  server.use(
    http.post("/api/v1/rules", () =>
      HttpResponse.json({ ...saved, ...body }, { status: 201 }),
    ),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  let txns = 0;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(
    () => {
      useQuery({
        queryKey: ["expenses", "txns", { month: "2026-09" }],
        queryFn: async () => ({ items: [], total: ++txns }),
      });
      return useRuleMutations();
    },
    { wrapper },
  );
  await waitFor(() => expect(txns).toBe(1));
  await act(async () => {
    await result.current.create.mutateAsync({
      pattern: "corner grocer",
      action: "exclude",
      is_recurring: false,
      enabled: true,
      apply: true,
    });
  });
  // Give a refetch, if one was started, the time to run.
  await new Promise((r) => setTimeout(r, 50));
  return txns;
}

test("a rule that took hand-sorted entries refetches the list, which re-derives their months", async () => {
  expect(await createWith({ adopted: 2, applied_ids: ["a1", "a2"] })).toBe(2);
});

test("a rule that took nothing leaves the list where it is", async () => {
  expect(await createWith({ adopted: 0, applied_ids: [] })).toBe(1);
});

// --- A rule that shifts months: the rows it sorted, and the lists they move into ---
const shiftingSaved = {
  ...saved,
  rule: {
    ...saved.rule,
    action: "categorise",
    month_shift: { months_earlier: 2, next_month_from_day: null },
  },
  applied: 1,
  adopted: 0,
  applied_ids: ["j1"],
  years: [{ year: 2026, applied: 1, adopted: 0, listed: 1 }],
};
const julyBill = txn({
  id: "j1",
  effective_date: "2026-07-12",
  counts_in_month: "2026-07",
});

function shiftingCreate(views: ("all" | "triage")[]) {
  server.use(
    http.post("/api/v1/rules", () =>
      HttpResponse.json(shiftingSaved, { status: 201 }),
    ),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const fetches: Record<string, number> = {};
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(
    () => {
      useQueries({
        queries: views.map((view) => ({
          queryKey: ["expenses", "txns", { month: "2026-07", view }],
          queryFn: async () => {
            fetches[view] = (fetches[view] ?? 0) + 1;
            return page([julyBill]);
          },
          staleTime: Infinity,
        })),
      });
      return useRuleMutations();
    },
    { wrapper },
  );
  const create = async () => {
    await waitFor(() =>
      expect(Object.keys(fetches)).toHaveLength(views.length),
    );
    await act(async () => {
      await result.current.create.mutateAsync({
        pattern: "edp comercial",
        action: "categorise",
        category_ids: ["c-food"],
        is_recurring: false,
        enabled: true,
        apply: true,
        month_shift: { months_earlier: 2, next_month_from_day: null },
      });
    });
    await new Promise((r) => setTimeout(r, 50));
  };
  return { client, fetches, create };
}

test("rows a shifting rule sorts show the rule's month in each list at once", async () => {
  const { client, create } = shiftingCreate(["triage"]);
  await create();
  const item = client.getQueryData<TxnPage>([
    "expenses",
    "txns",
    { month: "2026-07", view: "triage" },
  ])?.items[0];
  expect(item).toMatchObject({
    classification: "categorised",
    counts_in_month: "2026-05",
    counts_in_source: "rule",
    counted_elsewhere: true,
  });
});

test("a shifting rule that sorted rows refetches the lists they may move into, never To categorise", async () => {
  const { fetches, create } = shiftingCreate(["all", "triage"]);
  await create();
  expect(fetches).toEqual({ all: 2, triage: 1 });
});
