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
  return { hook, cached };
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
