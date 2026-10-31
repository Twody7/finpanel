import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { useAccountMutations } from "./useAccounts";

/** A client holding one query from each page that shows account names. */
function seeded() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const keys = {
    accounts: ["accounts"],
    expenses: ["expenses", "transactions", { month: "2026-09" }],
    plan: ["plan", "month", "2026-09"],
    jobs: ["jobs", "runs"],
  };
  for (const key of Object.values(keys)) qc.setQueryData(key, {});
  server.use(
    http.patch("/api/v1/accounts/:id", async ({ request }) =>
      HttpResponse.json(await request.json()),
    ),
  );
  const { result } = renderHook(() => useAccountMutations(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <TestProviders queryClient={qc}>{children}</TestProviders>
    ),
  });
  const stale = (key: unknown[]) => qc.getQueryState(key)?.isInvalidated;
  return { result, keys, stale };
}

test("a rename refreshes every page that shows the account's name", async () => {
  const { result, keys, stale } = seeded();
  result.current.update.mutate({
    id: "a1",
    patch: { display_name: "Joint" },
  });
  await waitFor(() => expect(stale(keys.expenses)).toBe(true));
  expect(stale(keys.plan)).toBe(true);
  expect(stale(keys.accounts)).toBe(true);
  // Notifications are built from the accounts and job runs: those refresh too.
  expect(stale(keys.jobs)).toBe(true);
});

test("a change that names nothing refreshes only the accounts", async () => {
  const { result, keys, stale } = seeded();
  result.current.update.mutate({ id: "a1", patch: { history_days: 30 } });
  await waitFor(() => expect(stale(keys.accounts)).toBe(true));
  expect(stale(keys.expenses)).toBe(false);
  expect(stale(keys.plan)).toBe(false);
});

test("archiving or restoring an account refreshes the investments overviews too", async () => {
  const { result, stale, qc } = seededWithOverview();
  server.use(
    http.post(
      "/api/v1/accounts/:id/archive",
      () => new HttpResponse(null, { status: 204 }),
    ),
    http.post("/api/v1/accounts/:id/restore", ({ params }) =>
      HttpResponse.json({ id: params.id }),
    ),
  );
  await result.current.archive.mutateAsync({ id: "a1", name: "Kraken" });
  await waitFor(() => expect(stale(OVERVIEW)).toBe(true));
  qc.setQueryData(OVERVIEW, {});
  expect(stale(OVERVIEW)).toBe(false);
  await result.current.restore.mutateAsync("a1");
  await waitFor(() => expect(stale(OVERVIEW)).toBe(true));
});

const OVERVIEW = ["investments", "overview", { owner: null }];

function seededWithOverview() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  qc.setQueryData(OVERVIEW, {});
  const { result } = renderHook(() => useAccountMutations(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <TestProviders queryClient={qc}>{children}</TestProviders>
    ),
  });
  const stale = (key: unknown[]) => qc.getQueryState(key)?.isInvalidated;
  return { result, stale, qc };
}
