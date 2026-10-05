import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { TestProviders } from "@/test/providers";
import { server } from "@/test/server";
import { expensesKeys, type TxnPage } from "../api";
import { page, txn } from "../fixtures";
import { useTriageActions } from "./useTriageActions";

const key = expensesKeys.txns({ month: "2026-07", view: "all" });
const row = txn({
  id: "a",
  effective_date: "2026-07-12",
  counts_in_month: "2026-07",
});

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  client.setQueryData(key, page([row]));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <TestProviders queryClient={client}>{children}</TestProviders>
  );
  const hook = renderHook(
    () => useTriageActions(key, () => "label", "2026-07"),
    { wrapper },
  );
  const cached = () => client.getQueryData<TxnPage>(key)?.items[0];
  return { hook, cached, client };
}

test("setMonth moves the row optimistically, and undo puts the previous snapshot back", async () => {
  let moved: unknown;
  let restored: unknown;
  const previous = [
    {
      id: "a",
      classification: null,
      category_id: null,
      triage_source: null,
      rule_id: null,
      suggested_rule_id: null,
      transfer_peer_id: null,
      counts_in_month: null,
      counts_in_source: null,
    },
  ];
  server.use(
    http.put("/api/v1/transactions/a/month", async ({ request }) => {
      moved = await request.json();
      return HttpResponse.json({
        previous,
        rule: null,
        applied: 1,
        shortlist: [],
        suggested_rule: null,
      });
    }),
    http.post("/api/v1/transactions/triage/restore", async ({ request }) => {
      restored = await request.json();
      return HttpResponse.json({});
    }),
  );
  const { hook, cached } = setup();

  await act(async () => {
    await hook.result.current.setMonth(row, "2026-05");
  });
  expect(moved).toEqual({ month: "2026-05" });
  expect(cached()).toMatchObject({
    counts_in_month: "2026-05",
    counts_in_source: "manual",
    counted_elsewhere: true,
  });

  act(() => hook.result.current.undo());
  await waitFor(() => expect(restored).toEqual({ previous }));
  await waitFor(() =>
    expect(cached()).toMatchObject({
      counts_in_month: "2026-07",
      counts_in_source: null,
      counted_elsewhere: false,
    }),
  );
});

test("a reset sends a null month and drops the manual mark", async () => {
  let moved: unknown;
  server.use(
    http.put("/api/v1/transactions/a/month", async ({ request }) => {
      moved = await request.json();
      return HttpResponse.json({
        previous: [],
        rule: null,
        applied: 0,
        shortlist: [],
        suggested_rule: null,
      });
    }),
  );
  const { hook, cached } = setup();
  await act(async () => {
    await hook.result.current.setMonth(
      { ...row, counts_in_month: "2026-05", counts_in_source: "manual" },
      null,
    );
  });
  expect(moved).toEqual({ month: null });
  expect(cached()).toMatchObject({
    counts_in_month: "2026-07",
    counts_in_source: null,
    counted_elsewhere: false,
  });
});

const answer = (previous: unknown[] = []) =>
  HttpResponse.json({
    previous,
    rule: null,
    applied: 0,
    shortlist: [],
    suggested_rule: null,
  });
const snap = (id: string) => ({
  id,
  classification: null,
  category_id: null,
  triage_source: null,
  rule_id: null,
  suggested_rule_id: null,
  transfer_peer_id: null,
  counts_in_month: null,
  counts_in_source: null,
});
const refetchTypes = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls
    .map((c) => c[0] as { queryKey: unknown[]; refetchType?: string })
    .filter((o) => o.queryKey[1] === "txns")
    .map((o) => o.refetchType);

test("undoing an assignment for a row not on the cached page does not refetch the list", async () => {
  server.use(
    http.put("/api/v1/transactions/ghost/triage", () =>
      answer([snap("ghost")]),
    ),
    http.post("/api/v1/transactions/triage/restore", () =>
      HttpResponse.json({}),
    ),
  );
  const { hook, client } = setup();
  const spy = vi.spyOn(client, "invalidateQueries");
  await act(async () => {
    await hook.result.current.assign([txn({ id: "ghost" })], {
      kind: "excluded",
    });
  });
  spy.mockClear();
  act(() => hook.result.current.undo());
  await waitFor(() => expect(refetchTypes(spy)).toEqual(["none"]));
});

test("undoing a month change that dropped the row reads the list again", async () => {
  const moved = txn({
    id: "m",
    effective_date: "2026-06-30",
    counts_in_month: "2026-07",
    counts_in_source: "manual",
  });
  server.use(
    http.put("/api/v1/transactions/m/month", () => answer([snap("m")])),
    http.post("/api/v1/transactions/triage/restore", () =>
      HttpResponse.json({}),
    ),
  );
  const { hook, client } = setup();
  const spy = vi.spyOn(client, "invalidateQueries");
  await act(async () => {
    await hook.result.current.setMonth(moved, "2026-05");
  });
  expect(client.getQueryData<TxnPage>(key)?.items.map((r) => r.id)).toEqual([
    "a",
  ]);
  spy.mockClear();
  act(() => hook.result.current.undo());
  await waitFor(() => expect(refetchTypes(spy)).toEqual(["active"]));
});

test("a reset keeps a moved-in row a rule sorted: its month is the server's to say", async () => {
  server.use(http.put("/api/v1/transactions/m/month", () => answer()));
  const ruled = txn({
    id: "m",
    effective_date: "2026-06-30",
    counts_in_month: "2026-07",
    counts_in_source: "manual",
    triage_source: "rule",
    rule: { id: "r1", pattern: "edp" },
  });
  const { hook, client } = setup();
  client.setQueryData(key, page([row, ruled], { total: 2 }));
  await act(async () => {
    await hook.result.current.setMonth(ruled, null);
  });
  expect(client.getQueryData<TxnPage>(key)?.items.map((r) => r.id)).toEqual([
    "a",
    "m",
  ]);
});

const ruleR1 = (months_earlier: number) => ({
  id: "r1",
  pattern: "edp",
  action: "categorise",
  category_ids: ["c-power"],
  month_shift: { months_earlier, next_month_from_day: null },
});
// Booked in August, moved by hand into July's list; the rule r1 sorted it.
const movedIn = txn({
  id: "m",
  effective_date: "2026-08-03",
  classification: "categorised",
  category_id: "c-power",
  counts_in_month: "2026-07",
  counts_in_source: "manual",
  triage_source: "rule",
  rule: { id: "r1", pattern: "edp" },
});

test("a reset of a rule's entry shows the rule's month at once", async () => {
  server.use(http.put("/api/v1/transactions/m/month", () => answer()));
  const { hook, client } = setup();
  client.setQueryData(expensesKeys.rules, [ruleR1(1)]);
  client.setQueryData(key, page([row, movedIn], { total: 2 }));
  await act(async () => {
    await hook.result.current.setMonth(movedIn, null);
  });
  expect(client.getQueryData<TxnPage>(key)?.items[1]).toMatchObject({
    id: "m",
    counts_in_month: "2026-07",
    counts_in_source: "rule",
    counted_elsewhere: false,
  });
});

test("a reset of a rule's entry whose rule keeps its month leaves the list it no longer counts in", async () => {
  server.use(http.put("/api/v1/transactions/m/month", () => answer()));
  const { hook, client } = setup();
  client.setQueryData(expensesKeys.rules, [ruleR1(0)]);
  client.setQueryData(key, page([row, movedIn], { total: 2 }));
  await act(async () => {
    await hook.result.current.setMonth(movedIn, null);
  });
  expect(client.getQueryData<TxnPage>(key)?.items.map((r) => r.id)).toEqual([
    "a",
  ]);
});

test("re-sorting a rule's entry by hand shows it back in its booked month at once", async () => {
  server.use(
    http.put("/api/v1/transactions/r/triage", () => answer([snap("r")])),
  );
  const ruled = txn({
    id: "r",
    effective_date: "2026-07-20",
    classification: "categorised",
    category_id: "c-power",
    triage_source: "rule",
    rule: { id: "r1", pattern: "edp" },
    counts_in_month: "2026-06",
    counts_in_source: "rule",
    counted_elsewhere: true,
  });
  const { hook, client } = setup();
  client.setQueryData(expensesKeys.rules, [ruleR1(1)]);
  client.setQueryData(key, page([ruled]));
  await act(async () => {
    await hook.result.current.assign([ruled], {
      kind: "category",
      category_id: "c-other",
    });
  });
  expect(client.getQueryData<TxnPage>(key)?.items[0]).toMatchObject({
    counts_in_month: "2026-07",
    counts_in_source: null,
    counted_elsewhere: false,
  });
});

test("a pick among a shifting rule's suggestions shows the rule's month at once", async () => {
  server.use(
    http.put("/api/v1/transactions/s/triage", () => answer([snap("s")])),
  );
  const waiting = txn({
    id: "s",
    effective_date: "2026-07-20",
    counts_in_month: "2026-07",
    suggested_rule: { id: "r1", pattern: "edp" },
    shortlist: ["c-power", "c-other"],
  });
  const { hook, client } = setup();
  client.setQueryData(expensesKeys.rules, [ruleR1(1)]);
  client.setQueryData(key, page([waiting]));
  await act(async () => {
    await hook.result.current.assign([waiting], {
      kind: "category",
      category_id: "c-other",
    });
  });
  expect(client.getQueryData<TxnPage>(key)?.items[0]).toMatchObject({
    counts_in_month: "2026-06",
    counts_in_source: "rule",
    counted_elsewhere: true,
  });
});

test("a Clear of a rule's entry shows it back in its booked month at once", async () => {
  server.use(
    http.delete("/api/v1/transactions/r/triage", () => answer([snap("r")])),
  );
  const ruled = txn({
    id: "r",
    effective_date: "2026-07-20",
    classification: "categorised",
    category_id: "c-power",
    triage_source: "rule",
    rule: { id: "r1", pattern: "edp" },
    counts_in_month: "2026-06",
    counts_in_source: "rule",
    counted_elsewhere: true,
  });
  const { hook, client } = setup();
  client.setQueryData(expensesKeys.rules, [ruleR1(1)]);
  client.setQueryData(key, page([ruled]));
  await act(async () => {
    await hook.result.current.clear(ruled);
  });
  expect(client.getQueryData<TxnPage>(key)?.items[0]).toMatchObject({
    counts_in_month: "2026-07",
    counts_in_source: null,
    counted_elsewhere: false,
  });
});
